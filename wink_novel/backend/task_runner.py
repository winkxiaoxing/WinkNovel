"""
任务执行器
- 每个小说任务使用独立的 StateManager/FileManager 实例，直接作为参数传入 agent 函数
- 日志持久化到 work_space/novels/<name>/data/logs/generation.jsonl
- 支持多小说并行（各自独立锁）
"""

import asyncio
import re
import tempfile
import os
import threading
import json
import queue
import time
import secrets
from functools import wraps
from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, Optional, List

from utils.state_manager import StateManager
from utils.file_manager import FileManager
from utils.agent_trace import append_agent_trace
from agents.outline_agent import generate_outline
from agents.volume_outline_agent import generate_volume_outline
from agents.block_outline_agent import generate_block_outline
from agents.writer_agent import generate_chapter_content, extract_writer_body_from_raw, resolve_writer_chapter_body
from agents.logic_check_agent import (
    iter_check_chapter_quality,
    check_chapter_quality,
    resolve_issues_to_verify,
    CHECK_MODE_DISCOVER,
    CHECK_MODE_VERIFY,
)
from agents.state_update_agent import update_world_state, iter_update_world_state
from agents.refine_agent import refine_chapter_content
from backend.novel_manager import WORKSPACE_ROOT
from core.llm_user_errors import format_agent_pipeline_error


def _pipeline_error(ex: Exception, *, step: str = "", agent_name: str = "", context: str = "") -> str:
    return format_agent_pipeline_error(ex, step=step, agent_name=agent_name, context=context)

# 每个小说一把锁，防止同一小说并发写入
_novel_locks: dict[str, threading.Lock] = defaultdict(threading.Lock)

# 记录哪些小说当前正在生成
_novel_running: dict[str, bool] = {}
_live_running_chapters: dict[str, int] = {}  # novel_name -> chapter_number，供 live/test 原子互斥
_test_running_chapters: dict[str, int] = {}  # novel_name -> chapter_number
_continue_prepare_jobs: dict[str, Dict[str, Any]] = {}
_workspace_exclusive_operation: Optional[str] = None
_running_lock = threading.Lock()
_novel_workers: dict[str, threading.Thread] = {}
_workers_lock = threading.Lock()

_cancel_flags: dict[str, bool] = {}
_cancel_skip_rollback: dict[str, bool] = {}
_cancel_lock = threading.Lock()
_rollback_applied: dict[str, int] = {}
_rollback_applied_lock = threading.Lock()


def _guard_continue_operation(task_kind: str):
    """让续写项目的手工后处理与生成、试运行、准备任务原子互斥。"""
    def decorate(func):
        @wraps(func)
        def wrapped(self, novel_name: str, *args, **kwargs):
            meta = self.nm.get_novel_info(novel_name) or {}
            if meta.get("source") != "deconstruct_continue":
                return func(self, novel_name, *args, **kwargs)
            job_id = try_acquire_continue_prepare(novel_name, task_kind)
            if not job_id:
                raise RuntimeError("当前项目仍有其他任务运行，请完成或停止后再操作")
            try:
                return func(self, novel_name, *args, **kwargs)
            finally:
                release_continue_prepare(novel_name, task_kind, job_id)
        return wrapped
    return decorate


def _guard_continue_stream_operation(task_kind: str):
    """生成器版本：直到流真正结束后才释放互斥租约。"""
    def decorate(func):
        @wraps(func)
        def wrapped(self, novel_name: str, *args, **kwargs):
            meta = self.nm.get_novel_info(novel_name) or {}
            if meta.get("source") != "deconstruct_continue":
                return func(self, novel_name, *args, **kwargs)
            job_id = try_acquire_continue_prepare(novel_name, task_kind)
            if not job_id:
                raise RuntimeError("当前项目仍有其他任务运行，请完成或停止后再操作")

            def guarded_iterator():
                try:
                    yield from func(self, novel_name, *args, **kwargs)
                finally:
                    release_continue_prepare(novel_name, task_kind, job_id)

            return guarded_iterator()
        return wrapped
    return decorate


def cancel_key_for(novel_name: str, *, run_kind: str = "live") -> str:
    """live 与试运行使用不同取消键，避免互相误杀。"""
    kind = str(run_kind or "live").strip().lower()
    if kind in ("test", "dry_run"):
        return f"{novel_name}::test"
    return str(novel_name or "")


def normalize_run_kind(run_kind: Optional[str] = None) -> str:
    kind = str(run_kind or "live").strip().lower()
    if kind in ("test", "dry_run"):
        return "test"
    if kind == "auto":
        return "auto"
    return "live"

# 后台生成进度（供前端轮询：批量时展示流式正文、当前章、错误信息）
_gen_status: dict[str, Dict[str, Any]] = {}
_gen_status_lock = threading.Lock()
_log_locks: dict[str, threading.Lock] = defaultdict(threading.Lock)
_log_line_counts: dict[str, int] = {}






def _is_logic_check_enabled(novel_config: Optional[Dict[str, Any]]) -> bool:
    """读取小说 generation 配置：是否在生成流程中执行 LogicCheck。"""
    gen = (novel_config or {}).get("generation") or {}
    if "enable_logic_check" in gen:
        return bool(gen.get("enable_logic_check"))
    if "logic_check_strict" in gen:
        return bool(gen.get("logic_check_strict"))
    return False


def _workflow_llm_overrides(
    novel_name: str,
    workflow_id: str,
    node_type: str,
) -> Optional[Dict[str, Any]]:
    try:
        from backend.workflow_store import (
            get_novel_workflow_mode,
            resolve_workflow_node_config,
        )
        from backend.workflow_config import normalize_llm_overrides

        # 传统模式且未显式指定工作流时，不套用本书绑定工作流的节点模型配置
        if not str(workflow_id or "").strip() and get_novel_workflow_mode(novel_name) == "traditional":
            return None

        cfg = resolve_workflow_node_config(
            novel_name,
            node_type,
            workflow_id=str(workflow_id or "").strip() or None,
        )
        return normalize_llm_overrides(cfg)
    except Exception:
        return None


def _empty_gen_status() -> Dict[str, Any]:
    return {
        "mode": None,
        "start_chapter": None,
        "end_chapter": None,
        "current_chapter": None,
        "current_step": None,
        "stage_message": None,
        "streaming_body": "",
        "node_streams": {},
        "write_pass": 0,
        "last_completed_chapter": None,
        "last_error": None,
        "aborted": False,
        "cancel_requested": False,
    }


def get_generation_status(novel_name: str) -> Dict[str, Any]:
    with _gen_status_lock:
        st = _gen_status.get(novel_name)
        if not st:
            return _empty_gen_status()
        out = dict(st)
        out["node_streams"] = dict(st.get("node_streams") or {})
        return out


def _append_node_stream(novel_name: str, node_id: str, piece: str, *, limit: int = 8000) -> None:
    """Append live node output into generation status for polling UIs (delta 不落日志)."""
    nid = str(node_id or "").split(",")[0].strip()
    text = str(piece or "")
    if not nid or not text:
        return
    with _gen_status_lock:
        base = dict(_gen_status.get(novel_name) or _empty_gen_status())
        streams = dict(base.get("node_streams") or {})
        prev = str(streams.get(nid) or "")
        nxt = prev + text
        if len(nxt) > limit:
            nxt = nxt[-limit:]
        streams[nid] = nxt
        base["node_streams"] = streams
        _gen_status[novel_name] = base


def _patch_gen_status(novel_name: str, **kwargs):
    with _gen_status_lock:
        base = dict(_gen_status.get(novel_name) or _empty_gen_status())
        if "node_streams" in kwargs and kwargs["node_streams"] is not None:
            kwargs = {**kwargs, "node_streams": dict(kwargs["node_streams"] or {})}
        base.update(kwargs)
        _gen_status[novel_name] = base


def _clear_gen_status(novel_name: str):
    with _gen_status_lock:
        _gen_status.pop(novel_name, None)


def request_cancel_generation(
    novel_name: str,
    *,
    skip_rollback: bool = False,
    run_kind: str = "live",
) -> bool:
    """请求停止当前小说的后台生成（协作式，在步骤间隙生效）。

    run_kind:
      - live: 取消正式生成
      - test: 取消试运行
      - auto: 优先取消正式生成，否则取消试运行
    """
    kind = normalize_run_kind(run_kind)
    if kind == "auto":
        if is_running(novel_name):
            kind = "live"
        elif is_test_running(novel_name):
            kind = "test"
        else:
            return False
    key = cancel_key_for(novel_name, run_kind=kind)
    with _cancel_lock:
        _cancel_flags[key] = True
        if kind == "live":
            if skip_rollback:
                _cancel_skip_rollback[novel_name] = True
            else:
                _cancel_skip_rollback.pop(novel_name, None)
    if kind == "live":
        _patch_gen_status(
            novel_name,
            cancel_requested=True,
            stage_message="正在停止并保留当前正文…" if skip_rollback else "正在停止…",
        )
    return True


def _is_cancel_requested(key: str) -> bool:
    """key 可为 novel_name（正式）或 cancel_key_for(..., run_kind='test')。"""
    with _cancel_lock:
        return bool(_cancel_flags.get(key))


def _clear_cancel_flag(key: str):
    with _cancel_lock:
        _cancel_flags.pop(key, None)
        # skip_rollback 仅绑定正式生成的 novel_name
        if key and "::" not in key:
            _cancel_skip_rollback.pop(key, None)


def _should_skip_rollback(novel_name: str) -> bool:
    with _cancel_lock:
        return bool(_cancel_skip_rollback.get(novel_name))


def _cancel_event(*, rolled_back: bool = False, interrupted: bool = False) -> dict:
    if interrupted:
        return {
            "type": "progress",
            "step": "interrupt_stop",
            "message": "生成已停止，保留当前正文",
            "ts": datetime.now().isoformat(),
        }
    msg = "用户已取消生成，本章已回退至上一章状态" if rolled_back else "用户已取消生成"
    return {
        "type": "error",
        "step": "cancel",
        "message": msg,
        "ts": datetime.now().isoformat(),
    }


def _clear_rollback_applied(novel_name: str):
    with _rollback_applied_lock:
        _rollback_applied.pop(novel_name, None)


def _chapter_has_body(nm, name: str, chapter_number: int) -> bool:
    data_dir = nm.get_data_dir(name)
    draft_path = os.path.join(data_dir, "chapters", "drafts", f"chapter_{chapter_number:03d}.txt")
    final_path = os.path.join(data_dir, "chapters", "finals", f"第{chapter_number}章.txt")
    for path in (draft_path, final_path):
        if os.path.isfile(path) and os.path.getsize(path) > 0:
            return True
    return False


def _should_rollback_on_cancel(nm, name: str, chapter_number: int, step: Optional[str]) -> bool:
    """生成工作流中（含写作中途）取消时，一律回退当前章；仅卷纲等前置步骤且无正文时不回退。"""
    if step in ("volume_outline", "block_outline"):
        return _chapter_has_body(nm, name, chapter_number)
    return True


def _rollback_cancelled_chapter(novel_name: str, chapter_number: int, nm) -> Optional[Dict[str, Any]]:
    with _rollback_applied_lock:
        if _rollback_applied.get(novel_name) == chapter_number:
            return None
        # 先占位，避免并发路径重复回退/重复打日志
        _rollback_applied[novel_name] = chapter_number
    try:
        result = nm.rollback_inprogress_chapter(novel_name, chapter_number)
    except ValueError:
        with _rollback_applied_lock:
            if _rollback_applied.get(novel_name) == chapter_number:
                _rollback_applied.pop(novel_name, None)
        return None
    return result


def _log_cancel_rollback(novel_name: str, chapter_number: int, nm, result: Optional[Dict[str, Any]]):
    rolled_to = (result or {}).get("rolled_back_to", max(0, chapter_number - 1))
    _patch_gen_status(novel_name, stage_message="已回退到上一章", streaming_body="")
    _persist_log(novel_name, {
        "type": "progress",
        "step": "cancel_rollback",
        "message": (
            f"── 已取消并回退：删除第{chapter_number}章相关内容，"
            f"恢复至第{rolled_to}章结束时 ──"
        ),
        "ts": datetime.now().isoformat(),
    }, nm)


def _deferred_rollback_cancelled_chapter(novel_name: str, chapter_number: int, nm):
    """等待整个生成任务退出后再回退，避免在步骤锁间隙删除仍会被收尾的章节。"""
    lock = _novel_locks[novel_name]
    rollback_task_kind = "取消章节生成回退"
    for _ in range(720):
        if _should_skip_rollback(novel_name):
            return
        # Agent 步骤会分段持有小说锁；仅等待一次锁释放会钻入两个步骤之间，
        # 与后续状态备份/完成标记并发。必须以 running 生命周期为边界。
        if is_running(novel_name):
            time.sleep(0.25)
            continue
        rollback_job_id = try_acquire_continue_prepare(
            novel_name,
            rollback_task_kind,
        )
        if not rollback_job_id:
            time.sleep(0.25)
            continue
        try:
            if not lock.acquire(timeout=3):
                continue
            try:
                if _should_skip_rollback(novel_name):
                    return
                result = _rollback_cancelled_chapter(novel_name, chapter_number, nm)
                if result is not None:
                    _log_cancel_rollback(novel_name, chapter_number, nm, result)
                    return
                if not _chapter_has_body(nm, novel_name, chapter_number):
                    return
            finally:
                lock.release()
        finally:
            release_continue_prepare(
                novel_name,
                rollback_task_kind,
                rollback_job_id,
            )
        time.sleep(0.25)


def _emit_chapter_cancel(
    novel_name: str,
    chapter_number: int,
    nm,
    lock: threading.Lock,
) -> dict:
    if _should_skip_rollback(novel_name):
        _patch_gen_status(
            novel_name,
            stage_message="生成已停止，保留当前正文",
            streaming_body="",
            last_error=None,
            aborted=False,
        )
        return _cancel_event(interrupted=True)
    st = get_generation_status(novel_name)
    step = st.get("current_step")
    rolled_back = False
    with _rollback_applied_lock:
        if _rollback_applied.get(novel_name) == chapter_number:
            return _cancel_event(rolled_back=True)
    if chapter_number and _should_rollback_on_cancel(nm, novel_name, chapter_number, step):
        try:
            result = _locked(lambda: _rollback_cancelled_chapter(novel_name, chapter_number, nm), lock)
            if result is not None:
                _log_cancel_rollback(novel_name, chapter_number, nm, result)
                rolled_back = True
            else:
                with _rollback_applied_lock:
                    rolled_back = (_rollback_applied.get(novel_name) == chapter_number)
        except Exception as ex:
            _persist_log(novel_name, {
                "type": "error",
                "step": "cancel_rollback",
                "message": f"取消后回退失败：{ex}",
                "ts": datetime.now().isoformat(),
            }, nm)
    return _cancel_event(rolled_back=rolled_back)


def _extract_body_from_writer_raw(raw: str) -> str:
    return extract_writer_body_from_raw(raw or "")


def _persist_recovered_draft(
    chapter_number: int,
    body: str,
    fm: FileManager,
    lock: threading.Lock,
) -> None:
    text = str(body or "").strip()
    if text:
        _locked(lambda: fm.save_chapter_file(chapter_number, text, "final"), lock)


def _load_body_after_write(
    chapter_number: int,
    *,
    sm: StateManager,
    fm: FileManager,
    lock: threading.Lock,
    write_result: Optional[Dict[str, Any]],
    writer_raw: str,
    streaming_body: str = "",
) -> str:
    draft_body = _locked(lambda: sm.get_draft_chapter(chapter_number, fm), lock)
    final_body = _locked(lambda: fm.load_final_chapter(chapter_number) or "", lock)
    body = resolve_writer_chapter_body(
        draft_body=draft_body,
        parsed_result=write_result if isinstance(write_result, dict) else None,
        writer_raw=writer_raw,
        streaming_body=streaming_body,
        final_body=final_body,
    )
    if body and not str(draft_body or "").strip():
        _persist_recovered_draft(chapter_number, body, fm, lock)
    return body


def is_running(novel_name: str) -> bool:
    with _running_lock:
        return bool(_novel_running.get(novel_name, False))


def get_continue_prepare_job(novel_name: str) -> Optional[Dict[str, Any]]:
    """返回续写准备任务快照；调用方不得修改内部注册表。"""
    with _running_lock:
        job = _continue_prepare_jobs.get(str(novel_name or ""))
        return dict(job) if isinstance(job, dict) else None


def is_continue_prepare_running(novel_name: str) -> bool:
    with _running_lock:
        return str(novel_name or "") in _continue_prepare_jobs


def try_acquire_continue_prepare(novel_name: str, task_kind: str) -> Optional[str]:
    """原子预约续写准备任务，并与正式生成、试运行和整库维护互斥。"""
    name = str(novel_name or "").strip()
    kind = str(task_kind or "").strip()
    if not name or not kind:
        return None
    with _running_lock:
        if (
            _workspace_exclusive_operation is not None
            or _novel_running.get(name, False)
            or name in _test_running_chapters
            or name in _continue_prepare_jobs
        ):
            return None
        job_id = secrets.token_hex(16)
        _continue_prepare_jobs[name] = {
            "id": job_id,
            "kind": kind,
            "cancel_requested": False,
            "started_at": datetime.now().isoformat(),
        }
        return job_id


def request_cancel_continue_prepare(novel_name: str) -> Optional[Dict[str, Any]]:
    """请求合作式取消；返回更新后的任务快照，无任务时返回 None。"""
    name = str(novel_name or "").strip()
    with _running_lock:
        job = _continue_prepare_jobs.get(name)
        if not isinstance(job, dict):
            return None
        job["cancel_requested"] = True
        job["cancel_requested_at"] = datetime.now().isoformat()
        return dict(job)


def is_continue_prepare_cancel_requested(
    novel_name: str,
    job_id: str = "",
) -> bool:
    with _running_lock:
        job = _continue_prepare_jobs.get(str(novel_name or ""))
        if not isinstance(job, dict):
            return False
        token = str(job_id or "").strip()
        if token and str(job.get("id") or "") != token:
            return True
        return bool(job.get("cancel_requested"))


def release_continue_prepare(
    novel_name: str,
    task_kind: str = "",
    job_id: str = "",
) -> None:
    """仅释放同一任务租约，防止迟到的 finally 清除后续新任务。"""
    name = str(novel_name or "").strip()
    kind = str(task_kind or "").strip()
    token = str(job_id or "").strip()
    if not token:
        return
    with _running_lock:
        job = _continue_prepare_jobs.get(name)
        if not isinstance(job, dict):
            return
        if token and str(job.get("id") or "") != token:
            return
        if kind and str(job.get("kind") or "") != kind:
            return
        _continue_prepare_jobs.pop(name, None)


def has_any_active_generation() -> bool:
    """整机备份/恢复等维护操作使用：任一正式生成或试运行存在即返回 True。"""
    with _running_lock:
        return bool(_novel_running or _test_running_chapters or _continue_prepare_jobs)


def has_workspace_exclusive_operation() -> bool:
    """备份、恢复或实际清理是否已原子占用整个 workspace。"""
    with _running_lock:
        return _workspace_exclusive_operation is not None


def try_acquire_workspace_operation(operation: str) -> bool:
    """在没有生成/试运行时原子预约整库维护，消除检查与执行间的竞态窗口。"""
    global _workspace_exclusive_operation
    kind = str(operation or "").strip()
    if not kind:
        raise ValueError("workspace operation 不能为空")
    with _running_lock:
        if (
            _workspace_exclusive_operation is not None
            or _novel_running
            or _test_running_chapters
            or _continue_prepare_jobs
        ):
            return False
        _workspace_exclusive_operation = kind
        return True


def release_workspace_operation(operation: str) -> None:
    """仅释放调用方持有的维护预约，避免误释放另一项操作。"""
    global _workspace_exclusive_operation
    kind = str(operation or "").strip()
    with _running_lock:
        if _workspace_exclusive_operation == kind:
            _workspace_exclusive_operation = None


def _set_running(novel_name: str, val: bool, *, chapter_number: Optional[int] = None):
    with _running_lock:
        if val:
            _novel_running[novel_name] = True
            if chapter_number is not None:
                _live_running_chapters[novel_name] = int(chapter_number)
        else:
            _novel_running.pop(novel_name, None)
            _live_running_chapters.pop(novel_name, None)


def try_acquire_running(novel_name: str, chapter_number: Optional[int] = None) -> bool:
    """原子检查并占位正式生成；同一本书试运行存在时拒绝。"""
    with _running_lock:
        if (
            _workspace_exclusive_operation is not None
            or _novel_running.get(novel_name, False)
            or novel_name in _test_running_chapters
            or novel_name in _continue_prepare_jobs
        ):
            return False
        _novel_running[novel_name] = True
        if chapter_number is not None:
            _live_running_chapters[novel_name] = int(chapter_number)
        return True


def is_test_running(novel_name: str) -> bool:
    with _running_lock:
        return novel_name in _test_running_chapters


def get_test_running_chapter(novel_name: str) -> Optional[int]:
    with _running_lock:
        chap = _test_running_chapters.get(novel_name)
        return int(chap) if chap is not None else None


def _set_test_running(novel_name: str, val: bool, *, chapter_number: Optional[int] = None):
    with _running_lock:
        if val:
            _test_running_chapters[novel_name] = int(chapter_number or 0)
        else:
            _test_running_chapters.pop(novel_name, None)


def try_acquire_test_running(novel_name: str, chapter_number: int) -> bool:
    """原子检查并占位试运行；同一本书正式生成存在时拒绝。"""
    with _running_lock:
        if (
            _workspace_exclusive_operation is not None
            or novel_name in _test_running_chapters
            or _novel_running.get(novel_name, False)
            or novel_name in _continue_prepare_jobs
        ):
            return False
        _test_running_chapters[novel_name] = int(chapter_number or 0)
        return True


def is_live_chapter_busy(novel_name: str, chapter_number: int) -> bool:
    """正式生成是否正占用同一章节（需在持有 running 时结合 gen_status 判断）。"""
    if not is_running(novel_name):
        return False
    with _running_lock:
        reserved = _live_running_chapters.get(novel_name)
    cur = reserved if reserved is not None else get_generation_status(novel_name).get("current_chapter")
    try:
        return cur is not None and int(cur) == int(chapter_number)
    except (TypeError, ValueError):
        return False


def is_test_chapter_busy(novel_name: str, chapter_number: int) -> bool:
    chap = get_test_running_chapter(novel_name)
    try:
        return chap is not None and int(chap) == int(chapter_number)
    except (TypeError, ValueError):
        return False


def _log_path(novel_name: str, novel_manager) -> str:
    return os.path.join(novel_manager.get_data_dir(novel_name), "logs", "generation.jsonl")


def _persist_log(novel_name: str, entry: dict, novel_manager):
    path = _log_path(novel_name, novel_manager)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    line = _serialize_log_entry(entry)
    with _log_locks[path]:
        if _should_rotate_before_entry(path, entry):
            _rotate_log_files(path)
        with open(path, "a", encoding="utf-8") as f:
            f.write(line + "\n")
        if path in _log_line_counts:
            _log_line_counts[path] += 1
        else:
            _log_line_counts[path] = _count_log_lines(path)


MAX_LOG_BYTES = 8 * 1024 * 1024
MAX_LOG_ENTRY_BYTES = 256 * 1024
MAX_LOG_FILES = 3
_LOG_START_STEPS = {
    "start",
    "batch_start",
    "interrupt_finalize_start",
    "logic_recheck_start",
    "state_refresh_start",
}


def _truncate_log_value(value: Any, *, depth: int = 0) -> Any:
    if depth >= 5:
        return "…（日志层级已截断）"
    if isinstance(value, str):
        if len(value) <= 32000:
            return value
        return f"{value[:24000]}\n…（省略 {len(value) - 28000} 字符）…\n{value[-4000:]}"
    if isinstance(value, list):
        picked = value[:100]
        result = [_truncate_log_value(item, depth=depth + 1) for item in picked]
        if len(value) > len(picked):
            result.append(f"…（省略 {len(value) - len(picked)} 项）")
        return result
    if isinstance(value, dict):
        return {
            str(key): _truncate_log_value(item, depth=depth + 1)
            for key, item in list(value.items())[:100]
        }
    return value


def _serialize_log_entry(entry: dict) -> str:
    raw = json.dumps(entry, ensure_ascii=False, default=str)
    original_bytes = len(raw.encode("utf-8"))
    if original_bytes <= MAX_LOG_ENTRY_BYTES:
        return raw
    compact = _truncate_log_value(entry)
    raw = json.dumps(compact, ensure_ascii=False, default=str)
    if len(raw.encode("utf-8")) <= MAX_LOG_ENTRY_BYTES:
        return raw
    minimal = {
        key: entry.get(key)
        for key in (
            "type", "step", "message", "chapter_number", "node_id",
            "workflow_id", "run_id", "ts",
        )
        if key in entry
    }
    minimal["payload_truncated"] = True
    minimal["original_bytes"] = original_bytes
    if isinstance(minimal.get("message"), str):
        minimal["message"] = minimal["message"][:16000]
    return json.dumps(minimal, ensure_ascii=False, default=str)


def _should_rotate_before_entry(path: str, entry: dict) -> bool:
    if not os.path.isfile(path):
        return False
    try:
        oversized = os.path.getsize(path) >= MAX_LOG_BYTES
    except OSError:
        return False
    if not oversized:
        return False
    return str(entry.get("step") or "").strip() in _LOG_START_STEPS


def _rotate_log_files(path: str) -> None:
    for index in range(MAX_LOG_FILES, 0, -1):
        source = path if index == 1 else f"{path}.{index - 1}"
        target = f"{path}.{index}"
        if not os.path.exists(source):
            continue
        if index == MAX_LOG_FILES and os.path.exists(target):
            try:
                os.remove(target)
            except OSError:
                return
        try:
            os.replace(source, target)
        except OSError:
            return
    _log_line_counts[path] = 0


def _count_log_lines(path: str) -> int:
    if not os.path.isfile(path):
        return 0
    count = 0
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            count += block.count(b"\n")
    return count


def _get_log_line_count(path: str) -> int:
    cached = _log_line_counts.get(path)
    if cached is not None:
        return cached
    count = _count_log_lines(path)
    _log_line_counts[path] = count
    return count


def _tail_log_lines(path: str, limit: int) -> List[str]:
    if limit <= 0 or not os.path.isfile(path):
        return []
    picked: List[str] = []
    with open(path, "rb") as f:
        f.seek(0, os.SEEK_END)
        pos = f.tell()
        remainder = b""
        while pos > 0 and len(picked) < limit:
            read_size = min(64 * 1024, pos)
            pos -= read_size
            f.seek(pos)
            remainder = f.read(read_size) + remainder
            parts = remainder.split(b"\n")
            remainder = parts[0]
            for raw in reversed(parts[1:]):
                if raw.strip():
                    picked.append(raw.decode("utf-8", errors="replace"))
                    if len(picked) >= limit:
                        break
        if len(picked) < limit and remainder.strip():
            picked.append(remainder.decode("utf-8", errors="replace"))
    picked.reverse()
    return picked


def get_logs(
    novel_name: str,
    novel_manager,
    *,
    since_line: int = 0,
    tail: int = 500,
) -> Dict[str, Any]:
    """
    读取生成日志。支持增量（since_line）与尾部截断（tail）。
    返回 logs、total_lines、from_line、truncated。
    """
    path = _log_path(novel_name, novel_manager)
    if not os.path.exists(path):
        return {
            "logs": [],
            "total_lines": 0,
            "from_line": 0,
            "truncated": False,
            "reset": bool(since_line),
        }
    with _log_locks[path]:
        total = _get_log_line_count(path)
        start = max(0, int(since_line or 0))
        reset = start > total
        if reset:
            start = 0
        if start >= total:
            return {
                "logs": [],
                "total_lines": total,
                "from_line": total,
                "truncated": False,
                "reset": reset,
            }
        available = total - start
        wanted = available if tail <= 0 else min(available, max(1, int(tail)))
        lines = _tail_log_lines(path, wanted)
    sliced: List[dict] = []
    for line in lines:
        try:
            sliced.append(json.loads(line))
        except Exception:
            continue
    from_line = total - len(lines)
    return {
        "logs": sliced,
        "total_lines": total,
        "from_line": from_line,
        "truncated": from_line > start,
        "reset": reset,
    }


def _format_llm_error(
    ex: Exception,
    *,
    agent_label: str = "LLM",
    novel_name: str = "",
    novel_manager=None,
) -> str:
    """将 OpenAI/兼容 API 异常转为用户可读提示。"""
    from core.llm_user_errors import format_llm_exception_message, infer_config_context

    msg = str(ex).strip()
    if any(
        token in msg
        for token in ("续写 Agent", "本书 Agent", "全局 Agent", "润色 Agent", "Agent 配置", "AI 配置")
    ):
        return msg

    context = "global"
    if novel_name and novel_manager:
        try:
            novel_dir = novel_manager.get_novel_dir(novel_name)
            context = infer_config_context(novel_dir=novel_dir)
        except Exception:
            pass

    return format_llm_exception_message(
        ex,
        context=context,
        agent_label=agent_label,
    )


def _log_agent_step_error(
    novel_name: str,
    nm,
    *,
    step: str,
    agent_label: str,
    ex: Exception,
) -> None:
    err_msg = _format_llm_error(ex, agent_label=agent_label, novel_name=novel_name, novel_manager=nm)
    _persist_log(novel_name, {
        "type": "error",
        "step": step,
        "message": err_msg,
        "ts": datetime.now().isoformat(),
    }, nm)
    _patch_gen_status(novel_name, last_error=err_msg, aborted=True)
    raise RuntimeError(err_msg) from ex


def _make_instances(novel_name: str, novel_manager):
    """为指定小说创建独立的 StateManager、FileManager 和记忆系统实例"""
    sm = StateManager(novel_manager.get_state_path(novel_name))
    fm = FileManager(novel_manager.get_data_dir(novel_name))
    em, snap_m, mr, etp, fl = novel_manager.get_memory_instances(novel_name)
    return sm, fm, em, snap_m, mr, etp, fl


def _window_bounds_for_chapter(chapter_number: int, window_size: int = 10) -> tuple[int, int]:
    if window_size <= 0:
        window_size = 10
    start = ((max(1, chapter_number) - 1) // window_size) * window_size + 1
    return start, start + window_size - 1


class TaskRunner:
    def __init__(self, novel_manager):
        self.nm = novel_manager
        from backend.workflow_engine import ChapterWorkflowEngine
        self._workflow_engine = ChapterWorkflowEngine(novel_manager)

    @_guard_continue_operation("完成章节后处理")
    def finalize_interrupted_chapter(
        self,
        novel_name: str,
        chapter_number: int,
        content: str,
        chapter_name: str = "",
        force_logic_check: bool = False,
        workflow_id: str = "",
    ) -> Dict[str, Any]:
        """
        使用前端已中断时的正文，补跑「逻辑检查 -> 状态更新」并落库。
        仅允许在该小说没有进行中的生成任务时调用。
        """
        if is_running(novel_name):
            raise RuntimeError("仍有生成任务在运行，请先停止后再执行后处理")

        body = str(content or "").strip()
        chapter_name = str(chapter_name or "").strip()
        if not body:
            raise ValueError("正文内容为空，无法执行后处理")
        later_chapters = [
            int(row.get("chapter_number") or 0)
            for row in (self.nm.list_chapters(novel_name) or [])
            if int(row.get("chapter_number") or 0) > int(chapter_number)
        ]
        if later_chapters:
            raise ValueError("仅支持对最后一章执行后处理；请先回退其后的章节")

        _patch_gen_status(
            novel_name,
            last_error=None,
            aborted=False,
            cancel_requested=False,
            stage_message="正在执行打断后处理…",
        )

        lock = _novel_locks[novel_name]
        _locked(
            lambda: self.nm.prepare_chapter_state_reprocessing(
                novel_name, chapter_number,
            ),
            lock,
        )
        sm, fm, em, snap_m, mr, etp, _fl = _make_instances(novel_name, self.nm)
        novel_dir = self.nm.get_novel_dir(novel_name)
        novel_config = self.nm.get_novel_config(novel_name)
        enable_logic_check = bool(force_logic_check)
        entity_timeline_updates = {}
        check_result: Optional[Dict[str, Any]] = None
        logic_overrides = _workflow_llm_overrides(novel_name, workflow_id, "logic_check")
        state_overrides = _workflow_llm_overrides(novel_name, workflow_id, "state_update")

        _persist_log(novel_name, {
            "type": "progress",
            "step": "interrupt_finalize_start",
            "message": f"── 章节打断后处理开始：第{chapter_number}章 ──",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        if chapter_name:
            try:
                _locked(lambda: sm.merge_chapter_title_from_writer(chapter_number, chapter_name), lock)
            except Exception:
                pass

        # 先将当前正文直接写为终稿
        _locked(lambda: fm.save_chapter_file(chapter_number, body, "final"), lock)
        _locked(
            lambda: self.nm.mark_chapter_state_pending(novel_name, chapter_number),
            lock,
        )

        if enable_logic_check:
            try:
                check_result = _locked(
                    lambda: check_chapter_quality(
                        chapter_number, body,
                        state_manager=sm, file_manager=fm,
                        memory_retriever=mr, novel_dir=novel_dir,
                        llm_overrides=logic_overrides,
                    ),
                    lock,
                ) or {}
            except Exception as ex:
                _log_agent_step_error(
                    novel_name, self.nm,
                    step="quality_check",
                    agent_label="逻辑检验 Agent",
                    ex=ex,
                )
                raise RuntimeError(f"逻辑检验 Agent 执行失败：{ex}") from ex
            try:
                _locked(lambda: sm.save_chapter_logic_review(chapter_number, check_result), lock)
            except Exception:
                pass
            verdict = str(check_result.get("verdict") or "pass")
            issue_count = len(check_result.get("问题列表") or [])
            _persist_log(novel_name, {
                "type": "step_done",
                "step": "quality_check",
                "message": f"打断后质量评估完成：{verdict}，{issue_count}个问题",
                "ts": datetime.now().isoformat(),
            }, self.nm)
        else:
            _persist_log(novel_name, {
                "type": "step_done",
                "step": "quality_check",
                "message": "打断后已跳过逻辑检查（本书设置中已关闭）",
                "ts": datetime.now().isoformat(),
            }, self.nm)

        _persist_log(novel_name, {
            "type": "progress",
            "step": "state_update",
            "message": "打断后正在更新世界状态...",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        try:
            state_result = _locked(
                lambda: update_world_state(
                    chapter_number,
                    state_manager=sm,
                    file_manager=fm,
                    memory_retriever=mr,
                    novel_dir=novel_dir,
                    llm_overrides=state_overrides,
                ),
                lock,
            )
        except Exception as ex:
            _log_agent_step_error(
                novel_name, self.nm,
                step="state_update",
                agent_label="状态更新 Agent",
                ex=ex,
            )
            raise RuntimeError(f"状态更新 Agent 执行失败：{ex}") from ex
        if isinstance(state_result, tuple):
            _, entity_timeline_updates = state_result
        _persist_log(novel_name, {
            "type": "step_done",
            "step": "state_update",
            "message": "打断后世界状态更新完成",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        if entity_timeline_updates:
            try:
                _locked(lambda: etp.process_timeline_updates(chapter_number, entity_timeline_updates), lock)
            except Exception:
                pass

        mem_cfg = self.nm.get_novel_config(novel_name).get("memory_system", {})
        try:
            snapshot_interval = max(1, int(mem_cfg.get("snapshot_interval", 50)))
        except (TypeError, ValueError):
            snapshot_interval = 50
        try:
            archive_interval = max(1, int(mem_cfg.get("archive_interval", 100)))
        except (TypeError, ValueError):
            archive_interval = 100
        try:
            entity_inactive_window = max(1, int(mem_cfg.get("entity_inactive_window", 100)))
        except (TypeError, ValueError):
            entity_inactive_window = 100

        if snap_m.should_create_snapshot(chapter_number, snapshot_interval):
            try:
                _locked(lambda: snap_m.create_milestone_snapshot(chapter_number, sm, fm, em), lock)
            except Exception:
                pass

        if chapter_number % archive_interval == 0:
            try:
                _locked(lambda: em.archive_inactive_entities(chapter_number, inactive_window=entity_inactive_window), lock)
            except Exception:
                pass

        _locked(
            lambda: self.nm.finalize_chapter_state(novel_name, chapter_number),
            lock,
        )

        chapters = self.nm.list_chapters(novel_name) or []
        finalized_count = len([c for c in chapters if c.get("state_updated", False)])
        self.nm.update_meta(novel_name, {"status": "in_progress", "completed_chapters": finalized_count})

        _persist_log(novel_name, {
            "type": "done",
            "step": "interrupt_finalize_done",
            "message": f"── 章节打断后处理完成：第{chapter_number}章 ──",
            "chapter_number": chapter_number,
            "ts": datetime.now().isoformat(),
        }, self.nm)

        verdict = (check_result or {}).get("verdict", "skipped")
        issue_count = len((check_result or {}).get("问题列表") or [])
        return {
            "success": True,
            "chapter_number": chapter_number,
            "chapter_name": chapter_name,
            "verdict": verdict,
            "issue_count": issue_count,
            "logic_check_enabled": bool(enable_logic_check),
            "state_updated": True,
        }

    @_guard_continue_operation("刷新状态记忆")
    def refresh_chapter_state_memory(
        self,
        novel_name: str,
        chapter_number: int,
        content: str,
        chapter_name: str = "",
        user_hint: str = "",
        workflow_id: str = "",
    ) -> Dict[str, Any]:
        """
        根据当前正文重新执行状态更新（不跑逻辑检验）。
        用于润色、手改或再生成后，主动同步世界状态与记忆系统。
        """
        if is_running(novel_name):
            raise RuntimeError("仍有生成任务在运行，请先停止后再更新状态记忆")

        body = str(content or "").strip()
        chapter_name = str(chapter_name or "").strip()
        if not body:
            raise ValueError("正文内容为空，无法更新状态记忆")

        chapters = self.nm.list_chapters(novel_name) or []
        if not chapters:
            raise ValueError("暂无章节，无法更新状态记忆")
        latest_chapter = max(int(c.get("chapter_number") or 0) for c in chapters)
        if int(chapter_number) != latest_chapter:
            raise ValueError(f"仅支持对最后一章（第{latest_chapter}章）更新状态记忆")

        lock = _novel_locks[novel_name]
        _locked(
            lambda: self.nm.prepare_chapter_state_reprocessing(
                novel_name, chapter_number,
            ),
            lock,
        )
        sm, fm, em, snap_m, mr, etp, _fl = _make_instances(novel_name, self.nm)
        novel_dir = self.nm.get_novel_dir(novel_name)

        _persist_log(novel_name, {
            "type": "progress",
            "step": "state_refresh_start",
            "message": f"── 手动更新状态记忆：第{chapter_number}章 ──",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        if chapter_name:
            try:
                _locked(lambda: sm.merge_chapter_title_from_writer(chapter_number, chapter_name), lock)
            except Exception:
                pass

        _locked(lambda: fm.save_chapter_file(chapter_number, body, "final"), lock)
        _locked(
            lambda: self.nm.mark_chapter_state_pending(novel_name, chapter_number),
            lock,
        )

        _persist_log(novel_name, {
            "type": "progress",
            "step": "state_update",
            "message": "正在根据当前正文更新世界状态与记忆…",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        entity_timeline_updates = {}
        state_overrides = _workflow_llm_overrides(novel_name, workflow_id, "state_update")
        try:
            state_result = _locked(
                lambda uh=user_hint: update_world_state(
                    chapter_number,
                    state_manager=sm,
                    file_manager=fm,
                    memory_retriever=mr,
                    novel_dir=novel_dir,
                    user_hint=uh,
                    llm_overrides=state_overrides,
                ),
                lock,
            )
        except Exception as ex:
            _log_agent_step_error(
                novel_name, self.nm,
                step="state_update",
                agent_label="状态更新 Agent",
                ex=ex,
            )
            raise RuntimeError(f"状态更新 Agent 执行失败：{ex}") from ex
        if isinstance(state_result, tuple):
            _, entity_timeline_updates = state_result

        _persist_log(novel_name, {
            "type": "step_done",
            "step": "state_update",
            "message": "状态记忆更新完成",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        return self._finalize_state_refresh_after_update(
            novel_name,
            chapter_number,
            chapter_name,
            entity_timeline_updates if isinstance(entity_timeline_updates, dict) else {},
            lock=lock,
            sm=sm,
            fm=fm,
            em=em,
            snap_m=snap_m,
            etp=etp,
        )

    def _finalize_state_refresh_after_update(
        self,
        novel_name: str,
        chapter_number: int,
        chapter_name: str,
        entity_timeline_updates: Dict[str, Any],
        *,
        lock: threading.Lock,
        sm,
        fm,
        em,
        snap_m,
        etp,
    ) -> Dict[str, Any]:
        if entity_timeline_updates:
            try:
                _locked(lambda: etp.process_timeline_updates(chapter_number, entity_timeline_updates), lock)
            except Exception:
                pass

        mem_cfg = self.nm.get_novel_config(novel_name).get("memory_system", {})
        try:
            snapshot_interval = max(1, int(mem_cfg.get("snapshot_interval", 50)))
        except (TypeError, ValueError):
            snapshot_interval = 50
        try:
            archive_interval = max(1, int(mem_cfg.get("archive_interval", 100)))
        except (TypeError, ValueError):
            archive_interval = 100
        try:
            entity_inactive_window = max(1, int(mem_cfg.get("entity_inactive_window", 100)))
        except (TypeError, ValueError):
            entity_inactive_window = 100

        if snap_m.should_create_snapshot(chapter_number, snapshot_interval):
            try:
                _locked(lambda: snap_m.create_milestone_snapshot(chapter_number, sm, fm, em), lock)
            except Exception:
                pass

        if chapter_number % archive_interval == 0:
            try:
                _locked(lambda: em.archive_inactive_entities(chapter_number, inactive_window=entity_inactive_window), lock)
            except Exception:
                pass

        _locked(
            lambda: self.nm.finalize_chapter_state(novel_name, chapter_number),
            lock,
        )

        chapters = self.nm.list_chapters(novel_name) or []
        finalized_count = len([c for c in chapters if c.get("state_updated", False)])
        self.nm.update_meta(novel_name, {"status": "in_progress", "completed_chapters": finalized_count})

        _persist_log(novel_name, {
            "type": "done",
            "step": "state_refresh_done",
            "message": f"── 第{chapter_number}章状态记忆已更新 ──",
            "chapter_number": chapter_number,
            "ts": datetime.now().isoformat(),
        }, self.nm)

        return {
            "success": True,
            "chapter_number": chapter_number,
            "chapter_name": chapter_name,
            "state_updated": True,
            "logic_check_skipped": True,
        }

    @_guard_continue_stream_operation("刷新状态记忆")
    def iter_refresh_chapter_state_memory_stream(
        self,
        novel_name: str,
        chapter_number: int,
        content: str,
        chapter_name: str = "",
        user_hint: str = "",
        workflow_id: str = "",
    ):
        """流式状态记忆更新：yield SSE 事件 dict。"""
        if is_running(novel_name):
            yield {"type": "error", "message": "仍有生成任务在运行，请先停止后再更新状态记忆"}
            return

        body = str(content or "").strip()
        chapter_name = str(chapter_name or "").strip()
        if not body:
            yield {"type": "error", "message": "正文内容为空，无法更新状态记忆"}
            return

        chapters = self.nm.list_chapters(novel_name) or []
        if not chapters:
            yield {"type": "error", "message": "暂无章节，无法更新状态记忆"}
            return
        latest_chapter = max(int(c.get("chapter_number") or 0) for c in chapters)
        if int(chapter_number) != latest_chapter:
            yield {"type": "error", "message": f"仅支持对最后一章（第{latest_chapter}章）更新状态记忆"}
            return

        lock = _novel_locks[novel_name]
        try:
            _locked(
                lambda: self.nm.prepare_chapter_state_reprocessing(
                    novel_name, chapter_number,
                ),
                lock,
            )
        except (OSError, RuntimeError, ValueError) as ex:
            yield {"type": "error", "message": str(ex)}
            return
        sm, fm, em, snap_m, mr, etp, _fl = _make_instances(novel_name, self.nm)
        novel_dir = self.nm.get_novel_dir(novel_name)

        _persist_log(novel_name, {
            "type": "progress",
            "step": "state_refresh_start",
            "message": f"── 手动更新状态记忆：第{chapter_number}章 ──",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        if chapter_name:
            try:
                _locked(lambda: sm.merge_chapter_title_from_writer(chapter_number, chapter_name), lock)
            except Exception:
                pass

        _locked(lambda: fm.save_chapter_file(chapter_number, body, "final"), lock)
        _locked(
            lambda: self.nm.mark_chapter_state_pending(novel_name, chapter_number),
            lock,
        )

        _persist_log(novel_name, {
            "type": "progress",
            "step": "state_update",
            "message": "正在根据当前正文更新世界状态与记忆…",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        full_result: Dict[str, Any] = {}
        state_overrides = _workflow_llm_overrides(novel_name, workflow_id, "state_update")
        try:
            for evt in iter_update_world_state(
                chapter_number,
                state_manager=sm,
                file_manager=fm,
                memory_retriever=mr,
                novel_dir=novel_dir,
                user_hint=user_hint,
                llm_overrides=state_overrides,
            ):
                if evt.get("type") == "done":
                    full_result = evt.get("result") if isinstance(evt.get("result"), dict) else {}
                    _persist_log(novel_name, {
                        "type": "step_done",
                        "step": "state_update",
                        "message": "状态记忆更新完成",
                        "ts": datetime.now().isoformat(),
                    }, self.nm)
                    payload = self._finalize_state_refresh_after_update(
                        novel_name,
                        chapter_number,
                        chapter_name,
                        full_result,
                        lock=lock,
                        sm=sm,
                        fm=fm,
                        em=em,
                        snap_m=snap_m,
                        etp=etp,
                    )
                    yield {
                        "type": "done",
                        "result": full_result,
                        **payload,
                    }
                else:
                    yield evt
        except Exception as ex:
            _log_agent_step_error(
                novel_name, self.nm,
                step="state_update",
                agent_label="状态更新 Agent",
                ex=ex,
            )
            yield {"type": "error", "message": str(ex)}

    def sync_continue_imported_state(self, novel_name: str, *, batch_size: int = 3):
        """按批同步已导入但未 state_updated 的章节，yield 进度事件（供 SSE）。"""
        if is_running(novel_name):
            raise RuntimeError("仍有生成任务在运行，请先停止后再同步状态")
        self.nm.require_continue_project(novel_name)
        chapters = self.nm.list_chapters(novel_name) or []
        imported_numbers = set(self.nm.list_imported_chapter_numbers(novel_name))
        pending = sorted([
            int(c["chapter_number"])
            for c in chapters
            if int(c.get("chapter_number") or 0) in imported_numbers
            if not c.get("state_updated")
            and (c.get("has_final") or int(c.get("size") or 0) > 0)
        ])
        if not pending:
            yield {"type": "done", "message": "所有章节状态已同步", "synced": 0}
            return

        # 若来源正文被改写或补录到了已同步章节之前，必须先恢复到最早变更章的
        # 上一章，再按顺序重放其后的全部来源章节。否则旧正文造成的实体/剧情
        # 变化会残留在当前世界状态中。
        replay_from = pending[0]
        applied_after_replay_point = any(
            self.nm._chapter_has_applied_state(novel_name, number)
            for number in imported_numbers
            if number >= replay_from
        )
        if applied_after_replay_point:
            if (
                replay_from > 1
                and not self.nm._state_backup_is_usable(
                    novel_name,
                    replay_from - 1,
                )
            ):
                # 旧章快照可能已按保留策略清理；来源正文仍在，因此从初始大纲
                # 重放全部来源章比拒绝修复或沿用污染状态更安全。
                replay_from = 1
            self.nm.prepare_chapter_state_reprocessing(
                novel_name,
                replay_from,
                force=True,
            )
            for number in sorted(imported_numbers):
                if number >= replay_from:
                    self.nm.mark_chapter_state_pending(novel_name, number)
            chapters = self.nm.list_chapters(novel_name) or []
            pending = sorted([
                int(c["chapter_number"])
                for c in chapters
                if int(c.get("chapter_number") or 0) in imported_numbers
                if not c.get("state_updated")
                and (c.get("has_content") or int(c.get("size") or 0) > 0)
            ])

        size = self.nm.normalize_continue_batch_size(batch_size)
        batches = [pending[i:i + size] for i in range(0, len(pending), size)]
        total_batches = len(batches)

        lock = _novel_locks[novel_name]
        sm, fm, em, snap_m, mr, etp, _fl = _make_instances(novel_name, self.nm)
        novel_dir = self.nm.get_novel_dir(novel_name)
        synced = 0

        for batch_idx, batch_nums in enumerate(batches):
            batch_no = batch_idx + 1
            chap_label = "、".join(f"第{n}章" for n in batch_nums)
            yield {
                "type": "batch_progress",
                "channel": "state",
                "batch": batch_no,
                "total_batches": total_batches,
                "chapters": batch_nums,
                "message": f"第 {batch_no}/{total_batches} 批：{chap_label}",
            }

            for chapter_number in batch_nums:
                yield {
                    "type": "progress",
                    "channel": "state",
                    "batch": batch_no,
                    "total_batches": total_batches,
                    "chapter_number": chapter_number,
                    "message": f"正在同步第{chapter_number}章状态…",
                }
                content = self.nm.get_chapter_content(novel_name, chapter_number, "final")
                if not content or not str(content).strip():
                    yield {
                        "type": "skip",
                        "channel": "state",
                        "batch": batch_no,
                        "chapter_number": chapter_number,
                        "message": f"第{chapter_number}章正文为空，已跳过",
                    }
                    continue
                try:
                    state_result = _locked(
                        lambda cn=chapter_number: update_world_state(
                            cn,
                            state_manager=sm,
                            file_manager=fm,
                            memory_retriever=mr,
                            novel_dir=novel_dir,
                        ),
                        lock,
                    )
                except Exception as ex:
                    yield {
                        "type": "error",
                        "channel": "state",
                        "batch": batch_no,
                        "chapter_number": chapter_number,
                        "message": _pipeline_error(ex, step="state_update", context="continue"),
                    }
                    return

                entity_timeline_updates = {}
                if isinstance(state_result, tuple):
                    _, entity_timeline_updates = state_result

                if entity_timeline_updates:
                    try:
                        _locked(
                            lambda cn=chapter_number, etu=entity_timeline_updates: etp.process_timeline_updates(cn, etu),
                            lock,
                        )
                    except Exception:
                        pass

                mem_cfg = self.nm.get_novel_config(novel_name).get("memory_system", {})
                try:
                    snapshot_interval = max(1, int(mem_cfg.get("snapshot_interval", 50)))
                except (TypeError, ValueError):
                    snapshot_interval = 50
                try:
                    archive_interval = max(1, int(mem_cfg.get("archive_interval", 100)))
                except (TypeError, ValueError):
                    archive_interval = 100
                try:
                    entity_inactive_window = max(1, int(mem_cfg.get("entity_inactive_window", 100)))
                except (TypeError, ValueError):
                    entity_inactive_window = 100

                if snap_m.should_create_snapshot(chapter_number, snapshot_interval):
                    try:
                        _locked(lambda cn=chapter_number: snap_m.create_milestone_snapshot(cn, sm, fm, em), lock)
                    except Exception:
                        pass

                if chapter_number % archive_interval == 0:
                    try:
                        _locked(
                            lambda cn=chapter_number: em.archive_inactive_entities(
                                cn, inactive_window=entity_inactive_window,
                            ),
                            lock,
                        )
                    except Exception:
                        pass

                try:
                    _locked(
                        lambda cn=chapter_number: self.nm.finalize_chapter_state(
                            novel_name, cn,
                        ),
                        lock,
                    )
                except Exception as ex:
                    yield {
                        "type": "error",
                        "channel": "state",
                        "batch": batch_no,
                        "chapter_number": chapter_number,
                        "message": f"第{chapter_number}章状态备份失败，未标记同步完成：{ex}",
                    }
                    return
                synced += 1
                yield {
                    "type": "step_done",
                    "channel": "state",
                    "batch": batch_no,
                    "total_batches": total_batches,
                    "chapter_number": chapter_number,
                    "message": f"第{chapter_number}章状态已同步",
                }

            yield {
                "type": "batch_done",
                "channel": "state",
                "batch": batch_no,
                "total_batches": total_batches,
                "chapters": batch_nums,
                "message": f"第 {batch_no}/{total_batches} 批状态同步完成（{chap_label}）",
            }

        finalized_count = len([
            c for c in (self.nm.list_chapters(novel_name) or [])
            if c.get("state_updated")
        ])
        try:
            self.nm.sync_continue_project_shelf_meta(novel_name)
        except Exception:
            self.nm.update_meta(novel_name, {
                "status": "preparing",
                "completed_chapters": finalized_count,
            })
        yield {
            "type": "done",
            "channel": "state",
            "message": f"批量状态同步完成（{synced} 章，{total_batches} 批）",
            "synced": synced,
            "batches": total_batches,
        }

    def deconstruct_continue_plot(self, novel_name: str, *, batch_size: int = 3):
        """按指定章数一批，迭代反推/维护各卷剧情块。"""
        if is_running(novel_name):
            raise RuntimeError("仍有生成任务在运行，请先停止后再反推剧情")
        self.nm.require_continue_project(novel_name)
        size = self.nm.normalize_continue_batch_size(batch_size)
        batches = self.nm.list_continue_chapter_batches(novel_name, size)
        if not batches:
            raise ValueError("请先导入章节正文")

        lock = _novel_locks[novel_name]
        sm, fm, em, snap_m, mr, etp, _fl = _make_instances(novel_name, self.nm)
        novel_dir = self.nm.get_novel_dir(novel_name)
        novel_cfg = self.nm.get_novel_config(novel_name)
        total = len(batches)
        done_batches = 0

        for batch_idx, nums in enumerate(batches):
            batch_no = batch_idx + 1
            start_ch, end_ch = nums[0], nums[-1]
            chap_label = "、".join(f"第{n}章" for n in nums)
            yield {
                "type": "batch_progress",
                "channel": "plot",
                "batch": batch_no,
                "total_batches": total,
                "chapters": nums,
                "message": f"第 {batch_no}/{total} 批：{chap_label}",
            }

            targets = self.nm.resolve_volume_targets_for_range(novel_name, start_ch, end_ch)
            if not targets:
                yield {
                    "type": "error",
                    "message": f"第 {batch_no} 批（{chap_label}）未找到可用正文",
                }
                return

            for item in targets:
                vol_key = str(item.get("卷名") or "")
                vol_data = dict(item.get("卷数据") or {})
                batch_digest = str(item.get("本轮参考正文") or "")
                cumulative_digest = str(item.get("已写正文摘要") or "")
                cover = str(item.get("覆盖章节") or "")
                cumulative_cover = str(item.get("累计覆盖章节") or cover)
                anchor = int(item.get("起始章") or start_ch)

                existing_vo = self.nm.get_volume_outlines(novel_name).get(vol_key) or {}
                existing_blocks = existing_vo.get("卷剧情块") if isinstance(existing_vo, dict) else []
                if not isinstance(existing_blocks, list):
                    existing_blocks = []

                if batch_digest:
                    vol_data["本轮参考正文"] = batch_digest
                    vol_data["已写正文摘要"] = cumulative_digest or batch_digest
                    vol_data["已有卷剧情块"] = existing_blocks
                    vol_data["拆书续写说明"] = (
                        f"本轮注入 {chap_label} 正文；累计已分析 {cumulative_cover}。"
                        "请在前轮剧情块基础上迭代维护：归纳已发生剧情、人物状态与卷末悬念，"
                        "并规划后续块故事供 AI 续写衔接。"
                    )
                    vol_data["迭代轮次"] = {"当前": batch_no, "总计": total, "章节号": nums}

                yield {
                    "type": "progress",
                    "channel": "plot",
                    "batch": batch_no,
                    "total_batches": total,
                    "volume": vol_key,
                    "chapters": nums,
                    "message": f"第 {batch_no}/{total} 批 · 「{vol_key}」({chap_label})",
                }
                try:
                    result = _locked(
                        lambda vk=vol_key, vd=vol_data, ac=anchor: generate_volume_outline(
                            vk,
                            vd,
                            sm,
                            memory_retriever=mr,
                            novel_dir=novel_dir,
                            novel_config=novel_cfg,
                            anchor_chapter=ac,
                        ),
                        lock,
                    )
                except Exception as ex:
                    yield {"type": "error", "volume": vol_key, "message": _pipeline_error(ex, step="volume_outline", context="continue")}
                    return
                if isinstance(result, dict):
                    if cumulative_digest and "已写正文摘要" not in result:
                        result["已写正文摘要"] = cumulative_digest[:2000]
                    if cumulative_cover:
                        result["覆盖章节"] = cumulative_cover
                    _locked(lambda vk=vol_key, res=result: self.nm.save_volume_outline(novel_name, vk, res), lock)
                blocks = (result or {}).get("卷剧情块") if isinstance(result, dict) else []
                block_n = len(blocks) if isinstance(blocks, list) else 0
                yield {
                    "type": "step_done",
                    "channel": "plot",
                    "batch": batch_no,
                    "total_batches": total,
                    "volume": vol_key,
                    "chapters": nums,
                    "message": f"第 {batch_no}/{total} 批 · 「{vol_key}」已维护 {block_n} 个剧情块",
                    "block_count": block_n,
                }

            done_batches += 1
            yield {
                "type": "batch_done",
                "channel": "plot",
                "batch": batch_no,
                "total_batches": total,
                "chapters": nums,
                "message": f"第 {batch_no}/{total} 批剧情规划更新完成",
            }

        yield {
            "type": "done",
            "channel": "plot",
            "message": f"剧情规划反推完成（共 {done_batches} 批）",
            "batches": done_batches,
        }

    @_guard_continue_operation("重新逻辑检验")
    def recheck_chapter_logic(
        self,
        novel_name: str,
        chapter_number: int,
        content: str,
        chapter_name: str = "",
        verify_issue_indices: Optional[List[int]] = None,
        user_hint: str = "",
        workflow_id: str = "",
    ) -> Dict[str, Any]:
        """
        仅对当前正文重新执行逻辑检验，更新质量评估侧栏，不更新世界状态。
        用于润色/手改后确认审稿意见是否已修复。
        """
        if is_running(novel_name):
            raise RuntimeError("仍有生成任务在运行，请先停止后再重新检验")

        body = str(content or "").strip()
        chapter_name = str(chapter_name or "").strip()
        if not body:
            raise ValueError("正文内容为空，无法重新检验")
        if any(
            int(row.get("chapter_number") or 0) > int(chapter_number)
            for row in (self.nm.list_chapters(novel_name) or [])
        ):
            raise ValueError("仅支持重新检验最后一章；请先回退其后的章节")

        lock = _novel_locks[novel_name]
        sm, fm, _em, _snap_m, mr, _etp, _fl = _make_instances(novel_name, self.nm)
        novel_dir = self.nm.get_novel_dir(novel_name)

        _persist_log(novel_name, {
            "type": "progress",
            "step": "logic_recheck_start",
            "message": f"── 手动重新检验：第{chapter_number}章 ──",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        if chapter_name:
            try:
                _locked(lambda: sm.merge_chapter_title_from_writer(chapter_number, chapter_name), lock)
            except Exception:
                pass

        _locked(lambda: fm.save_chapter_file(chapter_number, body, "final"), lock)
        _locked(
            lambda: self.nm.mark_chapter_state_pending(novel_name, chapter_number),
            lock,
        )

        prior_review = _locked(lambda: sm.get_chapter_logic_review(chapter_number), lock)
        check_mode, issues_to_verify = resolve_issues_to_verify(
            prior_review, verify_issue_indices=verify_issue_indices
        )
        mode_label = "验证修复" if check_mode == CHECK_MODE_VERIFY else "首次检验"
        _persist_log(novel_name, {
            "type": "progress",
            "step": "logic_recheck_mode",
            "message": f"重新检验模式：{mode_label}（待验证 {len(issues_to_verify or [])} 条）",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        check_result: Dict[str, Any] = {}
        logic_overrides = _workflow_llm_overrides(novel_name, workflow_id, "logic_check")
        try:
            check_result = _locked(
                lambda uh=user_hint: check_chapter_quality(
                    chapter_number, body,
                    state_manager=sm, file_manager=fm,
                    memory_retriever=mr, novel_dir=novel_dir,
                    check_mode=check_mode,
                    issues_to_verify=issues_to_verify,
                    user_hint=uh,
                    llm_overrides=logic_overrides,
                ),
                lock,
            ) or {}
        except Exception as ex:
            _log_agent_step_error(
                novel_name, self.nm,
                step="quality_check",
                agent_label="逻辑检验 Agent",
                ex=ex,
            )
            raise

        try:
            _locked(lambda: sm.save_chapter_logic_review(chapter_number, check_result), lock)
        except Exception:
            pass

        verdict = str(check_result.get("verdict") or "pass")
        issue_count = len(check_result.get("问题列表") or [])
        _persist_log(novel_name, {
            "type": "step_done",
            "step": "quality_check",
            "message": f"重新检验完成：{verdict}，{issue_count}个问题",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        return {
            "success": True,
            "chapter_number": chapter_number,
            "chapter_name": chapter_name,
            "verdict": verdict,
            "issue_count": issue_count,
            "check_mode": check_mode,
            "verify_issue_count": len(issues_to_verify or []),
            "logic_check_enabled": True,
            "state_updated": False,
        }

    @_guard_continue_stream_operation("重新逻辑检验")
    def iter_recheck_chapter_logic_stream(
        self,
        novel_name: str,
        chapter_number: int,
        content: str,
        chapter_name: str = "",
        verify_issue_indices: Optional[List[int]] = None,
        user_hint: str = "",
        workflow_id: str = "",
    ):
        """流式重新检验：yield SSE 事件 dict。"""
        if is_running(novel_name):
            yield {"type": "error", "message": "仍有生成任务在运行，请先停止后再重新检验"}
            return

        body = str(content or "").strip()
        chapter_name = str(chapter_name or "").strip()
        if not body:
            yield {"type": "error", "message": "正文内容为空，无法重新检验"}
            return
        if any(
            int(row.get("chapter_number") or 0) > int(chapter_number)
            for row in (self.nm.list_chapters(novel_name) or [])
        ):
            yield {"type": "error", "message": "仅支持重新检验最后一章；请先回退其后的章节"}
            return

        lock = _novel_locks[novel_name]
        sm, fm, _em, _snap_m, mr, _etp, _fl = _make_instances(novel_name, self.nm)
        novel_dir = self.nm.get_novel_dir(novel_name)

        _persist_log(novel_name, {
            "type": "progress",
            "step": "logic_recheck_start",
            "message": f"── 手动重新检验：第{chapter_number}章 ──",
            "ts": datetime.now().isoformat(),
        }, self.nm)

        if chapter_name:
            try:
                _locked(lambda: sm.merge_chapter_title_from_writer(chapter_number, chapter_name), lock)
            except Exception:
                pass

        _locked(lambda: fm.save_chapter_file(chapter_number, body, "final"), lock)
        _locked(
            lambda: self.nm.mark_chapter_state_pending(novel_name, chapter_number),
            lock,
        )

        prior_review = _locked(lambda: sm.get_chapter_logic_review(chapter_number), lock)
        check_mode, issues_to_verify = resolve_issues_to_verify(
            prior_review, verify_issue_indices=verify_issue_indices
        )

        check_result: Dict[str, Any] = {}
        logic_overrides = _workflow_llm_overrides(novel_name, workflow_id, "logic_check")
        try:
            for evt in iter_check_chapter_quality(
                chapter_number,
                body,
                state_manager=sm,
                file_manager=fm,
                memory_retriever=mr,
                novel_dir=novel_dir,
                check_mode=check_mode,
                issues_to_verify=issues_to_verify,
                user_hint=user_hint,
                llm_overrides=logic_overrides,
            ):
                if evt.get("type") == "done":
                    check_result = evt.get("review") if isinstance(evt.get("review"), dict) else {}
                    try:
                        _locked(lambda: sm.save_chapter_logic_review(chapter_number, check_result), lock)
                    except Exception:
                        pass
                    verdict = str(check_result.get("verdict") or evt.get("verdict") or "pass")
                    issue_count = len(check_result.get("问题列表") or [])
                    _persist_log(novel_name, {
                        "type": "step_done",
                        "step": "quality_check",
                        "message": f"重新检验完成：{verdict}，{issue_count}个问题",
                        "ts": datetime.now().isoformat(),
                    }, self.nm)
                    yield {
                        "type": "done",
                        "success": True,
                        "chapter_number": chapter_number,
                        "chapter_name": chapter_name,
                        "review": check_result,
                        "verdict": verdict,
                        "issue_count": issue_count,
                        "check_mode": check_mode,
                        "verify_issue_count": len(issues_to_verify or []),
                        "logic_check_enabled": True,
                        "state_updated": False,
                    }
                else:
                    yield evt
        except Exception as ex:
            _log_agent_step_error(
                novel_name, self.nm,
                step="quality_check",
                agent_label="逻辑检验 Agent",
                ex=ex,
            )
            yield {"type": "error", "message": str(ex)}

    def request_cancel(
        self,
        novel_name: str,
        *,
        skip_rollback: bool = False,
        run_kind: str = "live",
    ) -> bool:
        kind = normalize_run_kind(run_kind)
        if kind == "auto":
            if is_running(novel_name):
                kind = "live"
            elif is_test_running(novel_name):
                kind = "test"
            else:
                return False
        # “完成”事件会先于 running 标志的最终释放。这个极短窗口内若仍按普通
        # 取消处理，延迟回滚线程可能把刚刚完成状态更新的章节误判成半成品。
        # 单章任务此时已经没有可取消的工作；批量任务则只停止后续章节，并保留
        # 当前已完成章节。
        if kind == "live":
            before = get_generation_status(novel_name)
            current = before.get("current_chapter")
            if (
                current
                and str(before.get("current_step") or "").strip().lower() == "done"
                and self.nm.is_chapter_state_updated(novel_name, int(current))
            ):
                if str(before.get("mode") or "").strip().lower() != "batch":
                    return False
                skip_rollback = True
        ok = request_cancel_generation(
            novel_name,
            skip_rollback=skip_rollback,
            run_kind=kind,
        )
        if not ok or kind != "live":
            return ok
        st = get_generation_status(novel_name)
        chap = st.get("current_chapter")
        if chap and not skip_rollback:
            ch = int(chap)
            _patch_gen_status(
                novel_name,
                stage_message="正在停止并回退本章…",
                streaming_body="",
            )
            threading.Thread(
                target=_deferred_rollback_cancelled_chapter,
                args=(novel_name, ch, self.nm),
                daemon=True,
            ).start()
        elif chap and skip_rollback:
            _patch_gen_status(
                novel_name,
                stage_message="正在停止并保留当前正文…",
                streaming_body="",
                last_error=None,
            )
        return True

    def _cleanup_worker(self, novel_name: str):
        _clear_rollback_applied(novel_name)
        with _workers_lock:
            _novel_workers.pop(novel_name, None)

    def start_generate_chapter_detached(
            self,
            novel_name: str,
            chapter_number: int,
            pipeline_mode: str = "full",
            user_hint: str = "",
    ):
        """
        在后台线程中执行章节生成，避免绑定到 SSE 请求生命周期。
        这样即便前端刷新/断开连接，任务也会继续运行。
        """
        with _workers_lock:
            worker = _novel_workers.get(novel_name)
            if worker and worker.is_alive():
                raise RuntimeError("任务正在执行中")
            # 在线程真正获得调度前先占位，避免备份/恢复/清理从启动窗口插入。
            if not try_acquire_running(novel_name, chapter_number):
                raise RuntimeError("任务正在执行中")

            def _worker():
                try:
                    async def _consume():
                        async for _ in self.run_generate_chapter(
                                novel_name,
                                chapter_number,
                                pipeline_mode=pipeline_mode,
                                user_hint=user_hint,
                                running_preacquired=True,
                        ):
                            pass
                    asyncio.run(_consume())
                finally:
                    # 工作流解析失败时还未进入引擎，由后台线程兜底释放预约。
                    _set_running(novel_name, False)
                    self._cleanup_worker(novel_name)

            thread = threading.Thread(
                target=_worker,
                name=f"gen-{novel_name}-{chapter_number}",
                daemon=True,
            )
            _novel_workers[novel_name] = thread
            try:
                thread.start()
            except Exception:
                _novel_workers.pop(novel_name, None)
                _set_running(novel_name, False)
                raise

    def start_generate_range_detached(
            self,
            novel_name: str,
            start_chapter: int,
            end_chapter: int,
            workflow_id: str = "",
            pipeline_mode: str = "full",
    ):
        """在后台线程中按顺序生成一段章节。"""
        workflow_id = str(workflow_id or "").strip()
        pipeline_mode = str(pipeline_mode or "full").strip().lower() or "full"
        with _workers_lock:
            worker = _novel_workers.get(novel_name)
            if worker and worker.is_alive():
                raise RuntimeError("任务正在执行中")
            # 在线程启动前原子占位，避免 start 接口已经返回、worker 尚未调度时，
            # /logs 短暂报告 running=false，导致前端停止轮询并错过后台错误。
            if not try_acquire_running(novel_name, start_chapter):
                raise RuntimeError("任务正在执行中")

            def _worker():
                aborted = False
                try:
                    _patch_gen_status(
                        novel_name,
                        mode="batch",
                        start_chapter=start_chapter,
                        end_chapter=end_chapter,
                        current_chapter=start_chapter,
                        current_step=None,
                        stage_message=f"批量生成：第{start_chapter}–{end_chapter}章",
                        streaming_body="",
                        last_completed_chapter=None,
                        last_error=None,
                        aborted=False,
                        cancel_requested=False,
                    )
                    _persist_log(novel_name, {
                        "type": "progress",
                        "step": "batch_start",
                        "message": f"── 后台批量任务启动：第{start_chapter}章至第{end_chapter}章 ──",
                        "ts": datetime.now().isoformat(),
                    }, self.nm)
                    _clear_cancel_flag(novel_name)

                    async def _consume():
                        nonlocal aborted
                        for chap in range(start_chapter, end_chapter + 1):
                            if aborted or _is_cancel_requested(novel_name):
                                aborted = True
                                _patch_gen_status(
                                    novel_name,
                                    aborted=True,
                                    stage_message="用户已停止批量任务",
                                )
                                break
                            _patch_gen_status(
                                novel_name,
                                current_chapter=chap,
                                streaming_body="",
                                current_step=None,
                                stage_message=f"准备生成第{chap}章…",
                            )
                            async for event in self.run_generate_chapter(
                                novel_name,
                                chap,
                                manage_running=False,
                                workflow_id=workflow_id,
                                pipeline_mode=pipeline_mode,
                            ):
                                if _is_cancel_requested(novel_name):
                                    aborted = True
                                    break
                                if event.get("type") == "error":
                                    aborted = True
                                    if event.get("step") == "cancel":
                                        _patch_gen_status(
                                            novel_name,
                                            aborted=True,
                                            stage_message="用户已停止批量任务",
                                        )
                                    else:
                                        _patch_gen_status(
                                            novel_name,
                                            last_error=str(event.get("message") or "生成失败"),
                                            aborted=True,
                                            stage_message=f"第{chap}章失败，已停止批量任务",
                                        )
                                    break
                            if _is_cancel_requested(novel_name):
                                aborted = True
                                _persist_log(novel_name, {
                                    "type": "progress",
                                    "step": "batch_cancel",
                                    "message": "── 用户已停止批量任务 ──",
                                    "ts": datetime.now().isoformat(),
                                }, self.nm)
                            if aborted:
                                _persist_log(novel_name, {
                                    "type": "error",
                                    "step": "batch_abort",
                                    "message": (
                                        f"── 批量任务已中止：第{chap}章出错，"
                                        f"未继续生成第{chap + 1}章至第{end_chapter}章 ──"
                                    ),
                                    "ts": datetime.now().isoformat(),
                                }, self.nm)
                                break
                    asyncio.run(_consume())
                except Exception as ex:
                    aborted = True
                    err_msg = _format_llm_error(
                        ex,
                        agent_label="正文写作 Agent",
                        novel_name=novel_name,
                        novel_manager=self.nm,
                    )
                    _patch_gen_status(
                        novel_name,
                        last_error=err_msg,
                        aborted=True,
                        stage_message="生成任务异常结束",
                    )
                    _persist_log(novel_name, {
                        "type": "error",
                        "step": "batch_runtime",
                        "message": err_msg,
                        "ts": datetime.now().isoformat(),
                    }, self.nm)
                finally:
                    _set_running(novel_name, False)
                    if not aborted:
                        _persist_log(novel_name, {
                            "type": "progress",
                            "step": "batch_done",
                            "message": f"── 后台批量任务结束：第{start_chapter}章至第{end_chapter}章 ──",
                            "ts": datetime.now().isoformat(),
                        }, self.nm)
                    self._cleanup_worker(novel_name)
                    _clear_gen_status(novel_name)
                    _clear_cancel_flag(novel_name)
                    _clear_rollback_applied(novel_name)

            thread = threading.Thread(
                target=_worker,
                name=f"gen-range-{novel_name}-{start_chapter}-{end_chapter}",
                daemon=True,
            )
            _novel_workers[novel_name] = thread
            try:
                thread.start()
            except Exception:
                _novel_workers.pop(novel_name, None)
                _set_running(novel_name, False)
                raise

    def start_resume_workflow_detached(self, record) -> None:
        """后台续跑一次正文工作流；不经过传统协作管线。"""
        novel_name = str(getattr(record, "novel_name", "") or "")
        chapter_number = int(getattr(record, "chapter_number", 0) or 0)
        workflow = dict(getattr(record, "workflow_snapshot", None) or {})
        target_node_id = str(
            getattr(record, "resume_node_id", "")
            or getattr(record, "failed_node_id", "")
            or ""
        )
        user_requirement = str((getattr(record, "run_inputs", None) or {}).get("user_requirement") or "")
        if not novel_name or chapter_number <= 0 or not workflow or not target_node_id:
            raise RuntimeError("运行检查点不完整，无法继续")
        from backend.document_slot_manager import DocumentSlotManager
        slot_check = DocumentSlotManager()
        try:
            slot_check.load_dict_list(list(getattr(record, "document_slots", None) or []))
        except ValueError as exc:
            raise RuntimeError(f"断点输出已损坏，已阻止不安全续跑：{exc}") from exc

        with _workers_lock:
            worker = _novel_workers.get(novel_name)
            if worker and worker.is_alive():
                raise RuntimeError("该小说已有生成任务在执行")
            if not try_acquire_running(novel_name, chapter_number):
                raise RuntimeError("该小说已有生成任务在执行")
            _clear_cancel_flag(novel_name)
            _clear_rollback_applied(novel_name)
            _patch_gen_status(
                novel_name,
                cancel_requested=False,
                last_error=None,
                aborted=False,
                streaming_body="",
                node_streams={},
                write_pass=0,
                current_chapter=chapter_number,
            )

            def _worker():
                try:
                    async def _consume():
                        async for _ in self.run_generate_chapter(
                            novel_name,
                            chapter_number,
                            manage_running=False,
                            workflow_override=workflow,
                            user_hint=user_requirement,
                            run_scope="resume",
                            target_node_id=target_node_id,
                            initial_document_slots=list(getattr(record, "document_slots", None) or []),
                            initial_node_states=dict(getattr(record, "node_states", None) or {}),
                            initial_context_state=dict(getattr(record, "context_state", None) or {}),
                            parent_run_id=str(getattr(record, "run_id", "") or ""),
                            attempt=int(getattr(record, "attempt", 1) or 1) + 1,
                        ):
                            pass
                    asyncio.run(_consume())
                finally:
                    _set_running(novel_name, False)
                    _clear_cancel_flag(novel_name)
                    _clear_rollback_applied(novel_name)
                    self._cleanup_worker(novel_name)

            thread = threading.Thread(
                target=_worker,
                name=f"resume-{novel_name}-{chapter_number}",
                daemon=True,
            )
            _novel_workers[novel_name] = thread
            try:
                thread.start()
            except Exception:
                _novel_workers.pop(novel_name, None)
                _set_running(novel_name, False)
                raise

    async def run_generate_outline(self, answers: dict):
        """生成大纲（不绑定具体小说，使用临时目录）"""
        yield {"type": "progress", "step": "outline", "message": "正在调用大纲生成 Agent，请稍候...", "ts": datetime.now().isoformat()}

        loop = asyncio.get_event_loop()

        s1 = answers.get("一、核心定位", {})
        s2 = answers.get("二、类型与风格", {})
        s3 = answers.get("三、故事基础设定", {})
        s4 = answers.get("四、创作规模与节奏", {})
        s5 = answers.get("五、参考与偏好", {})
        s6 = answers.get("六、协作偏好", {})
        s7 = answers.get("七、系统初始预设", {})
        s8 = answers.get("八、AI分析备注", {})

        novel_theme = s1.get("一句话卖点", "") + " " + s1.get("核心主题", "")
        novel_type = s2.get("主类型", "")
        try:
            # 优先读取精确的数字输入字段
            direct = s4.get("目标章节数", "")
            if direct and str(direct).strip().isdigit():
                target_chapters = int(str(direct).strip())
            else:
                nums = re.findall(r'\d+', str(s4.get("总篇幅", "10")))
                target_chapters = int(nums[0]) if nums else 10
        except Exception:
            target_chapters = 10

        core_settings = {
            "细分类型": s2.get("细分类型标签", ""),
            "叙事风格": s2.get("叙事风格", ""),
            "目标读者": s2.get("目标读者", ""),
            "频道定位": s2.get("频道定位", ""),
            "故事起点": s1.get("故事起点", ""),
            "故事终点": s1.get("故事终点", ""),
            "世界观背景": s3.get("世界观背景", ""),
            "核心世界观规则": s3.get("核心世界观规则", ""),
            "世界观奇观母题": s3.get("世界观奇观母题", ""),
            "文明底层矛盾": s3.get("文明底层矛盾", ""),
            "代价机制": s3.get("代价机制", ""),
            "世界观分层与投放节奏": s3.get("世界观分层与投放节奏", ""),
            "金手指与系统设定": s3.get("金手指与系统设定", ""),
            "金手指露出节奏": s3.get("金手指露出节奏", ""),
            "金手指使用细则": s3.get("金手指使用细则", ""),
            "世界观展开方式": s3.get("世界观展开方式", ""),
            "力量体系复杂度": s3.get("力量体系复杂度", ""),
            "力量体系类型提示": s3.get("力量体系类型提示", ""),
            "主角身份特质": s3.get("主角身份特质", ""),
            "主角详细设定": s3.get("主角详细设定", ""),
            "角色命名风格": s3.get("角色命名风格", ""),
            "禁用名字": s3.get("禁用名字（可选）", ""),
            "主角成长节奏": s3.get("主角成长节奏", ""),
            "核心配角设定": s3.get("核心配角设定", ""),
            "感情线比重": s3.get("感情线比重", ""),
            "核心冲突类型": s3.get("核心冲突类型", ""),
            "反派层次": s3.get("反派层次", ""),
            "分卷阶段": s4.get("分卷阶段", ""),
            "创作节奏": s4.get("创作节奏", ""),
            "参考作品": s5.get("参考作品", ""),
            "不想出现的元素": s5.get("不想出现的元素", ""),
            "伏笔与悬念密度": s5.get("伏笔与悬念密度", ""),
            "最在意的部分": s5.get("最在意的部分", ""),
            "协作角色": s6.get("协作角色", ""),
            "协作方式": s6.get("协作方式", ""),
            "生成策略预设": s7.get("生成策略预设", ""),
            "一致性保护等级": s7.get("一致性保护等级", ""),
            "角色管理策略": s7.get("角色管理策略", ""),
            "伏笔策略": s7.get("伏笔策略", ""),
            "AI分析备注": s8.get("AI补充洞察", ""),
        }

        # 大纲生成用临时 StateManager 和临时目录，conversation_id 暂存在临时目录
        tmp_dir = tempfile.mkdtemp(prefix="winknovel_outline_")
        tmp_sm = StateManager(os.path.join(tmp_dir, "world_state.json"))

        def _run():
            return generate_outline(novel_theme, novel_type, target_chapters, core_settings,
                                    state_manager=tmp_sm, novel_dir=tmp_dir)

        try:
            t0 = datetime.now()
            outline = await loop.run_in_executor(None, _run)
            dt = (datetime.now() - t0).total_seconds() * 1000
            append_agent_trace(
                WORKSPACE_ROOT,
                agent="outline",
                kind="outline",
                novel_name="",
                chapter_number=None,
                request={
                    "novel_theme": novel_theme,
                    "novel_type": novel_type,
                    "target_chapters": target_chapters,
                    "core_settings": core_settings,
                },
                response=outline,
                status="success",
                duration_ms=dt,
            )
            # 读取临时目录中保存的 conversation_id，随大纲数据一起返回给前端
            tmp_conv_file = os.path.join(tmp_dir, "conversations.json")
            conversations = {}
            if os.path.exists(tmp_conv_file):
                with open(tmp_conv_file, "r", encoding="utf-8") as f:
                    conversations = json.load(f)
            yield {"type": "outline_ready", "step": "outline", "message": "大纲生成完成，请确认",
                   "data": outline, "conversations": conversations,
                   "tmp_dir": tmp_dir,
                   "ts": datetime.now().isoformat()}
        except Exception as e:
            try:
                append_agent_trace(
                    WORKSPACE_ROOT,
                    agent="outline",
                    kind="outline",
                    novel_name="",
                    chapter_number=None,
                    request={
                        "novel_theme": novel_theme,
                        "novel_type": novel_type,
                        "target_chapters": target_chapters,
                        "core_settings": core_settings,
                    },
                    response=None,
                    status="error",
                    error=str(e),
                )
            except Exception:
                pass
            yield {"type": "error", "step": "outline", "message": _pipeline_error(e, step="outline"), "ts": datetime.now().isoformat()}

    async def run_traditional_generate_chapter(
            self,
            novel_name: str,
            chapter_number: int,
            *,
            manage_running: bool = True,
            running_preacquired: bool = False,
            user_hint: str = "",
            write_only: bool = False,
    ):
        """传统模式：工作流引擎出现前的直连章节管线。

        顺序调用：准备卷上下文 →（必要时）块纲 → 写作 → 状态更新 → 收尾。
        write_only=True 时仅写作并落草稿，不跑状态更新（对应正文区「AI 生成」）。
        逻辑检验不自动跑（与前端 logicCheckEnabled=false 一致，仅可由「重新检验」按需触发）。
        不加载任何 workflow JSON，也不会经过开始/结束节点写回。
        """
        from backend.chapter_step_registry import (
            ChapterPipelineContext,
            ChapterPipelineDeps,
            finalize_chapter,
            prepare_volume_context,
            step_block_outline,
            step_snapshot,
            step_state_update,
            step_write,
        )

        user_hint = str(user_hint or "").strip()
        write_only = bool(write_only)
        mode_label = "传统模式·仅写作" if write_only else "传统模式"
        if manage_running:
            if not running_preacquired and not try_acquire_running(novel_name, chapter_number):
                yield {
                    "type": "error",
                    "step": "busy",
                    "message": "已有生成任务在执行，请稍后再试",
                    "ts": datetime.now().isoformat(),
                }
                return
            _clear_cancel_flag(novel_name)
            _clear_rollback_applied(novel_name)
            _patch_gen_status(
                novel_name,
                mode="single",
                start_chapter=chapter_number,
                end_chapter=chapter_number,
                current_chapter=chapter_number,
                current_step="start",
                stage_message=f"── 开始生成第{chapter_number}章（{mode_label}）──",
                streaming_body="",
                last_error=None,
                aborted=False,
                cancel_requested=False,
            )

        try:
            sm, fm, em, snap_m, mr, etp, fl = _make_instances(novel_name, self.nm)
            novel_dir = self.nm.get_novel_dir(novel_name)
            novel_config = self.nm.get_novel_config(novel_name)
            lock = _novel_locks[novel_name]
        except Exception as ex:
            entry = {
                "type": "error",
                "step": "setup",
                "message": _pipeline_error(ex, step="setup"),
                "pipeline_mode": "traditional",
                "ts": datetime.now().isoformat(),
            }
            try:
                _persist_log(novel_name, entry, self.nm)
            except Exception:
                pass
            if manage_running:
                _set_running(novel_name, False)
            yield entry
            return
        ctx = ChapterPipelineContext(chapter_number=chapter_number, user_hint=user_hint)
        writer_raw_parts: list[str] = []
        writer_stream_body = ""
        writer_last_parse_at = 0.0

        def emit(entry: dict, *, persist: bool = True):
            nonlocal writer_stream_body, writer_last_parse_at
            etype = entry.get("type")
            step = entry.get("step")
            if etype == "progress":
                patch = {"current_chapter": chapter_number, "current_step": step}
                if not _is_cancel_requested(novel_name):
                    patch["stage_message"] = entry.get("message")
                _patch_gen_status(novel_name, **patch)
                if step != "write":
                    writer_raw_parts.clear()
                    writer_stream_body = ""
                    writer_last_parse_at = 0.0
                    _patch_gen_status(novel_name, streaming_body="")
            elif etype == "delta" and step == "write":
                if _is_cancel_requested(novel_name):
                    return entry
                piece = str(entry.get("delta") or "")
                if piece:
                    writer_raw_parts.append(piece)
                    now = time.monotonic()
                    if now - writer_last_parse_at >= 0.05:
                        writer_last_parse_at = now
                        writer_stream_body = _extract_body_from_writer_raw(
                            "".join(writer_raw_parts),
                        ) or ""
                    entry["body"] = writer_stream_body
                    if writer_stream_body:
                        _patch_gen_status(
                            novel_name,
                            streaming_body=writer_stream_body,
                            current_step="write",
                            current_chapter=chapter_number,
                            write_pass=ctx.write_pass,
                        )
            elif etype == "step_done" and step == "write":
                writer_raw_parts.clear()
                writer_stream_body = ""
                writer_last_parse_at = 0.0
                _patch_gen_status(novel_name, streaming_body="")
            elif etype == "done":
                writer_raw_parts.clear()
                writer_stream_body = ""
                writer_last_parse_at = 0.0
                _patch_gen_status(
                    novel_name,
                    last_completed_chapter=entry.get("chapter_number") or chapter_number,
                    streaming_body="",
                    current_step="done",
                    stage_message=entry.get("message"),
                )
            elif etype == "error":
                writer_raw_parts.clear()
                _patch_gen_status(
                    novel_name,
                    last_error=str(entry.get("message") or "生成失败"),
                    aborted=True,
                    streaming_body="",
                )
            entry.setdefault("pipeline_mode", "traditional")
            # 传统模式绝不带工作流信号，避免前端误判切到工作流 UI
            entry.pop("workflow_id", None)
            entry.pop("workflow_node", None)
            if persist:
                _persist_log(novel_name, entry, self.nm)
            return entry

        deps = ChapterPipelineDeps(
            novel_name=novel_name,
            chapter_number=chapter_number,
            novel_manager=self.nm,
            sm=sm,
            fm=fm,
            em=em,
            snap_m=snap_m,
            mr=mr,
            etp=etp,
            fl=fl,
            novel_dir=novel_dir,
            novel_config=novel_config,
            lock=lock,
            user_hint=user_hint,
            emit=emit,
        )

        try:
            try:
                self.nm.assert_continue_ready_for_generation(novel_name)
            except ValueError as error:
                yield emit({
                    "type": "error",
                    "step": "readiness",
                    "message": str(error),
                    "code": "CONTINUE_WORKSPACE_NOT_READY",
                    "ts": datetime.now().isoformat(),
                })
                return
            try:
                self.nm.prepare_chapter_for_generation(
                    novel_name,
                    chapter_number,
                )
            except ValueError as error:
                yield emit({
                    "type": "error",
                    "step": "generation_preparation",
                    "message": str(error),
                    "code": "CHAPTER_GENERATION_NOT_ALLOWED",
                    "ts": datetime.now().isoformat(),
                })
                return
            yield emit({
                "type": "progress",
                "step": "start",
                "message": f"── 开始生成第{chapter_number}章（{mode_label}，不走工作流）──",
                "ts": datetime.now().isoformat(),
            })

            await prepare_volume_context(deps, ctx)
            if _is_cancel_requested(novel_name):
                yield emit(_emit_chapter_cancel(novel_name, chapter_number, self.nm, lock))
                return

            async for ev in step_block_outline(deps, ctx):
                yield ev
                if ctx.done_early:
                    return
                if _is_cancel_requested(novel_name):
                    yield emit(_emit_chapter_cancel(novel_name, chapter_number, self.nm, lock))
                    return

            async for ev in step_write(deps, ctx):
                yield ev
                if ctx.done_early:
                    return
                if _is_cancel_requested(novel_name):
                    yield emit(_emit_chapter_cancel(novel_name, chapter_number, self.nm, lock))
                    return

            if not str(ctx.chapter_body or "").strip():
                yield emit({
                    "type": "error",
                    "step": "write",
                    "message": "传统模式写作完成但未得到正文",
                    "ts": datetime.now().isoformat(),
                })
                return

            if write_only:
                yield emit({
                    "type": "done",
                    "step": "write_only",
                    "message": "正文已写入，请编辑后执行检验与状态更新",
                    "chapter_number": chapter_number,
                    "ts": datetime.now().isoformat(),
                })
                return

            async for ev in step_state_update(deps, ctx):
                yield ev
                if ctx.done_early:
                    return
                if _is_cancel_requested(novel_name):
                    yield emit(_emit_chapter_cancel(novel_name, chapter_number, self.nm, lock))
                    return

            async for ev in step_snapshot(deps, ctx):
                yield ev

            async for ev in finalize_chapter(deps, ctx):
                yield ev
        except Exception as ex:
            yield emit({
                "type": "error",
                "step": "chapter",
                "message": _pipeline_error(ex, step="chapter"),
                "ts": datetime.now().isoformat(),
            })
        finally:
            if manage_running:
                _set_running(novel_name, False)

    async def run_generate_chapter(
            self,
            novel_name: str,
            chapter_number: int,
            manage_running: bool = True,
            pipeline_mode: str = "full",
            user_hint: str = "",
            workflow_id: str = "",
            workflow_override: Optional[dict] = None,
            running_preacquired: bool = False,
            dry_run: bool = False,
            run_scope: str = "full",
            target_node_id: str = "",
            initial_document_slots: Optional[List[dict]] = None,
            initial_node_states: Optional[Dict[str, Dict[str, Any]]] = None,
            initial_context_state: Optional[Dict[str, Any]] = None,
            parent_run_id: str = "",
            attempt: int = 1,
    ):
        """生成单章：按本书绑定的工作流（或 pipeline_mode / workflow_id）执行。

        pipeline_mode:
          - traditional: 直连旧管线（块纲→写作→状态更新，不加载工作流、不自动逻辑检验）
          - full: 使用本书工作流或标准预设（默认）
          - write_only: 草稿流（仅写作 + 人工确认）
        """
        mode = str(pipeline_mode or "full").strip().lower() or "full"
        user_hint = str(user_hint or "").strip()

        if mode == "traditional" and not (isinstance(workflow_override, dict) and workflow_override):
            async for event in self.run_traditional_generate_chapter(
                novel_name,
                chapter_number,
                manage_running=manage_running,
                running_preacquired=running_preacquired,
                user_hint=user_hint,
            ):
                yield event
            return

        from backend.workflow_store import resolve_workflow_for_generation
        from backend.chapter_workflow_nodes import normalize_workflow
        from backend.workflow_engine import validate_workflow

        if isinstance(workflow_override, dict) and workflow_override:
            workflow = normalize_workflow(workflow_override)
        else:
            try:
                workflow = resolve_workflow_for_generation(
                    novel_name,
                    workflow_id=workflow_id,
                    pipeline_mode=mode,
                )
            except ValueError as ex:
                entry = {
                    "type": "error",
                    "step": "workflow",
                    "message": str(ex),
                    "workflow_id": str(workflow_id or "").strip(),
                    "ts": datetime.now().isoformat(),
                }
                _persist_log(novel_name, entry, self.nm)
                yield entry
                return
        workflow_ok, workflow_errors = validate_workflow(workflow)
        if not workflow_ok:
            entry = {
                "type": "error",
                "step": "workflow",
                "message": "工作流无法运行：" + "；".join(workflow_errors),
                "code": "WORKFLOW_INVALID",
                "workflow_id": str(workflow.get("id") or workflow_id or "").strip(),
                "ts": datetime.now().isoformat(),
            }
            _persist_log(novel_name, entry, self.nm)
            yield entry
            return
        async for event in self._workflow_engine.run(
            novel_name,
            chapter_number,
            workflow,
            manage_running=manage_running,
            running_preacquired=running_preacquired,
            user_hint=user_hint,
            pipeline_mode=mode,
            dry_run=dry_run,
            run_scope=run_scope,
            target_node_id=target_node_id,
            initial_document_slots=initial_document_slots,
            initial_node_states=initial_node_states,
            initial_context_state=initial_context_state,
            parent_run_id=parent_run_id,
            attempt=attempt,
        ):
            yield event
        return


    async def run_refine_chapter(
        self,
        novel_name: str,
        chapter_number: int,
        user_requirements: str = "",
    ):
        """润色单章：SSE 流式返回，结果写入 data/chapters/refine/第N章.txt"""
        loop = asyncio.get_event_loop()
        lock = _novel_locks[novel_name]
        sm, fm, *_rest = _make_instances(novel_name, self.nm)
        novel_dir = self.nm.get_novel_dir(novel_name)
        novel_config = self.nm.get_novel_config(novel_name)

        original_content = self.nm.get_chapter_content(novel_name, chapter_number)
        if original_content is None or not str(original_content).strip():
            yield {
                "type": "error",
                "step": "refine",
                "message": f"第{chapter_number}章暂无正文，无法润色",
                "ts": datetime.now().isoformat(),
            }
            return

        refine_raw_parts: list[str] = []

        yield {
            "type": "progress",
            "step": "refine",
            "message": f"正在润色第{chapter_number}章...",
            "ts": datetime.now().isoformat(),
        }

        try:
            t0 = datetime.now()
            delta_queue: "queue.Queue[str]" = queue.Queue()

            def _on_refine_delta(delta: str):
                if not delta:
                    return
                try:
                    delta_queue.put_nowait(str(delta))
                except Exception:
                    pass

            refine_future = loop.run_in_executor(
                None,
                lambda: _locked(
                    lambda: refine_chapter_content(
                        chapter_number,
                        original_content=str(original_content),
                        state_manager=sm,
                        file_manager=fm,
                        novel_dir=novel_dir,
                        novel_config=novel_config,
                        user_requirements=user_requirements,
                        on_delta=_on_refine_delta,
                    ),
                    lock,
                ),
            )

            while True:
                drained = False
                drained_pieces: list[str] = []
                while True:
                    try:
                        piece = delta_queue.get_nowait()
                    except queue.Empty:
                        break
                    drained = True
                    refine_raw_parts.append(piece)
                    drained_pieces.append(piece)
                if drained_pieces:
                    body = _extract_body_from_writer_raw("".join(refine_raw_parts))
                    for piece in drained_pieces:
                        yield {
                            "type": "delta",
                            "step": "refine",
                            "delta": piece,
                            "body": body or "",
                            "ts": datetime.now().isoformat(),
                        }
                if refine_future.done():
                    break
                if not drained:
                    await asyncio.sleep(0.05)

            result = await refine_future
            dt = (datetime.now() - t0).total_seconds() * 1000
            body = str(result.get("正文", "") or "")
            if not body.strip():
                body = _extract_body_from_writer_raw("".join(refine_raw_parts))
            if body.strip():
                _locked(lambda: fm.save_refine_chapter(chapter_number, body), lock)

            try:
                append_agent_trace(
                    WORKSPACE_ROOT,
                    agent="refine",
                    kind="refine",
                    novel_name=novel_name,
                    chapter_number=chapter_number,
                    request={"chapter_number": chapter_number},
                    response={"正文长度": len(body)},
                    status="success",
                    duration_ms=dt,
                )
            except Exception:
                pass

            yield {
                "type": "step_done",
                "step": "refine",
                "message": f"第{chapter_number}章润色完成",
                "ts": datetime.now().isoformat(),
            }
            yield {
                "type": "done",
                "step": "refine",
                "message": f"第{chapter_number}章润色完成",
                "chapter_number": chapter_number,
                "body": body,
                "ts": datetime.now().isoformat(),
            }
        except Exception as ex:
            try:
                append_agent_trace(
                    WORKSPACE_ROOT,
                    agent="refine",
                    kind="refine",
                    novel_name=novel_name,
                    chapter_number=chapter_number,
                    request={"chapter_number": chapter_number},
                    response=None,
                    status="error",
                    error=str(ex),
                )
            except Exception:
                pass
            yield {
                "type": "error",
                "step": "refine",
                "message": _pipeline_error(ex, step="refine"),
                "ts": datetime.now().isoformat(),
            }


def _locked(fn, lock: threading.Lock):
    with lock:
        return fn()


def _volume_has_blocks(vol_data: dict) -> bool:
    if not isinstance(vol_data, dict):
        return False
    for key in ("卷剧情块", "卷剧情节拍"):
        v = vol_data.get(key)
        if isinstance(v, list) and v:
            return True
    return False


def _find_block_blueprint_from_vol_data(vol_data: dict, chapter_number: int, volume_outline: dict = None) -> dict:
    """
    新大纲：若有「卷剧情块」（由卷纲 Agent 产出；兼容旧称卷剧情节拍），
    则当前章所在块与块纲一一对应，蓝图仅含该块 + 段落区间。
    旧大纲或无块数据时退回整卷对象，由块纲 Agent 自行收束。
    """
    from utils.memory_retriever import build_block_blueprint_from_volume_beats
    # 优先用 volume_outlines.json 的卷纲结果定位（避免依赖 outline.json 回写或推断）。
    source = volume_outline if isinstance(volume_outline, dict) and volume_outline else vol_data
    bp = build_block_blueprint_from_volume_beats(source, chapter_number)
    if bp is not None:
        return bp
    return vol_data or {}
