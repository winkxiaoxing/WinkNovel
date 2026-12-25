"""章节写作工作流执行引擎。"""

from __future__ import annotations

import json
import asyncio
import hashlib
import os
import queue
import re
import time
from collections import defaultdict, deque
from datetime import datetime
from typing import Any, AsyncIterator, Dict, List, Optional, Set, Tuple

from backend.chapter_step_registry import (
    ChapterPipelineContext,
    ChapterPipelineDeps,
    finalize_chapter,
    prepare_volume_context,
    step_block_outline,
    step_gate,
    step_input_context,
    step_logic_check,
    step_refine,
    step_snapshot,
    step_state_update,
    step_write,
)
from backend.chapter_workflow_nodes import (
    DEFAULT_PAST_PLOT_SUMMARIES_WINDOW,
    MAX_PAST_PLOT_SUMMARIES_WINDOW,
    MAX_RECENT_CHAPTERS_WINDOW,
    NODE_TYPES,
    normalize_workflow,
)
from backend.document_slot_manager import DocumentSlotManager
from backend.run_history_store import RunHistoryStore, RunRecord, _PROCESS_ID, new_run_id
from backend.workflow_config import normalize_node_config, resolve_node_prompt, resolve_node_prompt_messages
from backend.workflow_context import build_workflow_context, extract_context_fields, normalize_context_field_names
from core.agent_client import get_client
from backend.task_runner import (
    _append_node_stream,
    _clear_cancel_flag,
    _clear_rollback_applied,
    _emit_chapter_cancel,
    _is_cancel_requested,
    _locked,
    _make_instances,
    _patch_gen_status,
    _persist_log,
    _set_running,
    _set_test_running,
    cancel_key_for,
    get_generation_status,
    is_running,
    try_acquire_running,
    try_acquire_test_running,
)


def _ts() -> str:
    return datetime.now().isoformat()


def _recent_chapters_window(value: Any, maximum: int = MAX_RECENT_CHAPTERS_WINDOW) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = maximum
    safe_maximum = max(1, min(MAX_RECENT_CHAPTERS_WINDOW, int(maximum or MAX_RECENT_CHAPTERS_WINDOW)))
    return max(1, min(safe_maximum, parsed))


def _past_plot_summaries_window(
    value: Any,
    maximum: int = MAX_PAST_PLOT_SUMMARIES_WINDOW,
) -> int:
    safe_maximum = max(
        1,
        min(
            MAX_PAST_PLOT_SUMMARIES_WINDOW,
            int(maximum or MAX_PAST_PLOT_SUMMARIES_WINDOW),
        ),
    )
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = min(DEFAULT_PAST_PLOT_SUMMARIES_WINDOW, safe_maximum)
    return max(1, min(safe_maximum, parsed))


def _sha256_text(value: Any) -> str:
    return hashlib.sha256(str(value or "").encode("utf-8")).hexdigest()


def _is_transient_workflow_error(exc: Exception) -> bool:
    text = str(exc or "").lower()
    markers = (
        "timeout", "timed out", "429", "rate limit", "too many requests",
        "502", "503", "504", "connection reset", "connection aborted",
        "temporary", "temporarily", "网络", "超时", "限流", "连接重置", "服务繁忙",
    )
    return any(marker in text for marker in markers)


def _persistable_events(events: List[dict]) -> List[dict]:
    """运行历史保留可诊断元数据，不默认复制流式正文或完整上下文。"""
    result: List[dict] = []
    for raw in events or []:
        if not isinstance(raw, dict) or raw.get("type") == "delta":
            continue
        event = dict(raw)
        event.pop("body", None)
        llm_input = event.pop("llm_input", None)
        if isinstance(llm_input, dict):
            prompt = str(llm_input.get("prompt") or "")
            global_input = str(llm_input.get("global_input") or "")
            local_input = str(llm_input.get("local_input") or "")
            event["llm_audit"] = {
                "prompt_sha256": _sha256_text(prompt),
                "prompt_preview": prompt[:160],
                "prompt_chars": len(prompt),
                "global_input_sha256": _sha256_text(global_input),
                "global_input_chars": len(global_input),
                "local_input_sha256": _sha256_text(local_input),
                "local_input_chars": len(local_input),
                "global_fields": list(llm_input.get("global_fields") or []),
            }
        if event.get("output_preview"):
            output = str(event.pop("output_preview") or "")
            event["output_audit"] = {"sha256": _sha256_text(output), "chars": len(output)}
        result.append(event)
    return result[-1000:]


def _json_text(data: Any) -> str:
    try:
        return json.dumps(data, ensure_ascii=False, indent=2)
    except Exception:
        return str(data or "")


def _is_loop_retry_edge(edge: Dict[str, Any], nodes_by_id: Dict[str, Dict[str, Any]]) -> bool:
    source = nodes_by_id.get(str(edge.get("source") or "")) or {}
    return (
        str(source.get("type") or "") == "loop"
        and str(edge.get("sourceHandle") or "") == "retry"
    )


def _control_flow_edges(workflow: Dict[str, Any]) -> List[Dict[str, Any]]:
    """返回用于拓扑校验的边；loop.retry 是显式重试边，不参与 DAG 排序。"""
    nodes_by_id = _node_map(workflow)
    return [
        edge
        for edge in (workflow.get("edges") or [])
        if isinstance(edge, dict) and not _is_loop_retry_edge(edge, nodes_by_id)
    ]


def topological_order(workflow: Dict[str, Any]) -> List[str]:
    """Kahn 拓扑排序；合法的 loop.retry 回边不参与排序，非法环返回部分序列。"""
    nodes = workflow.get("nodes") or []
    edges = _control_flow_edges(workflow)
    node_ids = [n["id"] for n in nodes]
    indegree = {nid: 0 for nid in node_ids}
    adj: Dict[str, List[str]] = defaultdict(list)
    for edge in edges:
        src = edge.get("source")
        tgt = edge.get("target")
        if src in indegree and tgt in indegree:
            adj[src].append(tgt)
            indegree[tgt] += 1
    q = deque([nid for nid in node_ids if indegree[nid] == 0])
    order: List[str] = []
    while q:
        cur = q.popleft()
        order.append(cur)
        for nxt in adj.get(cur, []):
            indegree[nxt] -= 1
            if indegree[nxt] == 0:
                q.append(nxt)
    return order


def _node_map(workflow: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    return {n["id"]: n for n in (workflow.get("nodes") or []) if isinstance(n, dict) and n.get("id")}


def _outgoing_edges(workflow: Dict[str, Any], node_id: str) -> List[Dict[str, Any]]:
    return [e for e in (workflow.get("edges") or []) if e.get("source") == node_id]


def _incoming_edges(workflow: Dict[str, Any], node_id: str) -> List[Dict[str, Any]]:
    return [e for e in (workflow.get("edges") or []) if e.get("target") == node_id]


def _reachable_from(workflow: Dict[str, Any], start_id: str) -> Set[str]:
    seen: Set[str] = set()
    stack = [start_id]
    while stack:
        cur = stack.pop()
        if cur in seen:
            continue
        seen.add(cur)
        for edge in _outgoing_edges(workflow, cur):
            target = edge.get("target")
            if target and target not in seen:
                stack.append(target)
    return seen


def _pick_edge(
    edges: List[Dict[str, Any]],
    source_handle: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    if not edges:
        return None
    if source_handle:
        for e in edges:
            if str(e.get("sourceHandle") or "") == source_handle:
                return e
        unlabeled = [e for e in edges if not str(e.get("sourceHandle") or "")]
        return unlabeled[0] if len(unlabeled) == 1 else None
    return edges[0]


PARALLEL_ELIGIBLE_NODE_TYPES = {"transform_agent", "judge_agent", "character_agent", "scene_context"}
DRY_RUN_SIDE_EFFECT_NODE_TYPES = {"snapshot"}
SNIPPET_PORT_IN_ID = "__snippet_port_in__"
SNIPPET_PORT_OUT_ID = "__snippet_port_out__"
INPUT_REFERENCE_RE = re.compile(r"\{\{\s*inputs\.([a-zA-Z_][a-zA-Z0-9_]{0,63})\s*\}\}")
ANY_INPUT_REFERENCE_RE = re.compile(r"\{\{\s*inputs\.([^{}]*?)\s*\}\}")
MAX_LOCAL_INPUT_CHARS = 80000
IDENTICAL_BODY_RATIO = 0.995


def _normalize_body_for_diff(text: str) -> str:
    """去掉空白后比较正文，用于检测改稿节点空跑。"""
    return re.sub(r"\s+", "", str(text or "").strip())


def _bodies_effectively_identical(left: str, right: str, *, min_chars: int = 200) -> bool:
    """判断两段正文是否实质相同（允许极少标点级差异）。"""
    from difflib import SequenceMatcher

    a = _normalize_body_for_diff(left)
    b = _normalize_body_for_diff(right)
    if not a or not b:
        return False
    if a == b:
        return True
    if max(len(a), len(b)) < min_chars:
        return False
    if abs(len(a) - len(b)) > max(24, int(0.01 * max(len(a), len(b)))):
        return False
    return SequenceMatcher(None, a, b).ratio() >= IDENTICAL_BODY_RATIO


def _edge_input_binding(edge: Dict[str, Any]) -> Dict[str, str]:
    data = edge.get("data") if isinstance(edge.get("data"), dict) else {}
    return {
        "source": str(edge.get("source") or ""),
        "key": str(data.get("inputKey") or "input"),
        "label": str(data.get("inputLabel") or data.get("inputKey") or "上游输入"),
    }


def _incoming_runtime_maps(edges: List[Dict[str, Any]]) -> Tuple[Dict[str, List[str]], Dict[str, List[Dict[str, str]]]]:
    sources: Dict[str, List[str]] = defaultdict(list)
    bindings: Dict[str, List[Dict[str, str]]] = defaultdict(list)
    for edge in edges or []:
        if not isinstance(edge, dict):
            continue
        source = str(edge.get("source") or "")
        target = str(edge.get("target") or "")
        if not source or not target:
            continue
        sources[target].append(source)
        bindings[target].append(_edge_input_binding(edge))
    return dict(sources), dict(bindings)


def validate_workflow(
    workflow: Dict[str, Any],
    *,
    require_executable: bool = True,
) -> Tuple[bool, List[str]]:
    raw_nodes = workflow.get("nodes") if isinstance(workflow, dict) else []
    unknown_nodes = []
    if isinstance(raw_nodes, list):
        for node in raw_nodes:
            if not isinstance(node, dict):
                continue
            node_type = str(node.get("type") or "").strip()
            if node_type and node_type not in NODE_TYPES:
                unknown_nodes.append(f"{node.get('id') or '?'}({node_type})")
    wf = normalize_workflow(workflow)
    errors: List[str] = []
    if unknown_nodes:
        errors.append("工作流包含未知节点类型：" + "、".join(unknown_nodes))
    nodes = wf.get("nodes") or []
    if not nodes:
        errors.append("工作流至少需要一个节点")
        return False, errors
    node_ids_list = [n["id"] for n in nodes]
    node_ids = set(node_ids_list)
    if len(node_ids) != len(node_ids_list):
        errors.append("工作流包含重复节点 id")
    seen_edges: Set[Tuple[str, str, str, str]] = set()
    for edge in wf.get("edges") or []:
        if edge.get("source") not in node_ids or edge.get("target") not in node_ids:
            errors.append(f"连线引用了不存在的节点：{edge.get('id')}")
            continue
        if edge.get("source") == edge.get("target"):
            errors.append(f"连线不能连接节点自身：{edge.get('id')}")
        edge_key = (
            str(edge.get("source") or ""),
            str(edge.get("target") or ""),
            str(edge.get("sourceHandle") or ""),
            str(edge.get("targetHandle") or ""),
        )
        if edge_key in seen_edges:
            errors.append(f"重复连线：{edge.get('id')}")
        seen_edges.add(edge_key)
        source_node = next((n for n in nodes if n.get("id") == edge.get("source")), None)
        target_node = next((n for n in nodes if n.get("id") == edge.get("target")), None)
        source_meta = NODE_TYPES.get(str((source_node or {}).get("type") or "")) or {}
        target_meta = NODE_TYPES.get(str((target_node or {}).get("type") or "")) or {}
        source_handle = str(edge.get("sourceHandle") or "")
        target_handle = str(edge.get("targetHandle") or "")
        if source_handle and source_handle not in (source_meta.get("outputs") or []):
            errors.append(f"连线 {edge.get('id')} 使用了无效输出端口：{source_handle}")
        if target_handle and target_handle not in (target_meta.get("inputs") or []):
            errors.append(f"连线 {edge.get('id')} 使用了无效输入端口：{target_handle}")
    order = topological_order(wf)
    if len(order) != len(nodes):
        errors.append("工作流存在环路，请检查连线")

    executable_types = {
        "block_outline",
        "write",
        "refine",
        "logic_check",
        "state_update",
        "snapshot",
        "gate",
        "scene_context",
        "transform_agent",
        "judge_agent",
        "character_agent",
        "editor_agent",
    }

    def _has_executable_node(items: List[Dict[str, Any]]) -> bool:
        for n in items:
            if not isinstance(n, dict):
                continue
            if n.get("type") in executable_types:
                return True
            if n.get("type") == "snippet":
                inner = (n.get("snippet") or {}).get("nodes") or []
                if _has_executable_node([x for x in inner if isinstance(x, dict)]):
                    return True
        return False

    def _has_empty_snippet(items: List[Dict[str, Any]]) -> Optional[str]:
        for n in items:
            if not isinstance(n, dict) or n.get("type") != "snippet":
                continue
            inner = (n.get("snippet") or {}).get("nodes") or []
            if not inner:
                return str((n.get("data") or {}).get("label") or n.get("id") or "流程片段")
        return None

    if require_executable and not _has_executable_node(nodes):
        errors.append("工作流需要至少一个可执行节点")
    empty_snippet = _has_empty_snippet(nodes)
    if empty_snippet:
        errors.append(f"片段「{empty_snippet}」内部为空")

    errors = list(dict.fromkeys(errors))
    return len(errors) == 0, errors


class ChapterWorkflowEngine:
    def __init__(self, novel_manager):
        self.nm = novel_manager

    async def run(
        self,
        novel_name: str,
        chapter_number: int,
        workflow: Dict[str, Any],
        *,
        manage_running: bool = True,
        running_preacquired: bool = False,
        user_hint: str = "",
        emit_fn=None,
        pipeline_mode: str = "full",
        dry_run: bool = False,
        run_scope: str = "full",
        target_node_id: str = "",
        initial_document_slots: Optional[List[dict]] = None,
        initial_node_states: Optional[Dict[str, Dict[str, Any]]] = None,
        initial_context_state: Optional[Dict[str, Any]] = None,
        parent_run_id: str = "",
        attempt: int = 1,
    ) -> AsyncIterator[dict]:
        wf = normalize_workflow(workflow)
        run_id = new_run_id()
        started_at = _ts()
        events: List[dict] = []
        persisted_events: List[dict] = []
        slot_manager = DocumentSlotManager()
        if initial_document_slots:
            slot_manager.load_dict_list(initial_document_slots)
        run_status = "running"
        checkpoint_revision = 0
        restored_node_states = {
            str(node_id): dict(state or {})
            for node_id, state in dict(initial_node_states or {}).items()
        }
        last_completed_node_id = next(
            (node_id for node_id, state in reversed(list(restored_node_states.items())) if state.get("status") in {"done", "skipped"}),
            "",
        )
        active_node_id = ""
        resume_node_id = ""
        node_states: Dict[str, Dict[str, Any]] = restored_node_states
        node_started_perf: Dict[str, float] = {}
        mode = str(pipeline_mode or "full").strip().lower()
        content_type = str(wf.get("content_type") or "novel_chapter")
        sm, fm, em, snap_m, mr, etp, fl = _make_instances(novel_name, self.nm)
        novel_dir = self.nm.get_novel_dir(novel_name)
        novel_config = self.nm.get_novel_config(novel_name)
        from backend.task_runner import _novel_locks

        lock = _novel_locks[novel_name]
        ctx = ChapterPipelineContext(chapter_number=chapter_number, user_hint=user_hint or "")
        ctx.dry_run = dry_run
        self._restore_context_state(ctx, initial_context_state)
        for restored_slot in slot_manager.read_all():
            ctx.generic_outputs[restored_slot.node_id] = restored_slot.content
            ctx.generic_output_meta[restored_slot.node_id] = {
                "node_type": restored_slot.node_type,
                "node_label": restored_slot.node_label,
                "restored": True,
            }
            # 续跑到审校/收束节点时，正文不能只存在于 DocumentSlot 中。
            if restored_slot.node_type in {"write", "refine", "editor_agent", "end"}:
                ctx.chapter_body = restored_slot.content
        writer_raw_parts: list[str] = []
        writer_status_state = {"raw": "", "last_flush": 0.0}
        dry_run = bool(dry_run)
        run_cancel_key = cancel_key_for(novel_name, run_kind="test" if dry_run else "live")
        # 试运行使用独立状态位与取消键，但同一本书仍与正式生成互斥。
        own_live_running = bool(manage_running) and not dry_run
        own_test_running = bool(dry_run)
        run_inputs = {
            "user_requirement": str(user_hint or ""),
            **({
                "context_mode": "latest_state",
                "baseline_chapter": max(0, int(chapter_number) - 1),
                "target_chapter": int(chapter_number),
                "run_scope": "full",
            } if dry_run else {}),
        }

        def checkpoint_context_state() -> Dict[str, Any]:
            state = self._context_state(ctx)
            final_path = os.path.join(fm.finals_dir, f"第{chapter_number}章.txt")
            # 试运行不读取目标章的现有正文；即使该章存在未完成草稿，也只以
            # 最新已更新状态为基线生成虚拟输出。
            exists = False if dry_run else os.path.isfile(final_path)
            disk_body = ""
            if exists:
                try:
                    disk_body = str(fm.load_final_chapter(chapter_number) or "")
                except Exception:
                    disk_body = ""
            state["chapter_artifact"] = {
                "exists": exists,
                "sha256": _sha256_text(disk_body) if exists else "",
            }
            return state

        def save_checkpoint(node_id: str = "", status: str = "running") -> None:
            nonlocal checkpoint_revision, last_completed_node_id, active_node_id
            if node_id:
                last_completed_node_id = node_id
                previous_state = dict(node_states.get(node_id) or {})
                started_perf = node_started_perf.pop(node_id, None)
                node_states[node_id] = {
                    **previous_state,
                    "status": "done",
                    "finished_at": _ts(),
                    "attempt": max(1, int(attempt or 1)),
                    **({"duration_ms": max(0, round((time.perf_counter() - started_perf) * 1000))} if started_perf is not None else {}),
                }
                if active_node_id == node_id:
                    active_node_id = ""
            checkpoint_revision += 1
            self._save_run_record(
                run_id=run_id,
                workflow=wf,
                novel_name=novel_name,
                chapter_number=chapter_number,
                started_at=started_at,
                finished_at="" if status == "running" else _ts(),
                status=status,
                events=list(persisted_events),
                final_output=ctx.chapter_body,
                document_slots=slot_manager.to_dict_list(),
                workflow_snapshot=wf,
                run_kind="test" if dry_run else "normal",
                parent_run_id=parent_run_id,
                attempt=attempt,
                checkpoint_revision=checkpoint_revision,
                last_completed_node_id=last_completed_node_id,
                active_node_id=active_node_id,
                resume_node_id=resume_node_id or active_node_id,
                run_inputs=run_inputs,
                context_state=checkpoint_context_state(),
                node_states=node_states,
                record_summary=False,
            )

        def emit(entry: dict, *, persist: bool = True):
            nonlocal run_status
            if entry.get("type") == "error" and _is_cancel_requested(run_cancel_key):
                # 用户停止是可恢复的控制动作，不应在宠物面板伪装成节点故障。
                entry = {
                    **entry,
                    "type": "progress",
                    "step": "interrupt_stop",
                    "message": "正文工作流已停止，正在保存当前节点断点",
                    "code": "USER_STOPPED",
                }
            etype = entry.get("type")
            step = entry.get("step")
            if not dry_run:
                if etype == "progress":
                    patch = {"current_chapter": chapter_number, "current_step": step}
                    if not _is_cancel_requested(run_cancel_key):
                        patch["stage_message"] = entry.get("message")
                    _patch_gen_status(novel_name, **patch)
                    if step == "chapter_rewrite":
                        writer_raw_parts.clear()
                        writer_status_state["raw"] = ""
                        _patch_gen_status(novel_name, streaming_body="")
                    elif step != "write":
                        _patch_gen_status(novel_name, streaming_body="")
                        writer_raw_parts.clear()
                        writer_status_state["raw"] = ""
                elif etype == "delta":
                    from backend.task_runner import _extract_body_from_writer_raw

                    if _is_cancel_requested(run_cancel_key):
                        return entry
                    piece = str(entry.get("delta") or "")
                    node_id = str(entry.get("workflow_node") or "").split(",")[0].strip()
                    # 所有节点的流式 delta 写入 node_streams，供运行面板轮询实时展示
                    if piece and node_id:
                        _append_node_stream(novel_name, node_id, piece)
                    if step == "write" and piece:
                        writer_raw_parts.append(piece)
                        now = time.monotonic()
                        should_flush = (
                            now - writer_status_state["last_flush"] >= 0.08
                            or len(writer_raw_parts) >= 24
                        )
                        if should_flush:
                            writer_status_state["raw"] += "".join(writer_raw_parts)
                            writer_raw_parts.clear()
                            writer_status_state["last_flush"] = now
                            body = _extract_body_from_writer_raw(writer_status_state["raw"])
                            entry["body"] = body or ""
                        else:
                            body = ""
                        if body:
                            _patch_gen_status(
                                novel_name,
                                streaming_body=body,
                                current_step="write",
                                current_chapter=chapter_number,
                                write_pass=ctx.write_pass,
                            )
                elif etype == "step_done" and step == "write":
                    writer_raw_parts.clear()
                    writer_status_state["raw"] = ""
                    _patch_gen_status(novel_name, streaming_body="")
                elif etype == "done":
                    done_ch = entry.get("chapter_number") or chapter_number
                    writer_raw_parts.clear()
                    writer_status_state["raw"] = ""
                    _patch_gen_status(
                        novel_name,
                        last_completed_chapter=done_ch,
                        streaming_body="",
                        current_step="done",
                        stage_message=entry.get("message"),
                    )
                elif etype == "error":
                    writer_raw_parts.clear()
                    writer_status_state["raw"] = ""
                    _patch_gen_status(
                        novel_name,
                        last_error=str(entry.get("message") or "生成失败"),
                        aborted=True,
                        streaming_body="",
                    )
            elif etype == "delta":
                # 试运行：仅标记取消，不污染正式生成状态
                if _is_cancel_requested(run_cancel_key):
                    return entry
            entry.setdefault("workflow_id", wf.get("id"))
            entry.setdefault("run_id", run_id)
            entry.setdefault("attempt", max(1, int(attempt or 1)))
            entry.setdefault("workflow_revision", int(wf.get("revision") or 0))
            if dry_run:
                entry.setdefault("run_kind", "test")
            events.append(dict(entry))
            persisted = _persistable_events([entry])
            if persisted:
                persisted_events.extend(persisted)
                if len(persisted_events) > 1000:
                    del persisted_events[:-1000]
            if etype == "done":
                run_status = "done"
            elif etype == "error" and step == "cancel":
                run_status = "cancelled"
            elif etype == "error":
                run_status = "error"
            elif etype == "cancelled":
                run_status = "cancelled"
            if persist and not dry_run:
                _persist_log(novel_name, entry, self.nm)
            if emit_fn:
                emit_fn(entry)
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
            user_hint=user_hint or "",
            emit=emit,
            cancel_key=run_cancel_key,
        )

        if own_live_running:
            if not running_preacquired and not try_acquire_running(novel_name, chapter_number):
                yield emit({
                    "type": "error",
                    "step": "busy",
                    "message": "已有生成任务在执行，请稍后再试",
                    "ts": _ts(),
                })
                return
            _clear_cancel_flag(run_cancel_key)
            _clear_rollback_applied(novel_name)
            _patch_gen_status(
                novel_name,
                cancel_requested=False,
                last_error=None,
                aborted=False,
                streaming_body="",
                write_pass=0,
                current_chapter=chapter_number,
            )
        elif own_test_running:
            if is_running(novel_name):
                yield emit({
                    "type": "error",
                    "step": "busy",
                    "message": "该小说正在正式生成，当前状态尚未稳定，无法开始试运行",
                    "code": "LIVE_RUN_BUSY",
                    "ts": _ts(),
                })
                return
            if not try_acquire_test_running(novel_name, chapter_number):
                yield emit({
                    "type": "error",
                    "step": "busy",
                    "message": "已有试运行在执行，请稍后再试",
                    "code": "TEST_RUN_BUSY",
                    "ts": _ts(),
                })
                return
            _clear_cancel_flag(run_cancel_key)

        if not dry_run:
            # 每次实际运行（批量时为每章）拥有独立节点输出，避免同名节点串入上一章。
            _patch_gen_status(
                novel_name,
                node_streams={},
                active_run_id=run_id,
                node_stream_chapter=chapter_number,
            )

        try:
            if not dry_run:
                try:
                    self.nm.assert_continue_ready_for_generation(novel_name)
                except ValueError as error:
                    yield emit({
                        "type": "error",
                        "step": "readiness",
                        "message": str(error),
                        "code": "CONTINUE_WORKSPACE_NOT_READY",
                        "ts": _ts(),
                    })
                    return
                if str(run_scope or "full").strip().lower() != "resume":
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
                            "ts": _ts(),
                        })
                        return
            elif own_test_running:
                latest_context = self.nm.get_workflow_test_context(novel_name) or {}
                latest_target = int(latest_context.get("target_chapter") or 0)
                if latest_target != int(chapter_number):
                    yield emit({
                        "type": "error",
                        "step": "test_context",
                        "message": "小说最新状态在试运行启动前已变化，请重新打开试运行面板后再试",
                        "code": "TEST_CONTEXT_CHANGED",
                        "ts": _ts(),
                    })
                    return
            save_checkpoint(status="running")
            if _is_cancel_requested(run_cancel_key):
                if dry_run:
                    yield emit({
                        "type": "progress",
                        "step": "interrupt_stop",
                        "message": "试运行已停止",
                        "ts": _ts(),
                    })
                else:
                    yield emit(_emit_chapter_cancel(novel_name, chapter_number, self.nm, lock))
                return

            yield emit({
                "type": "progress",
                "step": "start",
                "message": f"── {'试运行' if dry_run else '开始生成'}第{chapter_number}章（{wf.get('name') or wf.get('id')}）──",
                "workflow_id": wf.get("id"),
                "ts": _ts(),
            })

            await prepare_volume_context(deps, ctx)
            nodes_by_id = _node_map(wf)
            start_node = next((n for n in (wf.get("nodes") or []) if n.get("type") == "start"), None)
            start_config = normalize_node_config(
                (start_node or {}).get("config") or {},
                node_type="start",
            )
            ctx.workflow_context = build_workflow_context(deps, ctx, start_config)
            ctx.workflow_global_fields = set(normalize_context_field_names(
                start_config.get("context_fields") or []
            ))
            ctx.workflow_global_limits = {
                "recent_chapters_window": _recent_chapters_window(
                    start_config.get("recent_chapters_window"),
                ),
                "past_plot_summaries_window": _past_plot_summaries_window(
                    start_config.get("past_plot_summaries_window"),
                ),
            }
            ctx.workflow_node_labels = {
                str(n.get("id") or ""): str((n.get("data") or {}).get("label") or (NODE_TYPES.get(str(n.get("type") or "")) or {}).get("label") or n.get("id") or "")
                for n in (wf.get("nodes") or [])
                if isinstance(n, dict)
            }
            ctx.workflow_node_types = {
                str(n.get("id") or ""): str(n.get("type") or "")
                for n in (wf.get("nodes") or [])
                if isinstance(n, dict)
            }
            order = topological_order(wf)
            if len(order) != len(nodes_by_id):
                yield emit({
                    "type": "error",
                    "step": "workflow",
                    "message": "工作流包含非法环路，已停止执行",
                    "code": "WORKFLOW_CYCLE",
                    "ts": _ts(),
                })
                return
            scoped_edges = list(wf.get("edges") or [])
            scope = str(run_scope or "full").strip().lower()
            target_node_id = str(target_node_id or "").strip()
            if scope in {"from_node", "single_node"} and target_node_id and target_node_id in nodes_by_id:
                if scope == "single_node":
                    scoped_ids = {target_node_id}
                else:
                    scoped_ids = _reachable_from(wf, target_node_id)
                order = [nid for nid in order if nid in scoped_ids]
                scoped_edges = [
                    edge for edge in (wf.get("edges") or [])
                    if edge.get("source") in scoped_ids and edge.get("target") in scoped_ids
                ]
                yield emit({
                    "type": "progress",
                    "step": "workflow_scope",
                    "workflow_node": target_node_id,
                    "message": "试运行范围：" + ("仅当前节点" if scope == "single_node" else "从当前节点开始"),
                    "run_scope": scope,
                    "target_node_id": target_node_id,
                    "ts": _ts(),
                })
            elif scope == "resume" and target_node_id and target_node_id in nodes_by_id:
                # 续跑以保存的失败节点为唯一入口，避免重新进入从未选中的并行/条件支路。
                resume_ids = _reachable_from(wf, target_node_id)
                order = [target_node_id] + [
                    node_id
                    for node_id in order
                    if node_id in resume_ids and node_id != target_node_id
                ]
            # 断点续跑需要让失败节点继续读取已恢复的上游 slot；执行遍历仍只使用 scoped_edges。
            incoming_edges = (wf.get("edges") or []) if initial_document_slots else scoped_edges
            incoming_sources, incoming_bindings = _incoming_runtime_maps(incoming_edges)
            ctx.workflow_incoming_sources = incoming_sources
            ctx.workflow_input_bindings = incoming_bindings
            runtime_wf = {**wf, "edges": scoped_edges}
            visited: Set[str] = (
                {
                    node_id
                    for node_id, state in node_states.items()
                    if state.get("status") in {"done", "skipped"} and node_id in nodes_by_id
                }
                if scope == "resume"
                else set()
            )
            idx = 0
            while idx < len(order):
                node_id = order[idx]
                if node_id in visited:
                    idx += 1
                    continue
                node = nodes_by_id.get(node_id)
                if not node:
                    idx += 1
                    continue

                resume_node_id = node_id

                if _is_cancel_requested(run_cancel_key):
                    if dry_run:
                        yield emit({
                            "type": "progress",
                            "step": "interrupt_stop",
                            "message": "试运行已停止",
                            "ts": _ts(),
                        })
                    else:
                        yield emit(_emit_chapter_cancel(novel_name, chapter_number, self.nm, lock))
                    return

                node_type = node.get("type")
                config = normalize_node_config(node.get("config") or {}, node_type=str(node.get("type") or ""))

                parallel_batch = self._parallel_ready_batch(runtime_wf, order, idx, visited, nodes_by_id)
                if len(parallel_batch) > 1:
                    batch_labels = [
                        str((n.get("data") or {}).get("label") or (NODE_TYPES.get(str(n.get("type") or "")) or {}).get("label") or n.get("id"))
                        for n in parallel_batch
                    ]
                    yield emit({
                        "type": "progress",
                        "step": "workflow_parallel",
                        "workflow_node": ",".join(str(n.get("id") or "") for n in parallel_batch),
                        "message": "并行执行：" + " / ".join(batch_labels),
                        "parallel_nodes": [str(n.get("id") or "") for n in parallel_batch],
                        "ts": _ts(),
                    })
                    for batch_node in parallel_batch:
                        batch_node_type = str(batch_node.get("type") or "")
                        batch_meta = NODE_TYPES.get(batch_node_type) or {}
                        yield emit({
                            "type": "progress",
                            "step": str(batch_meta.get("step") or batch_node_type or "workflow_parallel"),
                            "workflow_node": str(batch_node.get("id") or ""),
                            "message": f"{str((batch_node.get('data') or {}).get('label') or batch_meta.get('label') or batch_node.get('id'))} 已进入并行队列",
                            "parallel": True,
                            "ts": _ts(),
                        })
                    for batch_node in parallel_batch:
                        batch_id = str(batch_node.get("id") or "")
                        batch_config = normalize_node_config(batch_node.get("config") or {}, node_type=str(batch_node.get("type") or ""))
                        node_started_perf[batch_id] = time.perf_counter()
                        if not active_node_id:
                            active_node_id = batch_id
                        node_states[batch_id] = {
                            "status": "running",
                            "started_at": _ts(),
                            "attempt": max(1, int(attempt or 1)),
                            "prompt_config_sha256": _sha256_text(resolve_node_prompt(batch_config, node_type=str(batch_node.get("type") or ""))),
                        }
                        visited.add(str(batch_node.get("id") or ""))
                    save_checkpoint(status="running")
                    async for ev in self._execute_parallel_nodes(deps, ctx, parallel_batch):
                        yield ev
                        if ctx.done_early:
                            return
                    for batch_node in parallel_batch:
                        self._write_document_slot(slot_manager, ctx, batch_node)
                        save_checkpoint(str(batch_node.get("id") or ""))
                    while idx < len(order) and order[idx] in visited:
                        idx += 1
                    continue

                visited.add(node_id)

                if dry_run and node_type in DRY_RUN_SIDE_EFFECT_NODE_TYPES:
                    yield emit({
                        "type": "step_done",
                        "step": str(node_type),
                        "workflow_node": node_id,
                        "message": f"试运行已跳过写入型节点：{NODE_TYPES.get(str(node_type), {}).get('label') or node_type}",
                        "dry_run_skipped": True,
                        "ts": _ts(),
                    })
                    node_states[node_id] = {
                        "status": "skipped",
                        "finished_at": _ts(),
                        "attempt": max(1, int(attempt or 1)),
                        "reason": "dry_run_write_side_effect",
                    }
                    save_checkpoint(node_id)
                    idx += 1
                    continue

                node_started_perf[node_id] = time.perf_counter()
                active_node_id = node_id
                node_states[node_id] = {
                    "status": "running",
                    "started_at": _ts(),
                    "attempt": max(1, int(attempt or 1)),
                    "prompt_config_sha256": _sha256_text(resolve_node_prompt(config, node_type=str(node_type or ""))),
                }
                save_checkpoint(status="running")
                async for ev in self._execute_node(deps, ctx, node_type, node_id, config, node=node):
                    yield ev
                    if ctx.done_early:
                        return
                if node_type == "state_update":
                    ctx.state_updated = True
                self._write_document_slot(slot_manager, ctx, node)
                save_checkpoint(node_id)

                if node_type == "write" and mode == "write_only":
                    gate_node = next(
                        (n for n in (wf.get("nodes") or []) if n.get("type") == "gate"),
                        None,
                    )
                    if gate_node and gate_node.get("id") not in visited:
                        gate_id = gate_node["id"]
                        visited.add(gate_id)
                        gate_cfg = gate_node.get("config") or {}
                        async for ev in self._execute_node(deps, ctx, "gate", gate_id, gate_cfg, node=gate_node):
                            yield ev
                    elif not ctx.gate_triggered:
                        yield emit({
                            "type": "done",
                            "step": "write_only",
                            "workflow_node": node_id,
                            "message": "正文已写入，请编辑后执行检验与状态更新",
                            "chapter_number": chapter_number,
                            "ts": _ts(),
                        })
                        ctx.gate_triggered = True
                    return

                if node_type == "condition":
                    verdict = str(ctx.last_verdict or (ctx.check_result or {}).get("verdict") or "pass")
                    handle = "pass" if verdict == "pass" else "fail"
                    outgoing = _outgoing_edges(runtime_wf, node_id)
                    edge = _pick_edge(outgoing, handle)
                    next_index: Optional[int] = None
                    if edge and edge.get("target"):
                        tgt = edge["target"]
                        chosen_reachable = _reachable_from(runtime_wf, tgt)
                        unchosen_reachable: Set[str] = set()
                        for other in outgoing:
                            if other is edge or not other.get("target"):
                                continue
                            unchosen_reachable.update(_reachable_from(runtime_wf, other["target"]))
                        for skipped_id in unchosen_reachable - chosen_reachable:
                            if skipped_id == node_id:
                                continue
                            visited.add(skipped_id)
                            node_states[skipped_id] = {
                                "status": "skipped",
                                "finished_at": _ts(),
                                "attempt": max(1, int(attempt or 1)),
                                "reason": f"condition_{handle}_branch",
                            }
                        if tgt not in visited:
                            if tgt in order:
                                next_index = order.index(tgt)
                            else:
                                order.insert(idx + 1, tgt)
                                next_index = idx + 1
                    if verdict != "pass" and ctx.check_result:
                        ctx.review_comments = ctx.check_result.get("问题列表", [])
                        if ctx.anchor_verify_issues is None:
                            issues = ctx.check_result.get("问题列表") or []
                            if isinstance(issues, list) and issues:
                                ctx.anchor_verify_issues = [i for i in issues if isinstance(i, dict)]
                        ctx.original_content = ctx.chapter_body
                    save_checkpoint(status="running")
                    if next_index is not None:
                        idx = next_index
                        continue
                    idx += 1
                    continue

                if node_type == "loop":
                    max_attempts = int(config.get("max_attempts") or 2)
                    count = ctx.loop_counts.get(node_id, 0)
                    verdict = str(ctx.last_verdict or (ctx.check_result or {}).get("verdict") or "pass")
                    if verdict != "pass" and count < max_attempts:
                        ctx.loop_counts[node_id] = count + 1
                        edge = _pick_edge(_outgoing_edges(runtime_wf, node_id), "retry")
                        if edge and edge.get("target"):
                            tgt = edge["target"]
                            if tgt in order:
                                idx = order.index(tgt)
                            else:
                                order.insert(idx + 1, tgt)
                            retry_ids = _reachable_from(wf, tgt)
                            visited.difference_update(retry_ids)
                            for retry_id in retry_ids:
                                node_states.pop(retry_id, None)
                            save_checkpoint(status="running")
                            yield emit({
                                "type": "progress",
                                "step": "chapter_rewrite",
                                "workflow_node": node_id,
                                "message": f"质量问题，带审稿意见重写正文（第{count + 2}次）",
                                "ts": _ts(),
                            })
                            continue
                    edge = _pick_edge(_outgoing_edges(runtime_wf, node_id), "continue")
                    if edge and edge.get("target"):
                        tgt = edge["target"]
                        if tgt in order:
                            idx = order.index(tgt)
                            continue
                    idx += 1
                    continue

                idx += 1

            if ctx.gate_triggered:
                return

            final_generic_output = self._generic_final_output(ctx)
            if final_generic_output and not str(ctx.chapter_body or "").strip():
                ctx.chapter_body = final_generic_output

            if dry_run:
                yield emit({
                    "type": "done",
                    "step": "workflow_test",
                    "message": "试运行完成，未写回章节正文或世界状态",
                    "chapter_number": chapter_number,
                    "content_type": content_type,
                    "ts": _ts(),
                })
            elif ctx.state_updated and content_type == "novel_chapter":
                async for ev in finalize_chapter(deps, ctx):
                    yield emit(ev)
            elif ctx.chapter_body and str(ctx.chapter_body).strip():
                if content_type == "novel_chapter" and final_generic_output and self._should_write_back(wf):
                    deps.fm.save_chapter_file(chapter_number, ctx.chapter_body, "final")
                    if not ctx.state_updated:
                        deps.novel_manager.mark_chapter_state_pending(
                            novel_name, chapter_number,
                        )
                yield emit({
                    "type": "done",
                    "step": "chapter" if content_type == "novel_chapter" else "workflow",
                    "message": (
                        f"第{chapter_number}章写作完成（未执行状态更新）"
                        if content_type == "novel_chapter"
                        else "工作流运行完成，输出已保存到运行记录"
                    ),
                    "chapter_number": chapter_number,
                    "content_type": content_type,
                    "ts": _ts(),
                })
            else:
                yield emit({
                    "type": "error",
                    "step": "chapter",
                    "message": "工作流结束但未产生正文",
                    "ts": _ts(),
                })
        except Exception as ex:
            yield emit({
                "type": "error",
                "step": "workflow",
                "message": f"工作流执行异常：{ex}",
                "code": "WORKFLOW_RUNTIME_ERROR",
                "ts": _ts(),
            })
        finally:
            user_stopped = bool(not dry_run and _is_cancel_requested(run_cancel_key))
            if user_stopped:
                run_status = "cancelled"
            elif run_status == "running":
                run_status = "done" if ctx.gate_triggered or ctx.chapter_body else "error"
            failed_event = next((event for event in reversed(events) if event.get("type") == "error"), {})
            failed_node_id = str(
                (active_node_id or resume_node_id) if user_stopped
                else (failed_event.get("workflow_node") or active_node_id or "")
            ).split(",")[0].strip()
            failed_node_type = str((nodes_by_id.get(failed_node_id) or {}).get("type") or "") if 'nodes_by_id' in locals() else ""
            safe_resume_types = {
                "start", "chapter_plan", "recent_chapters", "world_state", "user_hint",
                "scene_context", "transform_agent", "judge_agent", "character_agent", "editor_agent",
                "write", "refine", "logic_check", "condition", "loop", "gate", "end", "snippet",
            }
            resumable = bool(
                run_status in {"error", "cancelled"}
                and content_type == "novel_chapter"
                and not dry_run
                and failed_node_id
                and failed_node_type in safe_resume_types
            )
            resume_reason = (
                ("已按用户要求停止；可从当前节点继续，已完成的上游输出将复用" if user_stopped
                 else "可从失败节点继续，已完成的上游输出将复用")
                if resumable
                else ("当前节点存在无法确认的写入副作用或缺少稳定节点标识，不能安全自动续跑"
                      if run_status in {"error", "cancelled"} else "")
            )
            if failed_node_id:
                node_states[failed_node_id] = {
                    "status": "cancelled" if user_stopped else "error",
                    "finished_at": _ts(),
                    "attempt": max(1, int(attempt or 1)),
                    "error_code": "USER_STOPPED" if user_stopped else str(failed_event.get("code") or "WORKFLOW_NODE_FAILED"),
                }
            checkpoint_error = None
            try:
                self._save_run_record(
                    run_id=run_id,
                    workflow=wf,
                    novel_name=novel_name,
                    chapter_number=chapter_number,
                    started_at=started_at,
                    finished_at=_ts(),
                    status=run_status,
                    events=list(persisted_events),
                    final_output=ctx.chapter_body,
                    document_slots=slot_manager.to_dict_list(),
                    workflow_snapshot=wf,
                    run_kind="test" if dry_run else "normal",
                    parent_run_id=parent_run_id,
                    attempt=attempt,
                    checkpoint_revision=checkpoint_revision + 1,
                    last_completed_node_id=last_completed_node_id,
                    failed_node_id=failed_node_id,
                    active_node_id="",
                    resume_node_id=failed_node_id,
                    run_inputs=run_inputs,
                    context_state=checkpoint_context_state(),
                    resumable=resumable,
                    resume_reason=resume_reason,
                    error_code=("USER_STOPPED" if user_stopped else str(failed_event.get("code") or ("WORKFLOW_RUN_FAILED" if run_status == "error" else ""))),
                    node_states=node_states,
                )
            except Exception as exc:
                checkpoint_error = exc
            if own_live_running:
                _set_running(novel_name, False)
                _clear_cancel_flag(run_cancel_key)
                _clear_rollback_applied(novel_name)
                _patch_gen_status(
                    novel_name,
                    cancel_requested=False,
                    last_error=None,
                    aborted=False,
                    streaming_body="",
                )
            elif own_test_running:
                _set_test_running(novel_name, False)
                _clear_cancel_flag(run_cancel_key)
            if checkpoint_error is not None:
                raise checkpoint_error

    @staticmethod
    def _context_state(ctx: ChapterPipelineContext) -> Dict[str, Any]:
        """保存会影响后续分支、重写与最终写回的运行态。"""
        return {
            "chapter_body": str(ctx.chapter_body or ""),
            "check_result": ctx.check_result,
            "review_comments": ctx.review_comments,
            "original_content": str(ctx.original_content or ""),
            "anchor_verify_issues": ctx.anchor_verify_issues,
            "write_pass": max(0, int(ctx.write_pass or 0)),
            "entity_timeline_updates": dict(ctx.entity_timeline_updates or {}),
            "loop_counts": dict(ctx.loop_counts or {}),
            "gate_triggered": bool(ctx.gate_triggered),
            "state_updated": bool(ctx.state_updated),
            "last_verdict": str(ctx.last_verdict or ""),
            "recent_chapters_window": max(1, int(ctx.recent_chapters_window or 3)),
            "generic_outputs": dict(ctx.generic_outputs or {}),
            "generic_output_meta": dict(ctx.generic_output_meta or {}),
        }

    @staticmethod
    def _restore_context_state(
        ctx: ChapterPipelineContext,
        raw: Optional[Dict[str, Any]],
    ) -> None:
        state = raw if isinstance(raw, dict) else {}

        def safe_int(value: Any, fallback: int = 0) -> int:
            try:
                return int(value)
            except (TypeError, ValueError):
                return fallback

        ctx.chapter_body = str(state.get("chapter_body") or "")
        ctx.check_result = (
            dict(state["check_result"])
            if isinstance(state.get("check_result"), dict)
            else None
        )
        ctx.review_comments = (
            list(state["review_comments"])
            if isinstance(state.get("review_comments"), list)
            else None
        )
        ctx.original_content = str(state.get("original_content") or "")
        ctx.anchor_verify_issues = (
            [dict(item) for item in state["anchor_verify_issues"] if isinstance(item, dict)]
            if isinstance(state.get("anchor_verify_issues"), list)
            else None
        )
        ctx.write_pass = max(0, safe_int(state.get("write_pass"), 0))
        ctx.entity_timeline_updates = (
            dict(state.get("entity_timeline_updates") or {})
            if isinstance(state.get("entity_timeline_updates"), dict)
            else {}
        )
        loop_counts = state.get("loop_counts")
        ctx.loop_counts = {
            str(key): max(0, safe_int(value, 0))
            for key, value in (loop_counts.items() if isinstance(loop_counts, dict) else [])
        }
        ctx.gate_triggered = bool(state.get("gate_triggered"))
        ctx.state_updated = bool(state.get("state_updated"))
        ctx.last_verdict = str(state.get("last_verdict") or "")
        ctx.recent_chapters_window = max(
            1,
            min(10, safe_int(state.get("recent_chapters_window"), 3)),
        )
        generic_outputs = state.get("generic_outputs")
        ctx.generic_outputs = {
            str(key): str(value or "")
            for key, value in (generic_outputs.items() if isinstance(generic_outputs, dict) else [])
        }
        generic_output_meta = state.get("generic_output_meta")
        ctx.generic_output_meta = {
            str(key): dict(value)
            for key, value in (generic_output_meta.items() if isinstance(generic_output_meta, dict) else [])
            if isinstance(value, dict)
        }
        # error/cancel 路径可能把 done_early 置真；续跑必须允许目标节点重新执行。
        ctx.done_early = False

    def _write_document_slot(
        self,
        slot_manager: DocumentSlotManager,
        ctx: ChapterPipelineContext,
        node: Dict[str, Any],
    ) -> None:
        node_type = str(node.get("type") or "")
        node_id = str(node.get("id") or "")
        meta = NODE_TYPES.get(node_type) or {}
        label = str((node.get("data") or {}).get("label") or meta.get("label") or node_type)
        if node_type in ("write", "refine"):
            content = str(ctx.chapter_body or "")
        elif node_type == "logic_check":
            content = _json_text(ctx.check_result or {})
        elif node_type == "state_update":
            content = _json_text(ctx.entity_timeline_updates or {"message": "状态更新完成"})
        elif node_id in ctx.generic_outputs:
            content = str(ctx.generic_outputs.get(node_id) or "")
        else:
            return
        if not content.strip():
            return
        slot_manager.write(node_id, node_type, label, content)

    @staticmethod
    def _node_dependencies_done(workflow: Dict[str, Any], node_id: str, visited: Set[str]) -> bool:
        for edge in _incoming_edges(workflow, node_id):
            source = str(edge.get("source") or "").strip()
            if source and source not in visited:
                return False
        return True

    @staticmethod
    def _is_parallel_eligible(node: Dict[str, Any]) -> bool:
        node_type = str(node.get("type") or "")
        if node_type not in PARALLEL_ELIGIBLE_NODE_TYPES:
            return False
        cfg = node.get("config") if isinstance(node.get("config"), dict) else {}
        if cfg.get("parallel") is False or cfg.get("allow_parallel") is False:
            return False
        return True

    def _parallel_ready_batch(
        self,
        workflow: Dict[str, Any],
        order: List[str],
        idx: int,
        visited: Set[str],
        nodes_by_id: Dict[str, Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        mode = str(workflow.get("multi_agent_mode") or "parallel").strip().lower()
        if mode not in ("parallel", "auto", "concurrent"):
            return []
        current_id = order[idx] if 0 <= idx < len(order) else ""
        current = nodes_by_id.get(current_id)
        if not current or current_id in visited or not self._is_parallel_eligible(current):
            return []
        if not self._node_dependencies_done(workflow, current_id, visited):
            return []
        max_parallel = 4
        try:
            max_parallel = max(2, min(8, int(workflow.get("max_parallel") or workflow.get("parallel_limit") or 4)))
        except Exception:
            max_parallel = 4
        batch: List[Dict[str, Any]] = []
        for node_id in order[idx:]:
            if node_id in visited:
                continue
            node = nodes_by_id.get(node_id)
            if not node or not self._is_parallel_eligible(node):
                continue
            if not self._node_dependencies_done(workflow, node_id, visited):
                continue
            batch.append(node)
            if len(batch) >= max_parallel:
                break
        return batch if len(batch) > 1 else []

    async def _execute_parallel_nodes(
        self,
        deps: ChapterPipelineDeps,
        ctx: ChapterPipelineContext,
        nodes: List[Dict[str, Any]],
    ) -> AsyncIterator[dict]:
        event_queue: asyncio.Queue = asyncio.Queue()

        async def run_one(node: Dict[str, Any]) -> None:
            node_id = str(node.get("id") or "")
            node_type = str(node.get("type") or "")
            config = normalize_node_config(node.get("config") or {}, node_type=node_type)
            try:
                async for ev in self._execute_node(deps, ctx, node_type, node_id, config, node=node):
                    await event_queue.put(ev)
                    if ctx.done_early:
                        break
            except Exception as ex:
                await event_queue.put(deps.emit({
                    "type": "error",
                    "step": str(node_type or "parallel"),
                    "workflow_node": node_id,
                    "message": f"并行节点调用失败：{ex}",
                    "ts": _ts(),
                }))
                ctx.done_early = True
            finally:
                await event_queue.put(None)

        tasks = [asyncio.create_task(run_one(node)) for node in nodes]
        finished = 0
        try:
            while finished < len(tasks):
                ev = await event_queue.get()
                if ev is None:
                    finished += 1
                    continue
                yield ev
                if ctx.done_early:
                    break
        finally:
            if ctx.done_early:
                for task in tasks:
                    if not task.done():
                        task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    @staticmethod
    def _generic_final_output(ctx: ChapterPipelineContext) -> str:
        for key in ("final_output", "end", "editor_agent"):
            if key in ctx.generic_outputs and str(ctx.generic_outputs.get(key) or "").strip():
                return str(ctx.generic_outputs.get(key) or "").strip()
        for node_id, meta in reversed(list((ctx.generic_output_meta or {}).items())):
            if meta.get("final"):
                content = str(ctx.generic_outputs.get(node_id) or "").strip()
                if content:
                    return content
        return ""

    @staticmethod
    def _should_write_back(workflow: Dict[str, Any]) -> bool:
        for node in workflow.get("nodes") or []:
            if node.get("type") != "end":
                continue
            cfg = node.get("config") if isinstance(node.get("config"), dict) else {}
            return ChapterWorkflowEngine._write_back_enabled(cfg)
        return False

    @staticmethod
    def _write_back_enabled(config: Dict[str, Any]) -> bool:
        value = str((config or {}).get("write_back") or "auto").strip().lower()
        return value in ("auto", "true", "1", "yes", "on")

    def _save_run_record(
        self,
        *,
        run_id: str,
        workflow: Dict[str, Any],
        novel_name: str,
        chapter_number: int,
        started_at: str,
        finished_at: str,
        status: str,
        events: List[dict],
        final_output: str,
        document_slots: List[dict],
        workflow_snapshot: Optional[Dict[str, Any]] = None,
        run_kind: str = "normal",
        parent_run_id: str = "",
        attempt: int = 1,
        checkpoint_revision: int = 0,
        last_completed_node_id: str = "",
        failed_node_id: str = "",
        active_node_id: str = "",
        resume_node_id: str = "",
        run_inputs: Optional[Dict[str, Any]] = None,
        context_state: Optional[Dict[str, Any]] = None,
        resumable: bool = False,
        resume_reason: str = "",
        error_code: str = "",
        node_states: Optional[Dict[str, Dict[str, Any]]] = None,
        record_summary: bool = True,
    ) -> None:
        record = RunRecord(
            run_id=run_id,
            workflow_id=str(workflow.get("id") or ""),
            workflow_name=str(workflow.get("name") or workflow.get("id") or ""),
            novel_name=novel_name,
            chapter_number=chapter_number,
            content_type=str(workflow.get("content_type") or "novel_chapter"),
            started_at=started_at,
            finished_at=finished_at,
            status=status,
            events=events,
            final_output=str(final_output or ""),
            document_slots=document_slots,
            workflow_snapshot=dict(workflow_snapshot or {}),
            run_kind=str(run_kind or "normal"),
            workflow_revision=int(workflow.get("revision") or 0),
            parent_run_id=str(parent_run_id or ""),
            attempt=max(1, int(attempt or 1)),
            checkpoint_revision=max(0, int(checkpoint_revision or 0)),
            last_completed_node_id=str(last_completed_node_id or ""),
            failed_node_id=str(failed_node_id or ""),
            active_node_id=str(active_node_id or ""),
            resume_node_id=str(resume_node_id or ""),
            run_inputs=dict(run_inputs or {}),
            context_state=dict(context_state or {}),
            resumable=bool(resumable),
            resume_reason=str(resume_reason or ""),
            error_code=str(error_code or ""),
            node_states=dict(node_states or {}),
            process_id=_PROCESS_ID,
        )
        # 检查点是恢复能力的基础；磁盘失败必须向运行路径抛出，不能假装成功。
        RunHistoryStore().save(record)
        try:
            from backend.workflow_meta_store import record_workflow_run
            if record_summary:
                record_workflow_run(
                    workflow_id=str(workflow.get("id") or ""),
                    novel_id=novel_name,
                    status=status,
                    started_at=started_at,
                    ended_at=finished_at,
                    run_id=run_id,
                )
                from backend.workflow_user_data_store import record_operation_event
                record_operation_event({
                    "action": "run",
                    "object_type": "workflow",
                    "object_id": str(workflow.get("id") or ""),
                    "object_revision": int(workflow.get("revision") or 0),
                    "run_id": run_id,
                    "result": status,
                    "error_code": error_code,
                })
        except Exception:
            # 摘要/审计是辅助账本，完整 RunRecord 已成功落盘；健康检查可定位辅助账本问题。
            pass

    @staticmethod
    def _capture_chapter_artifacts(novel_dir: str, chapter_number: int) -> Dict[str, Optional[bytes]]:
        data_dir = os.path.join(novel_dir, "data")
        paths = [
            os.path.join(data_dir, "chapters", "finals", f"第{chapter_number}章.txt"),
            os.path.join(data_dir, "chapters", "finals", f"第{chapter_number}章_metadata.json"),
            os.path.join(data_dir, "chapters", "drafts", f"chapter_{chapter_number:03d}.txt"),
        ]
        snapshot: Dict[str, Optional[bytes]] = {}
        for path in paths:
            try:
                with open(path, "rb") as f:
                    snapshot[path] = f.read()
            except FileNotFoundError:
                snapshot[path] = None
            except Exception:
                pass
        return snapshot

    @staticmethod
    def _restore_chapter_artifacts(snapshot: Dict[str, Optional[bytes]]) -> None:
        for path, content in (snapshot or {}).items():
            try:
                if content is None:
                    if os.path.exists(path):
                        os.remove(path)
                    continue
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "wb") as f:
                    f.write(content)
            except Exception:
                pass

    async def _execute_node(
        self,
        deps: ChapterPipelineDeps,
        ctx: ChapterPipelineContext,
        node_type: str,
        node_id: str,
        config: Dict[str, Any],
        *,
        node: Optional[Dict[str, Any]] = None,
    ) -> AsyncIterator[dict]:
        if node_type in ("chapter_plan", "recent_chapters", "world_state", "user_hint"):
            async for ev in step_input_context(deps, ctx, node_type, node_id=node_id, config=config):
                yield ev
        elif node_type == "style_samples":
            async for ev in self._step_style_samples(deps, ctx, node_id, config):
                yield ev
        elif node_type == "text_input":
            async for ev in self._step_text_input(deps, ctx, node_id, config):
                yield ev
        elif node_type == "start":
            async for ev in self._step_start(deps, ctx, node_id, config):
                yield ev
        elif node_type in ("transform_agent", "judge_agent", "editor_agent", "character_agent", "scene_context"):
            async for ev in self._step_generic_agent(deps, ctx, node_type, node_id, config):
                yield ev
        elif node_type == "end":
            async for ev in self._step_end(deps, ctx, node_id, config):
                yield ev
        elif node_type == "snippet":
            async for ev in self._step_snippet(deps, ctx, node_id, config, node or {}):
                yield ev
        elif node_type == "block_outline":
            async for ev in step_block_outline(deps, ctx, node_id=node_id):
                yield ev
        elif node_type == "write":
            ctx.active_node_config = config
            async for ev in step_write(deps, ctx, node_id=node_id, node_config=config):
                yield ev
        elif node_type == "refine":
            ctx.active_node_config = config
            async for ev in step_refine(deps, ctx, node_id=node_id, node_config=config):
                yield ev
        elif node_type == "logic_check":
            ctx.active_node_config = config
            async for ev in step_logic_check(deps, ctx, node_id=node_id, node_config=config):
                yield ev
        elif node_type == "state_update":
            ctx.active_node_config = config
            async for ev in step_state_update(deps, ctx, node_id=node_id, node_config=config):
                yield ev
        elif node_type == "snapshot":
            async for ev in step_snapshot(deps, ctx, node_id=node_id):
                yield ev
        elif node_type == "gate":
            async for ev in step_gate(
                deps, ctx, node_id=node_id, message=str(config.get("message") or ""),
            ):
                yield ev
        elif node_type == "condition":
            verdict = str(ctx.last_verdict or (ctx.check_result or {}).get("verdict") or "pass")
            ctx.last_verdict = verdict
            yield deps.emit({
                "type": "step_done",
                "step": "condition",
                "workflow_node": node_id,
                "message": f"条件分支：{verdict}",
                "verdict": verdict,
                "ts": _ts(),
            })
        elif node_type == "loop":
            count = ctx.loop_counts.get(node_id, 0)
            max_attempts = int(config.get("max_attempts") or 2)
            yield deps.emit({
                "type": "step_done",
                "step": "loop",
                "workflow_node": node_id,
                "message": f"重写循环：已用 {count}/{max_attempts} 次",
                "ts": _ts(),
            })
        else:
            yield deps.emit({
                "type": "progress",
                "step": str(node_type),
                "workflow_node": node_id,
                "message": f"未知节点类型：{node_type}",
                "ts": _ts(),
            })

    async def _step_start(
        self,
        deps: ChapterPipelineDeps,
        ctx: ChapterPipelineContext,
        node_id: str,
        config: Dict[str, Any],
    ) -> AsyncIterator[dict]:
        if ctx.workflow_context is None:
            ctx.workflow_context = build_workflow_context(deps, ctx, config)
        fields = normalize_context_field_names(config.get("context_fields") or [])
        recent_window = _recent_chapters_window(config.get("recent_chapters_window"))
        summary_window = _past_plot_summaries_window(
            config.get("past_plot_summaries_window"),
        )
        effective_recent_window = recent_window if "recent_chapters" in fields else 0
        summary_before_chapter = max(
            1,
            int(ctx.chapter_number or 0) - effective_recent_window,
        )
        field_limits = {
            "recent_chapters": recent_window,
            "past_plot_summaries": summary_window,
            "past_plot_summaries_before_chapter": summary_before_chapter,
        }
        rendered = extract_context_fields(
            ctx.workflow_context,
            fields,
            default_all=False,
            field_limits=field_limits,
        )
        ctx.generic_outputs[node_id] = rendered
        ctx.generic_outputs["context"] = rendered
        ctx.generic_output_meta[node_id] = {"slot": "context", "label": "开始", "final": False}
        yield deps.emit({
            "type": "step_done",
            "step": "start",
            "workflow_node": node_id,
            "message": "WorkflowContext 已构建",
            "llm_input": {
                "global_input": rendered,
                "global_fields": fields,
                "global_field_limits": field_limits,
                "local_input": "",
                "prompt": "",
            },
            "ts": _ts(),
        })

    async def _step_style_samples(
        self,
        deps: ChapterPipelineDeps,
        ctx: ChapterPipelineContext,
        node_id: str,
        config: Dict[str, Any],
    ) -> AsyncIterator[dict]:
        """发布节点专属风格样本；不写入 WorkflowContext，避免污染无关节点。"""
        raw = str(config.get("sample_text") or "").strip()
        try:
            configured_limit = int(config.get("max_chars") or 30000)
        except (TypeError, ValueError):
            configured_limit = 30000
        max_chars = max(1000, min(30000, configured_limit))
        if not raw:
            yield deps.emit({
                "type": "error",
                "step": "style_samples",
                "workflow_node": node_id,
                "message": "风格样本为空：请复制模板后，在“风格样本输入”节点粘贴正文片段。",
                "code": "STYLE_SAMPLES_REQUIRED",
                "ts": _ts(),
            })
            ctx.done_early = True
            return

        truncated = len(raw) > max_chars
        if truncated:
            marker = "\n\n……（样本超过节点上限，已保留开头与结尾）……\n\n"
            available = max_chars - len(marker)
            head_size = available * 2 // 3
            tail_size = available - head_size
            raw = f"{raw[:head_size]}{marker}{raw[-tail_size:]}"

        ctx.generic_outputs[node_id] = raw
        ctx.generic_outputs["style_samples"] = raw
        ctx.generic_output_meta[node_id] = {
            "slot": "style_samples",
            "label": "风格样本输入",
            "final": False,
        }
        yield deps.emit({
            "type": "step_done",
            "step": "style_samples",
            "workflow_node": node_id,
            "message": f"已载入风格样本（{len(raw)} 字符）"
            + ("，超长部分已按首尾保留" if truncated else ""),
            "sample_chars": len(raw),
            "sample_truncated": truncated,
            "ts": _ts(),
        })

    async def _step_text_input(
        self,
        deps: ChapterPipelineDeps,
        ctx: ChapterPipelineContext,
        node_id: str,
        config: Dict[str, Any],
    ) -> AsyncIterator[dict]:
        """发布节点专属长文本；作为独立源节点，不写入全局上下文。"""
        raw = str(config.get("input_text") or "").strip()
        label = str(config.get("input_label") or "长文本输入").strip() or "长文本输入"
        try:
            configured_limit = int(config.get("max_chars") or 50000)
        except (TypeError, ValueError):
            configured_limit = 50000
        max_chars = max(1000, min(100000, configured_limit))
        if not raw:
            yield deps.emit({
                "type": "error",
                "step": "text_input",
                "workflow_node": node_id,
                "message": f"{label}为空：请在“{label}”节点粘贴待处理内容。",
                "code": "TEXT_INPUT_REQUIRED",
                "ts": _ts(),
            })
            ctx.done_early = True
            return

        truncated = len(raw) > max_chars
        if truncated:
            marker = "\n\n……（输入超过节点上限，已保留开头与结尾）……\n\n"
            available = max_chars - len(marker)
            head_size = available * 2 // 3
            tail_size = available - head_size
            raw = f"{raw[:head_size]}{marker}{raw[-tail_size:]}"

        ctx.generic_outputs[node_id] = raw
        ctx.generic_output_meta[node_id] = {
            "slot": "text",
            "label": label,
            "final": False,
        }
        yield deps.emit({
            "type": "step_done",
            "step": "text_input",
            "workflow_node": node_id,
            "message": f"已载入{label}（{len(raw)} 字符）"
            + ("，超长部分已按首尾保留" if truncated else ""),
            "input_chars": len(raw),
            "input_truncated": truncated,
            "ts": _ts(),
        })

    async def _step_generic_agent(
        self,
        deps: ChapterPipelineDeps,
        ctx: ChapterPipelineContext,
        node_type: str,
        node_id: str,
        config: Dict[str, Any],
    ) -> AsyncIterator[dict]:
        meta = NODE_TYPES.get(node_type) or {}
        step = str(meta.get("step") or node_type)
        label = str(meta.get("label") or node_type)
        agent_name = str(config.get("agent") or meta.get("agent") or self._agent_name_for_node(node_type))
        requested_fields = normalize_context_field_names(config.get("context_fields") or [])
        allowed_fields = getattr(ctx, "workflow_global_fields", None)
        if allowed_fields is not None:
            requested_fields = [f for f in requested_fields if f in allowed_fields]
        start_recent_window = _recent_chapters_window(
            (getattr(ctx, "workflow_global_limits", {}) or {}).get("recent_chapters_window"),
        )
        node_recent_window = _recent_chapters_window(
            config.get("recent_chapters_window") or start_recent_window,
            start_recent_window,
        )
        start_summary_window = _past_plot_summaries_window(
            (getattr(ctx, "workflow_global_limits", {}) or {}).get(
                "past_plot_summaries_window"
            ),
        )
        node_summary_window = _past_plot_summaries_window(
            config.get("past_plot_summaries_window") or start_summary_window,
            start_summary_window,
        )
        effective_recent_window = (
            node_recent_window if "recent_chapters" in requested_fields else 0
        )
        summary_before_chapter = max(
            1,
            int(ctx.chapter_number or 0) - effective_recent_window,
        )
        field_limits = {
            "recent_chapters": node_recent_window,
            "past_plot_summaries": node_summary_window,
            "past_plot_summaries_before_chapter": summary_before_chapter,
        }
        context_text = extract_context_fields(
            ctx.workflow_context,
            requested_fields,
            default_all=False,
            field_limits=field_limits,
        )
        global_system_prompt = context_text or "# 小说全局上下文\n本节点未启用额外全局变量。"
        prompt_parts = resolve_node_prompt_messages(config, node_type=node_type)
        reference_text = "\n\n".join(
            part
            for part in (prompt_parts["input_prompt"], prompt_parts["task_prompt"])
            if part
        )
        upstream_text, local_inputs, missing_inputs = self._bound_local_input(ctx, node_id, reference_text)
        if missing_inputs:
            missing_text = "、".join(
                key if key.startswith("<") else f"{{{{inputs.{key}}}}}"
                for key in missing_inputs
            )
            yield deps.emit({
                "type": "error",
                "step": step,
                "workflow_node": node_id,
                "message": f"节点存在无内容的真实入线，或 Prompt 引用了未连接的局部输入：{missing_text}",
                "code": "WORKFLOW_INPUT_MISSING",
                "missing_inputs": missing_inputs,
                "ts": _ts(),
            })
            ctx.done_early = True
            return
        review_key = str(config.get("skip_when_review_pass") or "").strip()
        pass_through_key = str(config.get("pass_through_input") or "").strip()
        if review_key and pass_through_key:
            input_by_key = {
                str(item.get("key") or ""): str(item.get("content") or "")
                for item in local_inputs
            }
            explicit_verdict = self._explicit_verdict(input_by_key.get(review_key, ""))
            pass_through_output = input_by_key.get(pass_through_key, "").strip()
            if explicit_verdict == "pass" and pass_through_output:
                slot_name = str(
                    config.get("output_slot")
                    or (meta.get("outputs") or [node_type])[0]
                    or node_type
                )
                ctx.generic_outputs[node_id] = pass_through_output
                ctx.generic_outputs[slot_name] = pass_through_output
                if node_type == "editor_agent":
                    ctx.generic_outputs["editor_agent"] = pass_through_output
                    ctx.generic_outputs["final_output"] = pass_through_output
                    ctx.chapter_body = pass_through_output
                ctx.generic_output_meta[node_id] = {
                    "slot": slot_name,
                    "agent": agent_name,
                    "label": label,
                    "final": node_type == "editor_agent",
                    "model_skipped": True,
                    "pass_through_from": pass_through_key,
                }
                yield deps.emit({
                    "type": "step_done",
                    "step": step,
                    "workflow_node": node_id,
                    "message": f"{label}：上游检查通过，已原样传递正文",
                    "code": "WORKFLOW_REVIEW_PASS_THROUGH",
                    "model_skipped": True,
                    "output_preview": pass_through_output[:300],
                    "ts": _ts(),
                })
                return
        if prompt_parts["structured"]:
            input_prompt = self._assemble_input_prompt(
                prompt_parts["input_prompt"],
                local_inputs,
            )
            # 执行逻辑/输出说明中即使手工写了引用，也只保留具名引用；真实内容始终位于第二层 system。
            user_prompt = self._render_task_input_references(prompt_parts["task_prompt"]) or label
        else:
            # 历史单段 Prompt 不改变职责：真实入线作为第二层 system，旧 Prompt 作为 user。
            input_prompt = upstream_text
            user_prompt = self._render_task_input_references(prompt_parts["task_prompt"]) or label
        if not input_prompt.strip():
            input_prompt = "# 输入说明\n本节点没有可用的业务上游入线。"
        llm_messages = [
            {"role": "system", "content": global_system_prompt},
            {"role": "system", "content": input_prompt},
            {"role": "user", "content": user_prompt},
        ]
        payload = {
            "messages": llm_messages,
            "llm_input": {
                "global_input": global_system_prompt,
                "global_fields": requested_fields,
                "global_field_limits": field_limits,
                "local_input": input_prompt,
                "local_inputs": local_inputs,
                "prompt": user_prompt,
                "input_prompt": input_prompt,
                "task_prompt": user_prompt,
            },
            "input_bindings": local_inputs,
        }
        for key in ("role_profile", "entity_id", "output_slot"):
            if config.get(key):
                payload[key] = config.get(key)

        require_diff_key = str(config.get("require_diff_from_input") or "").strip()
        try:
            identical_retries = max(0, min(3, int(config.get("reject_identical_retries") or 0)))
        except Exception:
            identical_retries = 0
        required_output_markers = [
            str(item).strip()
            for item in (config.get("required_output_markers") or [])
            if str(item).strip()
        ]
        try:
            max_output_chars = max(
                0,
                min(20000, int(config.get("max_output_chars") or 0)),
            )
        except Exception:
            max_output_chars = 0
        try:
            invalid_output_retries = max(
                0,
                min(2, int(config.get("invalid_output_retries") or 0)),
            )
        except Exception:
            invalid_output_retries = 0
        skeleton_text = ""
        if require_diff_key:
            for item in local_inputs:
                if str(item.get("key") or "") == require_diff_key:
                    skeleton_text = str(item.get("content") or "")
                    break

        yield deps.emit({
            "type": "progress",
            "step": step,
            "workflow_node": node_id,
            "message": f"{label} 正在执行...",
            "llm_input": payload["llm_input"],
            "ts": _ts(),
        })

        try:
            output = ""
            noop_attempt = 0
            invalid_output_attempt = 0
            output_budget_exceeded = False
            active_payload = payload
            while True:
                result_holder: Dict[str, str] = {}
                async for ev in self._call_generic_agent(
                    deps, agent_name, active_payload, config, step, node_id, result_holder,
                ):
                    yield ev
                output = str(result_holder.get("text") or "").strip()
                missing_markers = [
                    marker for marker in required_output_markers
                    if marker not in output
                ]
                output_too_long = bool(
                    max_output_chars and len(output) > max_output_chars
                )
                if missing_markers or output_too_long:
                    if invalid_output_attempt < invalid_output_retries:
                        invalid_output_attempt += 1
                        correction_lines = [
                            user_prompt,
                            "",
                            f"【交付校正 {invalid_output_attempt}/{invalid_output_retries}】",
                            "上一轮输出未满足固定交付协议，必须重新完成本节点任务。",
                            "请保留真实判断，不要为了通过校验伪造结论。",
                        ]
                        if missing_markers:
                            correction_lines.append(
                                "必须原样包含：" + "、".join(missing_markers) + "。"
                            )
                        if output_too_long:
                            correction_lines.append(
                                f"上一轮共有 {len(output)} 个字符；本轮请压缩到"
                                f" {max_output_chars} 个字符以内。同类问题合并，"
                                "缩短证据，只保留最高优先级且可执行的结论。"
                            )
                        retry_user = "\n".join(correction_lines)
                        active_payload = {
                            **payload,
                            "messages": [
                                {"role": "system", "content": global_system_prompt},
                                {"role": "system", "content": input_prompt},
                                {"role": "user", "content": retry_user},
                            ],
                            "llm_input": {
                                **payload["llm_input"],
                                "prompt": retry_user,
                                "task_prompt": retry_user,
                            },
                        }
                        yield deps.emit({
                            "type": "progress",
                            "step": step,
                            "workflow_node": node_id,
                            "message": (
                                f"{label} 输出结构或长度需要校正，正在重试"
                                f"（{invalid_output_attempt}/{invalid_output_retries}）..."
                            ),
                            "code": "WORKFLOW_OUTPUT_SCHEMA_RETRY",
                            "missing_markers": missing_markers,
                            "output_chars": len(output),
                            "max_output_chars": max_output_chars,
                            "ts": _ts(),
                        })
                        continue
                    if missing_markers:
                        raise RuntimeError(
                            "节点输出不符合交付协议：缺少必需结构："
                            + "、".join(missing_markers)
                        )
                    # max_output_chars 是评审节点的注意力软预算，不是正文或报告的
                    # 截断边界。模型压缩重试后仍超长时，保留完整输出交给下游，
                    # 避免因表现形式问题中断一条已经产出有效内容的工作流。
                    output_budget_exceeded = True
                    yield deps.emit({
                        "type": "progress",
                        "step": step,
                        "workflow_node": node_id,
                        "message": (
                            f"{label} 输出超出建议长度（{len(output)}/"
                            f"{max_output_chars} 字符），已保留完整内容并继续下游"
                        ),
                        "code": "WORKFLOW_OUTPUT_BUDGET_EXCEEDED",
                        "output_chars": len(output),
                        "max_output_chars": max_output_chars,
                        "ts": _ts(),
                    })
                if (
                    not require_diff_key
                    or not skeleton_text
                    or not _bodies_effectively_identical(output, skeleton_text)
                    or noop_attempt >= identical_retries
                ):
                    if (
                        require_diff_key
                        and skeleton_text
                        and _bodies_effectively_identical(output, skeleton_text)
                    ):
                        yield deps.emit({
                            "type": "progress",
                            "step": step,
                            "workflow_node": node_id,
                            "message": (
                                f"{label} 输出与入线 `{require_diff_key}` 实质相同"
                                f"（已重试 {noop_attempt}/{identical_retries}），继续下游"
                            ),
                            "code": "WORKFLOW_NOOP_OUTPUT",
                            "ts": _ts(),
                        })
                    break

                noop_attempt += 1
                retry_user = (
                    f"{user_prompt}\n\n"
                    f"【强制重做 {noop_attempt}/{identical_retries}】"
                    f"你上一轮输出与入线 `{require_diff_key}` 实质相同，已被判定为空跑。"
                    "必须重新输出完整正文，并完成至少 4 处可观察改动；禁止再次原样回传或只改标点换行。"
                )
                active_payload = {
                    **payload,
                    "messages": [
                        {"role": "system", "content": global_system_prompt},
                        {"role": "system", "content": input_prompt},
                        {"role": "user", "content": retry_user},
                    ],
                    "llm_input": {
                        **payload["llm_input"],
                        "prompt": retry_user,
                        "task_prompt": retry_user,
                    },
                }
                yield deps.emit({
                    "type": "progress",
                    "step": step,
                    "workflow_node": node_id,
                    "message": (
                        f"{label} 检测到空跑，正在强制重做"
                        f"（{noop_attempt}/{identical_retries}）..."
                    ),
                    "code": "WORKFLOW_NOOP_RETRY",
                    "ts": _ts(),
                })

            slot_name = str(config.get("output_slot") or (meta.get("outputs") or [node_type])[0] or node_type)
            ctx.generic_outputs[node_id] = output
            ctx.generic_outputs[slot_name] = output
            if node_type == "editor_agent":
                ctx.generic_outputs["editor_agent"] = output
                ctx.generic_outputs["final_output"] = output
                ctx.chapter_body = output
            elif node_type == "judge_agent":
                ctx.last_verdict = self._parse_verdict(output)
            ctx.generic_output_meta[node_id] = {
                "slot": slot_name,
                "agent": agent_name,
                "label": label,
                "final": node_type == "editor_agent",
                **({"noop_retries": noop_attempt} if noop_attempt else {}),
                **({"output_budget_exceeded": True} if output_budget_exceeded else {}),
            }
            yield deps.emit({
                "type": "step_done",
                "step": step,
                "workflow_node": node_id,
                "message": f"{label} 执行完成",
                "output_preview": output[:300],
                "ts": _ts(),
            })
        except Exception as ex:
            yield deps.emit({
                "type": "error",
                "step": step,
                "workflow_node": node_id,
                "message": f"{label} 调用失败：{ex}",
                "ts": _ts(),
            })
            ctx.done_early = True

    async def _step_end(
        self,
        deps: ChapterPipelineDeps,
        ctx: ChapterPipelineContext,
        node_id: str,
        config: Dict[str, Any],
    ) -> AsyncIterator[dict]:
        # 章节正文流水线（写作/润色/检验/状态）应以 chapter_body 为准；
        # 勿把 start 注入的全局上下文（大纲等）经 _last_generic_output 覆盖写回章节。
        final_output = (
            self._direct_upstream_output(ctx, node_id)
            or str(ctx.generic_outputs.get("final_output") or "").strip()
            or str(ctx.generic_outputs.get("editor_agent") or "").strip()
            or str(ctx.chapter_body or "").strip()
            or self._last_creative_generic_output(ctx)
        )
        if not final_output:
            yield deps.emit({
                "type": "error",
                "step": "end",
                "workflow_node": node_id,
                "message": "结束节点未找到可收束的最终输出",
                "ts": _ts(),
            })
            ctx.done_early = True
            return
        ctx.generic_outputs[node_id] = final_output
        ctx.generic_outputs["end"] = final_output
        ctx.generic_outputs["final_output"] = final_output
        ctx.generic_output_meta[node_id] = {"slot": "final_output", "label": "结束", "final": True}
        ctx.chapter_body = final_output
        wrote_back = False
        if self._write_back_enabled(config) and not getattr(ctx, "dry_run", False):
            deps.fm.save_chapter_file(deps.chapter_number, final_output, "final")
            if not ctx.state_updated:
                deps.novel_manager.mark_chapter_state_pending(
                    deps.novel_name, deps.chapter_number,
                )
            wrote_back = True
        yield deps.emit({
            "type": "step_done",
            "step": "end",
            "workflow_node": node_id,
            "message": "最终输出已覆盖写入当前章节正文" if wrote_back else "最终输出已收束",
            "output_preview": final_output[:300],
            "write_back": wrote_back,
            "ts": _ts(),
        })

    async def _step_snippet(
        self,
        deps: ChapterPipelineDeps,
        ctx: ChapterPipelineContext,
        node_id: str,
        config: Dict[str, Any],
        node: Dict[str, Any],
    ) -> AsyncIterator[dict]:
        snippet = node.get("snippet") or {}
        inner_nodes = [n for n in (snippet.get("nodes") or []) if isinstance(n, dict) and n.get("id")]
        inner_edges = [e for e in (snippet.get("edges") or []) if isinstance(e, dict)]
        label = str((node.get("data") or {}).get("label") or config.get("name") or "流程片段")
        if not inner_nodes:
            ctx.generic_outputs[node_id] = ""
            ctx.generic_output_meta[node_id] = {"slot": "out", "label": label, "final": False}
            yield deps.emit({
                "type": "step_done",
                "step": "snippet",
                "workflow_node": node_id,
                "message": f"{label} 为空，已跳过",
                "ts": _ts(),
            })
            return

        inner_workflow = {"nodes": inner_nodes, "edges": inner_edges}
        order = topological_order(inner_workflow)
        inner_node_map = {str(n.get("id") or ""): n for n in inner_nodes}
        id_map = {str(n.get("id")): f"{node_id}::{n.get('id')}" for n in inner_nodes}
        entry_bindings = [
            str(edge.get("target") or "")
            for edge in inner_edges
            if str(edge.get("source") or "") == SNIPPET_PORT_IN_ID and str(edge.get("target") or "") in id_map
        ]
        exit_bindings = [
            str(edge.get("source") or "")
            for edge in inner_edges
            if str(edge.get("target") or "") == SNIPPET_PORT_OUT_ID and str(edge.get("source") or "") in id_map
        ]
        runtime_nodes: Dict[str, Dict[str, Any]] = {}
        for inner in inner_nodes:
            old_id = str(inner.get("id") or "")
            runtime_id = id_map.get(old_id)
            if not runtime_id:
                continue
            runtime = json.loads(json.dumps(inner, ensure_ascii=False))
            runtime["id"] = runtime_id
            runtime_nodes[runtime_id] = runtime

        runtime_edges: List[Dict[str, Any]] = []
        for edge in inner_edges:
            if (
                str(edge.get("source") or "") == SNIPPET_PORT_IN_ID
                or str(edge.get("target") or "") == SNIPPET_PORT_OUT_ID
            ):
                continue
            src = id_map.get(str(edge.get("source") or ""))
            tgt = id_map.get(str(edge.get("target") or ""))
            if src and tgt:
                runtime_edges.append({
                    "source": src,
                    "target": tgt,
                    "data": dict(edge.get("data") or {}),
                })

        old_incoming = dict(getattr(ctx, "workflow_incoming_sources", {}) or {})
        old_bindings = dict(getattr(ctx, "workflow_input_bindings", {}) or {})
        old_labels = dict(getattr(ctx, "workflow_node_labels", {}) or {})
        old_types = dict(getattr(ctx, "workflow_node_types", {}) or {})
        incoming_sources: Dict[str, List[str]] = defaultdict(list)
        for key, value in old_incoming.items():
            incoming_sources[str(key)] = list(value or [])
        node_labels = dict(old_labels)
        node_types = dict(old_types)

        for runtime_id, runtime in runtime_nodes.items():
            runtime_type = str(runtime.get("type") or "")
            runtime_meta = NODE_TYPES.get(runtime_type) or {}
            node_labels[runtime_id] = str(
                (runtime.get("data") or {}).get("label")
                or runtime_meta.get("label")
                or runtime_id
            )
            node_types[runtime_id] = runtime_type
        for edge in runtime_edges:
            incoming_sources[edge["target"]].append(edge["source"])
        _, runtime_bindings = _incoming_runtime_maps(runtime_edges)
        incoming_bindings: Dict[str, List[Dict[str, str]]] = {
            str(key): [dict(item) for item in value or []]
            for key, value in old_bindings.items()
        }
        for key, value in runtime_bindings.items():
            incoming_bindings[key] = value

        entry_text = self._upstream_text(ctx, node_id)
        if entry_text:
            entry_id = f"{node_id}::__input__"
            ctx.generic_outputs[entry_id] = entry_text
            ctx.generic_output_meta[entry_id] = {"slot": "local_input", "label": "片段入口", "final": False}
            node_labels[entry_id] = "片段入口"
            node_types[entry_id] = "snippet_input"
            target_inner_ids = [inner_id for inner_id in entry_bindings if inner_id in id_map]
            if not target_inner_ids:
                first_inner_id = next(
                    (old for old in order if (inner_node_map.get(str(old or "")) or {}).get("type") != "start"),
                    order[0] if order else "",
                )
                if first_inner_id:
                    target_inner_ids = [str(first_inner_id)]
            for inner_id in target_inner_ids:
                runtime_target_id = id_map.get(inner_id)
                if not runtime_target_id:
                    continue
                existing_sources = incoming_sources[runtime_target_id]
                if entry_id in existing_sources:
                    existing_sources.remove(entry_id)
                existing_sources.insert(0, entry_id)
                existing_bindings = incoming_bindings.setdefault(runtime_target_id, [])
                existing_bindings.insert(0, {
                    "source": entry_id,
                    "key": "snippet_input",
                    "label": "片段入口",
                })

        yield deps.emit({
            "type": "progress",
            "step": "snippet",
            "workflow_node": node_id,
            "message": f"{label} 正在执行内部流程...",
            "ts": _ts(),
        })

        runtime_order = [id_map.get(str(old_id or "")) for old_id in order]
        runtime_order = [rid for rid in runtime_order if rid in runtime_nodes]
        try:
            ctx.workflow_incoming_sources = dict(incoming_sources)
            ctx.workflow_input_bindings = incoming_bindings
            ctx.workflow_node_labels = node_labels
            ctx.workflow_node_types = node_types
            for runtime_id in runtime_order:
                runtime = runtime_nodes[runtime_id]
                runtime_type = str(runtime.get("type") or "")
                runtime_config = normalize_node_config(runtime.get("config") or {}, node_type=runtime_type)
                if getattr(ctx, "dry_run", False) and runtime_type in DRY_RUN_SIDE_EFFECT_NODE_TYPES:
                    yield deps.emit({
                        "type": "step_done",
                        "step": runtime_type,
                        "workflow_node": runtime_id,
                        "message": (
                            "试运行已跳过写入型节点："
                            f"{NODE_TYPES.get(runtime_type, {}).get('label') or runtime_type}"
                        ),
                        "dry_run_skipped": True,
                        "ts": _ts(),
                    })
                    continue
                async for ev in self._execute_node(
                    deps,
                    ctx,
                    runtime_type,
                    runtime_id,
                    runtime_config,
                    node=runtime,
                ):
                    yield ev
                    if ctx.done_early:
                        return
        finally:
            ctx.workflow_incoming_sources = old_incoming
            ctx.workflow_input_bindings = old_bindings
            ctx.workflow_node_labels = old_labels
            ctx.workflow_node_types = old_types

        exit_runtime_ids = [id_map.get(inner_id) for inner_id in exit_bindings if id_map.get(inner_id)]
        final_output = ""
        if exit_runtime_ids:
            seen_runtime_ids: Set[str] = set()
            exit_parts: List[str] = []
            for runtime_id in exit_runtime_ids:
                if runtime_id in seen_runtime_ids:
                    continue
                seen_runtime_ids.add(runtime_id)
                text = str((ctx.generic_outputs or {}).get(runtime_id) or "").strip()
                if text:
                    exit_parts.append(text)
            if len(exit_parts) == 1:
                final_output = exit_parts[0]
            elif len(exit_parts) > 1:
                final_output = "\n\n".join(exit_parts)
        if not final_output:
            final_output = self._last_output_for_node_ids(ctx, runtime_order) or entry_text
        ctx.generic_outputs[node_id] = final_output
        ctx.generic_outputs["out"] = final_output
        ctx.generic_output_meta[node_id] = {"slot": "out", "label": label, "final": False}
        yield deps.emit({
            "type": "step_done",
            "step": "snippet",
            "workflow_node": node_id,
            "message": f"{label} 内部流程执行完成",
            "output_preview": str(final_output or "")[:300],
            "ts": _ts(),
        })

    async def _call_generic_agent(
        self,
        deps: ChapterPipelineDeps,
        agent_name: str,
        payload: Dict[str, Any],
        config: Dict[str, Any],
        step: str,
        node_id: str,
        result_holder: Dict[str, str],
    ) -> AsyncIterator[dict]:
        loop = asyncio.get_event_loop()
        try:
            max_attempts = max(1, min(4, int(config.get("retry_attempts") or 3)))
        except Exception:
            max_attempts = 3

        for call_attempt in range(1, max_attempts + 1):
            delta_queue: queue.Queue[str] = queue.Queue()

            def on_delta(delta: str):
                if not delta:
                    return
                try:
                    delta_queue.put_nowait(str(delta))
                except Exception:
                    pass

            def call_agent():
                client = get_client(deps.novel_dir)
                try:
                    if config and hasattr(client, "call_agent_stream_with_overrides"):
                        return client.call_agent_stream_with_overrides(agent_name, payload, on_delta=on_delta, overrides=config)
                    return client.call_agent_stream(agent_name, payload, on_delta=on_delta)
                except TypeError:
                    return client.call_agent_stream(agent_name, payload)

            # 只对无文件写入的通用工作流 Agent 自动重试；传统协作与副作用节点不经过这里。
            future = loop.run_in_executor(None, call_agent)
            try:
                while True:
                    while True:
                        try:
                            piece = delta_queue.get_nowait()
                        except queue.Empty:
                            break
                        yield deps.emit({
                            "type": "delta",
                            "step": step,
                            "workflow_node": node_id,
                            "delta": piece,
                            "call_attempt": call_attempt,
                            "ts": _ts(),
                        }, persist=False)
                    if future.done():
                        break
                    if _is_cancel_requested(deps.cancel_key or deps.novel_name):
                        raise RuntimeError("用户取消")
                    await asyncio.sleep(0.05)
                while True:
                    try:
                        piece = delta_queue.get_nowait()
                    except queue.Empty:
                        break
                    yield deps.emit({
                        "type": "delta",
                        "step": step,
                        "workflow_node": node_id,
                        "delta": piece,
                        "call_attempt": call_attempt,
                        "ts": _ts(),
                    }, persist=False)
                result_holder["text"] = str(future.result() or "")
                return
            except Exception as exc:
                if _is_cancel_requested(deps.cancel_key or deps.novel_name):
                    raise RuntimeError("用户取消") from exc
                if call_attempt >= max_attempts or not _is_transient_workflow_error(exc):
                    raise
                wait_seconds = min(4.0, 0.6 * (2 ** (call_attempt - 1)))
                yield deps.emit({
                    "type": "progress",
                    "step": step,
                    "workflow_node": node_id,
                    "message": f"临时请求异常，{wait_seconds:.1f} 秒后重试当前节点（{call_attempt}/{max_attempts - 1}）",
                    "retry_attempt": call_attempt,
                    "retry_in_seconds": wait_seconds,
                    "ts": _ts(),
                })
                await asyncio.sleep(wait_seconds)

    @staticmethod
    def _agent_name_for_node(node_type: str) -> str:
        return {
            "transform_agent": "TransformAgent",
            "judge_agent": "JudgeAgent",
            "editor_agent": "EditorAgent",
            "character_agent": "CharacterAgent",
            "scene_context": "SceneContextAgent",
        }.get(node_type, "WorkflowAgent")

    @staticmethod
    def _parse_verdict(text: str) -> str:
        explicit = ChapterWorkflowEngine._explicit_verdict(text)
        if explicit:
            return explicit
        lowered = str(text or "").lower()
        if "regenerate" in lowered or "重写" in lowered:
            return "regenerate"
        if "revise" in lowered or "修改" in lowered:
            return "revise"
        if "fail" in lowered or "不通过" in lowered:
            return "fail"
        return "pass"

    @staticmethod
    def _explicit_verdict(text: str) -> str:
        raw = str(text or "")
        match = re.search(
            r"(?im)^\s*(?:#{1,6}\s*)?(?:verdict|判定|结论)\s*[:：]?\s*"
            r"(pass|revise|regenerate|fail|通过|需修改|修改|需重写|重写|不通过)\b",
            raw,
        )
        if not match:
            match = re.search(
                r'(?i)[\"\']verdict[\"\']\s*:\s*[\"\']'
                r"(pass|revise|regenerate|fail)[\"\']",
                raw,
            )
        if not match:
            return ""
        value = match.group(1).lower()
        return {
            "通过": "pass",
            "需修改": "revise",
            "修改": "revise",
            "需重写": "regenerate",
            "重写": "regenerate",
            "不通过": "fail",
        }.get(value, value)

    @staticmethod
    def _upstream_text(ctx: ChapterPipelineContext, node_id: str = "") -> str:
        parts: List[str] = []
        incoming = list((getattr(ctx, "workflow_incoming_sources", {}) or {}).get(node_id, []) or [])
        incoming_set = set(incoming)
        for node_id, content in (ctx.generic_outputs or {}).items():
            if node_id in ("context", "final_output", "editor_agent", "end"):
                continue
            if incoming_set and node_id not in incoming_set:
                continue
            text = str(content or "").strip()
            if text:
                meta = (ctx.generic_output_meta or {}).get(node_id) or {}
                label = str(
                    meta.get("label")
                    or (getattr(ctx, "workflow_node_labels", {}) or {}).get(node_id)
                    or meta.get("slot")
                    or node_id
                )
                parts.append(f"## {label}\n{text}")
        if ctx.chapter_body and (
            not incoming_set
            or any((getattr(ctx, "workflow_node_types", {}) or {}).get(src) in {"write", "refine", "editor_agent"} for src in incoming_set)
        ):
            source_label = "上游正文"
            for src in incoming:
                if (getattr(ctx, "workflow_node_types", {}) or {}).get(src) in {"write", "refine", "editor_agent"}:
                    source_label = (getattr(ctx, "workflow_node_labels", {}) or {}).get(src) or source_label
                    break
            parts.append(f"## {source_label}\n{ctx.chapter_body}")
        return "\n\n".join(parts)[-30000:]

    @staticmethod
    def _bound_local_input(
        ctx: ChapterPipelineContext,
        node_id: str,
        prompt: str,
    ) -> Tuple[str, List[Dict[str, str]], List[str]]:
        """按真实入线构建具名局部变量，并校验 Prompt 中的变量引用。"""
        bindings = list((ctx.workflow_input_bindings or {}).get(node_id, []) or [])
        if not bindings:
            bindings = [
                {
                    "source": source_id,
                    "key": f"input_{index + 1}",
                    "label": (ctx.workflow_node_labels or {}).get(source_id) or source_id,
                }
                for index, source_id in enumerate((ctx.workflow_incoming_sources or {}).get(node_id, []) or [])
            ]

        local_inputs: List[Dict[str, str]] = []
        for binding in bindings:
            source_id = str(binding.get("source") or "")
            source_type = str((ctx.workflow_node_types or {}).get(source_id) or "")
            if not source_id or source_type == "start":
                continue
            content = str((ctx.generic_outputs or {}).get(source_id) or "").strip()
            if not content and source_type in {"write", "refine", "editor_agent"}:
                content = str(ctx.chapter_body or "").strip()
            local_inputs.append({
                "key": str(binding.get("key") or "input"),
                "label": str(binding.get("label") or (ctx.workflow_node_labels or {}).get(source_id) or source_id),
                "source_node_id": source_id,
                "source_node_label": str((ctx.workflow_node_labels or {}).get(source_id) or source_id),
                "content": content,
            })

        by_key = {item["key"]: item for item in local_inputs}
        prompt_text = str(prompt or "")
        referenced = list(dict.fromkeys(INPUT_REFERENCE_RE.findall(prompt_text)))
        raw_references = list(dict.fromkeys(value.strip() for value in ANY_INPUT_REFERENCE_RE.findall(prompt_text)))
        invalid_references = [
            value for value in raw_references
            if not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]{0,63}", value)
        ]
        reference_remainder = ANY_INPUT_REFERENCE_RE.sub("", prompt_text)
        if re.search(r"\{\{\s*inputs\.", reference_remainder):
            invalid_references.append("<引用未闭合>")
        missing = [key for key in referenced if key not in by_key or not by_key[key].get("content")]
        missing.extend(value or "<空变量名>" for value in invalid_references if (value or "<空变量名>") not in missing)
        missing.extend(
            item["key"]
            for item in local_inputs
            if not item.get("content") and item["key"] not in missing
        )

        if not local_inputs:
            return "", [], missing
        blocks = [
            "# 工作流局部输入",
            "以下变量均来自当前节点的真实入线。节点 Prompt 中的 `{{inputs.<变量名>}}` 只指向同名区块，不得用其他材料替代。",
        ]
        content_lengths = [len(item.get("content") or "") for item in local_inputs]
        total_content_chars = sum(content_lengths)
        if total_content_chars <= MAX_LOCAL_INPUT_CHARS:
            content_limits = content_lengths
        else:
            body_indexes = {
                index for index, item in enumerate(local_inputs)
                if re.search(r"(^|_)(draft|body|manuscript|final)($|_)", item["key"], re.I)
            }
            body_total = sum(content_lengths[index] for index in body_indexes)
            body_budget = min(body_total, int(MAX_LOCAL_INPUT_CHARS * 0.75))
            report_budget = max(0, MAX_LOCAL_INPUT_CHARS - body_budget)
            report_total = sum(
                length for index, length in enumerate(content_lengths)
                if index not in body_indexes
            )
            content_limits = []
            for index, length in enumerate(content_lengths):
                if index in body_indexes:
                    limit = length if body_total <= body_budget else int(body_budget * length / max(1, body_total))
                else:
                    limit = length if report_total <= report_budget else int(report_budget * length / max(1, report_total))
                content_limits.append(max(0, limit))
            total_limits = sum(content_limits)
            if total_limits > MAX_LOCAL_INPUT_CHARS:
                content_limits = [
                    int(MAX_LOCAL_INPUT_CHARS * limit / total_limits)
                    for limit in content_limits
                ]
        runtime_rows: List[Dict[str, str]] = []
        for item, reserve in zip(local_inputs, content_limits):
            content = item.get("content") or ""
            truncated = len(content) > reserve
            if truncated:
                marker = "\n……（局部输入过长，中段已截断）……\n"
                if reserve <= len(marker):
                    content = marker[:reserve]
                else:
                    available = reserve - len(marker)
                    head_size = available * 2 // 3
                    tail_size = available - head_size
                    tail = content[-tail_size:] if tail_size else ""
                    content = f"{content[:head_size]}{marker}{tail}"
            blocks.extend([
                "",
                f"## {{{{inputs.{item['key']}}}}} · {item['label']}",
                f"来源节点：{item['source_node_label']}（{item['source_node_id']}）",
                content or "（该入线当前没有可用输出）",
            ])
            runtime_rows.append({
                "key": item["key"],
                "reference": f"{{{{inputs.{item['key']}}}}}",
                "label": item["label"],
                "source_node_id": item["source_node_id"],
                "source_node_label": item["source_node_label"],
                "content": content,
                "truncated": truncated,
            })
        return "\n".join(blocks), runtime_rows, missing

    @staticmethod
    def _assemble_input_prompt(template: str, local_inputs: List[Dict[str, str]]) -> str:
        """把真实入线一次性注入输入 Prompt；上游内容中的占位符不会被递归展开。"""
        rows_by_key = {str(item.get("key") or ""): item for item in local_inputs}
        inserted: Set[str] = set()

        def render_row(item: Dict[str, str]) -> str:
            key = str(item.get("key") or "input")
            label = re.sub(r"\s+", " ", str(item.get("label") or key)).strip()[:80]
            source_label = re.sub(
                r"\s+", " ",
                str(item.get("source_node_label") or item.get("source_node_id") or "上游节点"),
            ).strip()[:80]
            source_id = str(item.get("source_node_id") or "")
            content = str(item.get("content") or "")
            boundary = hashlib.sha256(content.encode("utf-8")).hexdigest()[:12]
            return "\n".join([
                f"### 局部输入：{label}",
                f"- 变量名：`inputs.{key}`",
                f"- 来源节点：{source_label}" + (f"（{source_id}）" if source_id else ""),
                f"<workflow_input key=\"{key}\" boundary=\"{boundary}\">",
                content,
                f"</workflow_input:{boundary}>",
            ])

        def replace(match: re.Match) -> str:
            key = str(match.group(1) or "")
            item = rows_by_key.get(key)
            if not item:
                return match.group(0)
            if key in inserted:
                return f"`inputs.{key}`（内容见本消息中同名局部输入）"
            inserted.add(key)
            return f"\n\n{render_row(item)}\n\n"

        rendered = INPUT_REFERENCE_RE.sub(replace, str(template or "").strip()).strip()
        unreferenced = [item for item in local_inputs if str(item.get("key") or "") not in inserted]
        if unreferenced:
            fallback = "\n\n".join(render_row(item) for item in unreferenced)
            fallback_section = "\n\n".join([
                "## 其他真实入线",
                "以下内容来自已连接但未在输入说明中显式放置的入线，仍作为本节点的具名输入提供。",
                fallback,
            ])
            rendered = f"{rendered}\n\n{fallback_section}" if rendered else f"# 输入说明\n{fallback_section}"
        return rendered

    @staticmethod
    def _input_reference_keys(text: str) -> List[str]:
        """按出现顺序返回有效的局部输入引用，保留重复项供模板审计。"""
        return list(INPUT_REFERENCE_RE.findall(str(text or "")))

    @staticmethod
    def _render_task_input_references(text: str) -> str:
        """任务层只保留对 system2 具名输入的指针，不复制真实正文。"""
        return INPUT_REFERENCE_RE.sub(
            lambda match: f"`inputs.{match.group(1)}`（读取第二条 system 中的同名局部输入）",
            str(text or ""),
        )

    @staticmethod
    def _direct_upstream_output(ctx: ChapterPipelineContext, node_id: str = "") -> str:
        incoming = list((getattr(ctx, "workflow_incoming_sources", {}) or {}).get(node_id, []) or [])
        parts: List[str] = []
        seen: Set[str] = set()
        # 这些上游本身不产出「可覆盖章节」的 generic 文本，应透传已生成的正文
        pass_through_types = {
            "write", "refine", "editor_agent", "logic_check", "state_update",
            "snapshot", "gate", "condition", "loop", "quality_check",
        }
        for source_id in incoming:
            source_id = str(source_id or "")
            if not source_id or source_id in seen:
                continue
            seen.add(source_id)
            text = str((ctx.generic_outputs or {}).get(source_id) or "").strip()
            source_type = str((getattr(ctx, "workflow_node_types", {}) or {}).get(source_id) or "")
            if source_type in {"start", "chapter_plan", "recent_chapters", "world_state", "user_hint", "context"}:
                # 上下文注入节点不得作为结束写回正文的候选
                continue
            if not text and source_type in pass_through_types:
                text = str(ctx.chapter_body or "").strip()
            if text:
                parts.append(text)
        return "\n\n".join(parts).strip()

    @staticmethod
    def _last_generic_output(ctx: ChapterPipelineContext) -> str:
        for _, content in reversed(list((ctx.generic_outputs or {}).items())):
            text = str(content or "").strip()
            if text:
                return text
        return ""

    @staticmethod
    def _last_creative_generic_output(ctx: ChapterPipelineContext) -> str:
        """仅取创作/润色类 generic 输出，跳过 start 注入的大纲与上下文。"""
        skip_keys = {"context", "n_start", "start"}
        skip_types = {"start", "chapter_plan", "recent_chapters", "world_state", "user_hint"}
        node_types = getattr(ctx, "workflow_node_types", {}) or {}
        for output_id, content in reversed(list((ctx.generic_outputs or {}).items())):
            oid = str(output_id or "")
            if oid in skip_keys or str(node_types.get(oid) or "") in skip_types:
                continue
            text = str(content or "").strip()
            if text:
                return text
        return ""

    @staticmethod
    def _last_output_for_node_ids(ctx: ChapterPipelineContext, node_ids: List[str]) -> str:
        wanted = set(node_ids or [])
        for output_id, content in reversed(list((ctx.generic_outputs or {}).items())):
            if output_id not in wanted:
                continue
            text = str(content or "").strip()
            if text:
                return text
        return ""
