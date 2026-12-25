"""章节工作流单步执行器 — 从 TaskRunner 抽取，供 WorkflowEngine 调用。"""

from __future__ import annotations

import asyncio
import json
import queue
import threading
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, AsyncIterator, Callable, Dict, List, Optional

from agents.block_outline_agent import generate_block_outline
from agents.logic_check_agent import (
    CHECK_MODE_DISCOVER,
    CHECK_MODE_VERIFY,
    check_chapter_quality,
)
from agents.refine_agent import refine_chapter_content
from agents.state_update_agent import update_world_state
from agents.volume_outline_agent import generate_volume_outline
from agents.writer_agent import generate_chapter_content, resolve_writer_chapter_body
from backend.task_runner import (
    _emit_chapter_cancel,
    _find_block_blueprint_from_vol_data,
    _is_cancel_requested,
    _load_body_after_write,
    _locked,
    _patch_gen_status,
    _pipeline_error,
    _volume_has_blocks,
    get_generation_status,
)
from utils.agent_trace import append_agent_trace
from utils.chapter_plan_helpers import (
    chapter_has_plan_card,
    chapter_num_from_card,
    sync_chapter_outlines_from_block,
)
from backend.novel_manager import WORKSPACE_ROOT


EmitFn = Callable[[dict, Any], dict]


@dataclass
class ChapterPipelineDeps:
    novel_name: str
    chapter_number: int
    novel_manager: Any
    sm: Any
    fm: Any
    em: Any
    snap_m: Any
    mr: Any
    etp: Any
    fl: Any
    novel_dir: str
    novel_config: dict
    lock: threading.Lock
    user_hint: str = ""
    emit: EmitFn = field(default=lambda e, **_: e)
    cancel_key: str = ""  # 默认等于 novel_name；试运行为 "{name}::test"


def _deps_cancel_key(deps: ChapterPipelineDeps) -> str:
    return str(getattr(deps, "cancel_key", "") or deps.novel_name)


@dataclass
class ChapterPipelineContext:
    chapter_number: int
    user_hint: str = ""
    chapter_body: str = ""
    check_result: Optional[Dict[str, Any]] = None
    review_comments: Optional[List[Any]] = None
    original_content: str = ""
    anchor_verify_issues: Optional[List[Dict[str, Any]]] = None
    write_pass: int = 0
    entity_timeline_updates: Dict[str, Any] = field(default_factory=dict)
    loop_counts: Dict[str, int] = field(default_factory=dict)
    vol_name: str = ""
    vol_data: Optional[Dict[str, Any]] = None
    vol_basic_info: Optional[Dict[str, Any]] = None
    gate_triggered: bool = False
    state_updated: bool = False
    done_early: bool = False
    last_verdict: str = ""
    recent_chapters_window: int = 3
    active_node_config: Dict[str, Any] = field(default_factory=dict)
    workflow_context: Any = None
    generic_outputs: Dict[str, str] = field(default_factory=dict)
    generic_output_meta: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    workflow_incoming_sources: Dict[str, List[str]] = field(default_factory=dict)
    workflow_input_bindings: Dict[str, List[Dict[str, str]]] = field(default_factory=dict)
    workflow_node_labels: Dict[str, str] = field(default_factory=dict)
    workflow_node_types: Dict[str, str] = field(default_factory=dict)
    workflow_global_limits: Dict[str, int] = field(default_factory=dict)
    virtual_chapter_outline: Dict[str, Any] = field(default_factory=dict)
    dry_run: bool = False


def _ts() -> str:
    return datetime.now().isoformat()


def _apply_input_node_config(ctx: ChapterPipelineContext, node_type: str, config: Dict[str, Any]) -> None:
    if node_type == "recent_chapters":
        try:
            ctx.recent_chapters_window = max(1, min(10, int(config.get("window") or 3)))
        except Exception:
            ctx.recent_chapters_window = 3


def _call_agent_with_node_config(client, agent_name: str, payload: Dict[str, Any], config: Dict[str, Any], on_delta=None) -> str:
    cfg = config or {}
    if hasattr(client, "call_agent_stream_with_overrides"):
        return client.call_agent_stream_with_overrides(agent_name, payload, on_delta=on_delta, overrides=cfg)
    return client.call_agent_stream(agent_name, payload, on_delta=on_delta)


async def prepare_volume_context(deps: ChapterPipelineDeps, ctx: ChapterPipelineContext) -> None:
    nm = deps.novel_manager
    chapter_number = deps.chapter_number
    vol_name, vol_data = nm.get_current_volume(deps.novel_name, chapter_number)
    ctx.vol_name = vol_name or ""
    ctx.vol_data = vol_data if isinstance(vol_data, dict) else {}
    world_state = deps.sm.load_world_state()
    vol_basic_info = (
        world_state.get("大纲", {}).get("卷结构", {}).get(vol_name, {})
        if vol_name else {}
    )
    if vol_name:
        try:
            vo = (nm.get_volume_outlines(deps.novel_name) or {}).get(vol_name) or {}
            blocks = vo.get("卷剧情块") if isinstance(vo, dict) else None
            if isinstance(blocks, list) and blocks:
                if not (
                    isinstance(vol_basic_info, dict)
                    and isinstance(vol_basic_info.get("卷剧情块"), list)
                    and vol_basic_info.get("卷剧情块")
                ):
                    merged = dict(vol_basic_info or {})
                    merged["卷剧情块"] = blocks
                    vol_basic_info = merged
        except Exception:
            pass
    if isinstance(vol_data, dict) and isinstance(vol_data.get("卷剧情块"), list) and vol_data.get("卷剧情块"):
        if not (
            isinstance(vol_basic_info, dict)
            and isinstance(vol_basic_info.get("卷剧情块"), list)
            and vol_basic_info.get("卷剧情块")
        ):
            merged = dict(vol_basic_info or {})
            merged["卷剧情块"] = vol_data.get("卷剧情块")
            vol_basic_info = merged
    ctx.vol_basic_info = vol_basic_info if isinstance(vol_basic_info, dict) else {}


async def step_volume_outline_if_needed(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
) -> AsyncIterator[dict]:
    loop = asyncio.get_event_loop()
    nm = deps.novel_manager
    chapter_number = deps.chapter_number
    vol_name = ctx.vol_name
    vol_data = ctx.vol_data or {}
    vol_basic_info = ctx.vol_basic_info or {}

    if not (vol_name and isinstance(vol_data, dict) and not _volume_has_blocks(vol_data)):
        return

    yield deps.emit({
        "type": "progress",
        "step": "volume_outline",
        "message": f"正在生成《{vol_name}》的卷纲（卷剧情块）...",
        "ts": _ts(),
    })
    try:
        t0 = datetime.now()
        vol_outline = await loop.run_in_executor(
            None,
            lambda: _locked(
                lambda: generate_volume_outline(
                    vol_name=vol_name,
                    vol_basic_info=vol_basic_info,
                    state_manager=deps.sm,
                    memory_retriever=deps.mr,
                    novel_dir=deps.novel_dir,
                    novel_config=deps.novel_config,
                    anchor_chapter=chapter_number,
                    persist_artifacts=not getattr(ctx, "dry_run", False),
                ),
                deps.lock,
            ),
        )
        dt = (datetime.now() - t0).total_seconds() * 1000
        if not getattr(ctx, "dry_run", False):
            append_agent_trace(
                WORKSPACE_ROOT,
                agent="volume_outline",
                kind="volume_outline",
                novel_name=deps.novel_name,
                chapter_number=chapter_number,
                request={"vol_name": vol_name, "anchor_chapter": chapter_number},
                response=vol_outline,
                status="success",
                duration_ms=dt,
            )
        blocks = (vol_outline or {}).get("卷剧情块") or []
        if not getattr(ctx, "dry_run", False):
            try:
                nm.save_volume_outline(deps.novel_name, vol_name, vol_outline or {})
            except Exception:
                pass
        if blocks:
            merged = dict(vol_basic_info or {})
            merged["卷剧情块"] = blocks
            ctx.vol_basic_info = merged
            ctx.vol_data = merged
        yield deps.emit({
            "type": "step_done",
            "step": "volume_outline",
            "message": f"卷纲生成完成：共 {len(blocks)} 个剧情块",
            "ts": _ts(),
        })
    except Exception as ex:
        yield deps.emit({
            "type": "progress",
            "step": "volume_outline",
            "message": f"卷纲生成失败，退回整卷蓝图：{ex}",
            "ts": _ts(),
        })


async def step_block_outline(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
    *,
    node_id: str = "",
) -> AsyncIterator[dict]:
    loop = asyncio.get_event_loop()
    nm = deps.novel_manager
    chapter_number = deps.chapter_number
    vol_name = ctx.vol_name
    vol_data = ctx.vol_data or {}
    vol_basic_info = ctx.vol_basic_info or {}

    async for ev in step_volume_outline_if_needed(deps, ctx):
        yield ev
        if _is_cancel_requested(_deps_cancel_key(deps)):
            return

    volume_outline_data = (nm.get_volume_outlines(deps.novel_name) or {}).get(vol_name) if vol_name else None
    if not (vol_name and not chapter_has_plan_card(deps.sm, chapter_number)):
        yield deps.emit({
            "type": "step_done",
            "step": "block_outline",
            "workflow_node": node_id,
            "message": "章节规划已存在，跳过块纲生成",
            "ts": _ts(),
        })
        return

    block_blueprint = _find_block_blueprint_from_vol_data(
        vol_data, chapter_number, volume_outline_data,
    )
    if not block_blueprint:
        yield deps.emit({
            "type": "progress",
            "step": "block_outline",
            "workflow_node": node_id,
            "message": f"第{chapter_number}章无块蓝图，跳过块纲",
            "ts": _ts(),
        })
        return

    yield deps.emit({
        "type": "progress",
        "step": "block_outline",
        "workflow_node": node_id,
        "message": f"正在为第{chapter_number}章生成章节规划（块纲）...",
        "ts": _ts(),
    })
    try:
        t0 = datetime.now()
        block_result = await loop.run_in_executor(
            None,
            lambda bp=block_blueprint: _locked(
                lambda: generate_block_outline(
                    bp,
                    state_manager=deps.sm,
                    memory_retriever=deps.mr,
                    novel_dir=deps.novel_dir,
                    vol_basic_info=vol_basic_info,
                    novel_config=deps.novel_config,
                    anchor_chapter=chapter_number,
                    persist_artifacts=not getattr(ctx, "dry_run", False),
                ),
                deps.lock,
            ),
        )
        dt = (datetime.now() - t0).total_seconds() * 1000
        if isinstance(block_result, dict) and block_result.get("章节列表"):
            if getattr(ctx, "dry_run", False):
                ctx.virtual_chapter_outline = next(
                    (
                        dict(card)
                        for card in block_result.get("章节列表") or []
                        if isinstance(card, dict)
                        and chapter_num_from_card(card) == chapter_number
                    ),
                    {},
                )
                ctx.generic_outputs[node_id] = json.dumps(
                    block_result, ensure_ascii=False, indent=2,
                )
            else:
                legacy = str((block_blueprint.get("段落") or "") or "")
                deps.sm.save_block_outline(
                    block_result,
                    vol_name=vol_name or "",
                    legacy_hint_key=legacy,
                    anchor_chapter=chapter_number,
                )
                sync_chapter_outlines_from_block(deps.sm, block_result)
        if not getattr(ctx, "dry_run", False):
            append_agent_trace(
                WORKSPACE_ROOT,
                agent="block_outline",
                kind="block_outline",
                novel_name=deps.novel_name,
                chapter_number=chapter_number,
                request={"block_blueprint": block_blueprint},
                response=block_result,
                status="success",
                duration_ms=dt,
            )
        yield deps.emit({
            "type": "step_done",
            "step": "block_outline",
            "workflow_node": node_id,
            "message": "章节规划（块纲）生成完成",
            "ts": _ts(),
        })
    except Exception as ex:
        yield deps.emit({
            "type": "progress",
            "step": "block_outline",
            "workflow_node": node_id,
            "message": f"块纲生成失败，将按块故事写作：{ex}",
            "ts": _ts(),
        })


async def step_input_context(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
    node_type: str,
    *,
    node_id: str = "",
    config: Optional[Dict[str, Any]] = None,
) -> AsyncIterator[dict]:
    _apply_input_node_config(ctx, node_type, config or {})
    labels = {
        "chapter_plan": "已加载章节规划卡",
        "recent_chapters": "已加载近章正文上下文",
        "world_state": "已加载世界状态",
        "user_hint": "已接收用户写作指令",
    }
    yield deps.emit({
        "type": "step_done",
        "step": node_type,
        "workflow_node": node_id,
        "message": labels.get(node_type, "上下文已就绪"),
        "ts": _ts(),
    })


async def step_write(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
    *,
    node_id: str = "",
    node_config: Optional[Dict[str, Any]] = None,
) -> AsyncIterator[dict]:
    loop = asyncio.get_event_loop()
    chapter_number = deps.chapter_number
    novel_name = deps.novel_name
    cancel_key = _deps_cancel_key(deps)
    skip_live_status = bool(getattr(ctx, "dry_run", False))
    ctx.write_pass += 1
    write_pass = ctx.write_pass
    write_label = f"（第{write_pass}次重写）" if write_pass > 1 else ""
    original_content = ctx.original_content if write_pass > 1 else None

    if not skip_live_status:
        _patch_gen_status(
            novel_name,
            write_pass=write_pass,
            streaming_body="",
            current_chapter=chapter_number,
            current_step="write",
        )

    yield deps.emit({
        "type": "progress",
        "step": "write",
        "workflow_node": node_id,
        "message": f"正在写作第{chapter_number}章正文{write_label}...",
        "write_pass": write_pass,
        "ts": _ts(),
    })

    writer_raw_parts: list[str] = []

    try:
        t0 = datetime.now()
        delta_queue: queue.Queue[str] = queue.Queue()

        def _on_writer_delta(delta: str):
            if not delta:
                return
            if _is_cancel_requested(cancel_key):
                from core.deepseek_client import StreamAborted
                raise StreamAborted()
            try:
                piece = str(delta)
                writer_raw_parts.append(piece)
                delta_queue.put_nowait(piece)
            except Exception:
                pass

        write_future = loop.run_in_executor(
            None,
            lambda: _locked(
                lambda: generate_chapter_content(
                    chapter_number,
                    state_manager=deps.sm,
                    file_manager=deps.fm,
                    entity_manager=deps.em,
                    snapshot_manager=deps.snap_m,
                    memory_retriever=deps.mr,
                    novel_dir=deps.novel_dir,
                    novel_config=deps.novel_config,
                    review_comments=ctx.review_comments,
                    original_content=original_content,
                    user_hint=deps.user_hint or ctx.user_hint,
                    on_delta=_on_writer_delta,
                    recent_chapters_count=ctx.recent_chapters_window,
                    llm_overrides=node_config or ctx.active_node_config or None,
                    persist_output=not skip_live_status,
                    chapter_outline_override=ctx.virtual_chapter_outline or None,
                ),
                deps.lock,
            ),
        )
        write_cancelled = False
        while True:
            drained = False
            while True:
                try:
                    piece = delta_queue.get_nowait()
                except queue.Empty:
                    break
                drained = True
                if not _is_cancel_requested(cancel_key):
                    yield deps.emit({
                        "type": "delta",
                        "step": "write",
                        "workflow_node": node_id,
                        "delta": piece,
                        "write_pass": write_pass,
                        "ts": _ts(),
                    }, persist=False)
            if write_future.done():
                break
            if _is_cancel_requested(cancel_key):
                write_cancelled = True
                if not skip_live_status:
                    _patch_gen_status(novel_name, streaming_body="")
                break
            if not drained:
                await asyncio.sleep(0.05)
        try:
            await write_future
        except Exception:
            pass
        if write_cancelled or _is_cancel_requested(cancel_key):
            if skip_live_status:
                yield deps.emit({
                    "type": "progress",
                    "step": "interrupt_stop",
                    "message": "试运行已停止",
                    "ts": _ts(),
                })
            else:
                yield _emit_chapter_cancel(novel_name, chapter_number, deps.novel_manager, deps.lock)
            ctx.done_early = True
            return

        write_result = write_future.result()
        writer_raw_snapshot = "".join(writer_raw_parts)
        streaming_snap = str(get_generation_status(novel_name).get("streaming_body") or "")
        if skip_live_status:
            ctx.chapter_body = resolve_writer_chapter_body(
                parsed_result=write_result if isinstance(write_result, dict) else None,
                writer_raw=writer_raw_snapshot,
            )
        else:
            ctx.chapter_body = _load_body_after_write(
                chapter_number,
                sm=deps.sm,
                fm=deps.fm,
                lock=deps.lock,
                write_result=write_result,
                writer_raw=writer_raw_snapshot,
                streaming_body=streaming_snap,
            )
        if not getattr(ctx, "dry_run", False):
            _locked(
                lambda: deps.novel_manager.mark_chapter_state_pending(
                    novel_name, chapter_number,
                ),
                deps.lock,
            )
        yield deps.emit({
            "type": "step_done",
            "step": "write",
            "workflow_node": node_id,
            "message": f"第{chapter_number}章正文写作完成{write_label}",
            "output_preview": str(ctx.chapter_body or writer_raw_snapshot or streaming_snap or "")[:1200],
            "ts": _ts(),
        })
    except Exception as ex:
        yield deps.emit({
            "type": "error",
            "step": "write",
            "workflow_node": node_id,
            "message": _pipeline_error(ex, step="write"),
            "ts": _ts(),
        })
        ctx.done_early = True


async def step_refine(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
    *,
    node_id: str = "",
    node_config: Optional[Dict[str, Any]] = None,
) -> AsyncIterator[dict]:
    loop = asyncio.get_event_loop()
    chapter_number = deps.chapter_number
    body = str(ctx.chapter_body or "").strip()
    if not body and not getattr(ctx, "dry_run", False):
        body = _locked(lambda: deps.fm.load_final_chapter(chapter_number) or "", deps.lock)
    if not str(body or "").strip():
        yield deps.emit({
            "type": "error",
            "step": "refine",
            "workflow_node": node_id,
            "message": f"第{chapter_number}章暂无正文，无法润色",
            "ts": _ts(),
        })
        ctx.done_early = True
        return

    yield deps.emit({
        "type": "progress",
        "step": "refine",
        "workflow_node": node_id,
        "message": f"正在润色第{chapter_number}章...",
        "ts": _ts(),
    })
    try:
        result = await loop.run_in_executor(
            None,
            lambda: _locked(
                lambda: refine_chapter_content(
                    chapter_number,
                    original_content=body,
                    state_manager=deps.sm,
                    file_manager=deps.fm,
                    memory_retriever=deps.mr,
                    novel_dir=deps.novel_dir,
                    novel_config=deps.novel_config,
                    llm_overrides=node_config or ctx.active_node_config or None,
                    persist_output=not getattr(ctx, "dry_run", False),
                ),
                deps.lock,
            ),
        )
        refined = ""
        if isinstance(result, dict):
            refined = str(
                result.get("润色正文") or result.get("正文") or result.get("body") or ""
            ).strip()
        if refined:
            ctx.chapter_body = refined
            if not getattr(ctx, "dry_run", False):
                _locked(lambda: deps.fm.save_chapter_file(chapter_number, refined, "final"), deps.lock)
                _locked(
                    lambda: deps.novel_manager.mark_chapter_state_pending(
                        deps.novel_name, chapter_number,
                    ),
                    deps.lock,
                )
        yield deps.emit({
            "type": "step_done",
            "step": "refine",
            "workflow_node": node_id,
            "message": "润色完成",
            "ts": _ts(),
        })
    except Exception as ex:
        yield deps.emit({
            "type": "error",
            "step": "refine",
            "workflow_node": node_id,
            "message": _pipeline_error(ex, step="refine"),
            "ts": _ts(),
        })
        ctx.done_early = True


async def step_logic_check(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
    *,
    node_id: str = "",
    node_config: Optional[Dict[str, Any]] = None,
) -> AsyncIterator[dict]:
    loop = asyncio.get_event_loop()
    chapter_number = deps.chapter_number
    body = str(ctx.chapter_body or "").strip()
    if not body and not getattr(ctx, "dry_run", False):
        body = _locked(lambda: deps.fm.load_final_chapter(chapter_number) or "", deps.lock)
        ctx.chapter_body = body
    if not body:
        yield deps.emit({
            "type": "error",
            "step": "quality_check",
            "workflow_node": node_id,
            "message": "本章正文为空，无法执行逻辑检验",
            "ts": _ts(),
        })
        ctx.done_early = True
        return

    yield deps.emit({
        "type": "progress",
        "step": "quality_check",
        "workflow_node": node_id,
        "message": "正在逻辑检验...",
        "ts": _ts(),
    })
    try:
        delta_queue: queue.Queue[str] = queue.Queue()

        def _on_check_delta(delta: str):
            if not delta or _is_cancel_requested(_deps_cancel_key(deps)):
                return
            try:
                delta_queue.put_nowait(str(delta))
            except Exception:
                pass

        qc_mode = CHECK_MODE_VERIFY if ctx.anchor_verify_issues else CHECK_MODE_DISCOVER
        check_future = loop.run_in_executor(
            None,
            lambda: _locked(
                lambda: check_chapter_quality(
                    chapter_number,
                    body,
                    state_manager=deps.sm,
                    file_manager=deps.fm,
                    memory_retriever=deps.mr,
                    novel_dir=deps.novel_dir,
                    check_mode=qc_mode,
                    issues_to_verify=ctx.anchor_verify_issues,
                    on_delta=_on_check_delta,
                    llm_overrides=node_config or ctx.active_node_config or None,
                    persist_result=not getattr(ctx, "dry_run", False),
                    chapter_outline_override=ctx.virtual_chapter_outline or None,
                ),
                deps.lock,
            ),
        )
        while True:
            drained = False
            while True:
                try:
                    piece = delta_queue.get_nowait()
                except queue.Empty:
                    break
                drained = True
                # 二次检查的输出需要落入运行日志，供前端轮询实时重建节点内容。
                yield deps.emit({
                    "type": "delta",
                    "step": "quality_check",
                    "workflow_node": node_id,
                    "delta": piece,
                    "ts": _ts(),
                })
            if check_future.done():
                break
            if _is_cancel_requested(_deps_cancel_key(deps)):
                raise RuntimeError("用户取消")
            if not drained:
                await asyncio.sleep(0.05)
        while True:
            try:
                piece = delta_queue.get_nowait()
            except queue.Empty:
                break
            yield deps.emit({
                "type": "delta",
                "step": "quality_check",
                "workflow_node": node_id,
                "delta": piece,
                "ts": _ts(),
            })
        check_result = check_future.result()
        ctx.check_result = check_result if isinstance(check_result, dict) else {}
        verdict = str(ctx.check_result.get("verdict") or "pass")
        ctx.last_verdict = verdict
        issue_count = len(ctx.check_result.get("问题列表") or [])
        yield deps.emit({
            "type": "step_done",
            "step": "quality_check",
            "workflow_node": node_id,
            "message": f"逻辑检验完成：{verdict}，{issue_count} 个问题",
            "verdict": verdict,
            "ts": _ts(),
        })
    except Exception as ex:
        yield deps.emit({
            "type": "error",
            "step": "quality_check",
            "workflow_node": node_id,
            "message": _pipeline_error(ex, step="quality_check"),
            "ts": _ts(),
        })
        ctx.done_early = True


async def step_state_update(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
    *,
    node_id: str = "",
    node_config: Optional[Dict[str, Any]] = None,
) -> AsyncIterator[dict]:
    loop = asyncio.get_event_loop()
    chapter_number = deps.chapter_number
    body = str(ctx.chapter_body or "").strip()
    dry_run = bool(getattr(ctx, "dry_run", False))
    if not body and not dry_run:
        body = _locked(lambda: deps.fm.load_final_chapter(chapter_number) or "", deps.lock)

    if not str(body or "").strip():
        yield deps.emit({
            "type": "error",
            "step": "chapter",
            "workflow_node": node_id,
            "message": "本章正文为空，已中止状态更新",
            "ts": _ts(),
        })
        ctx.done_early = True
        return

    if not dry_run:
        _locked(lambda: deps.fm.save_chapter_file(chapter_number, body, "final"), deps.lock)
        _locked(
            lambda: deps.novel_manager.mark_chapter_state_pending(
                deps.novel_name, chapter_number,
            ),
            deps.lock,
        )
    if ctx.check_result is not None and not dry_run:
        try:
            _locked(
                lambda: deps.sm.save_chapter_logic_review(chapter_number, ctx.check_result),
                deps.lock,
            )
        except Exception:
            pass

    yield deps.emit({
        "type": "progress",
        "step": "state_update",
        "workflow_node": node_id,
        "message": "正在更新世界状态...",
        "ts": _ts(),
    })
    try:
        state_result = await loop.run_in_executor(
            None,
            lambda: _locked(
                lambda: update_world_state(
                    chapter_number,
                    state_manager=deps.sm,
                    file_manager=deps.fm,
                    memory_retriever=deps.mr,
                    novel_dir=deps.novel_dir,
                    llm_overrides=node_config or ctx.active_node_config or None,
                    chapter_content=body if dry_run else None,
                    persist_result=not dry_run,
                    chapter_outline_override=ctx.virtual_chapter_outline or None,
                ),
                deps.lock,
            ),
        )
        if isinstance(state_result, tuple):
            _, entity_timeline_updates = state_result
            ctx.entity_timeline_updates = entity_timeline_updates or {}
        yield deps.emit({
            "type": "step_done",
            "step": "state_update",
            "workflow_node": node_id,
            "message": "虚拟状态更新完成，差异已保存到运行记录" if dry_run else "世界状态更新完成",
            "ts": _ts(),
        })
    except Exception as ex:
        yield deps.emit({
            "type": "error",
            "step": "state_update",
            "workflow_node": node_id,
            "message": _pipeline_error(ex, step="state_update"),
            "ts": _ts(),
        })
        ctx.done_early = True


async def step_snapshot(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
    *,
    node_id: str = "",
) -> AsyncIterator[dict]:
    chapter_number = deps.chapter_number
    mem_cfg = deps.novel_manager.get_novel_config(deps.novel_name).get("memory_system", {})
    try:
        snapshot_interval = max(1, int(mem_cfg.get("snapshot_interval", 50)))
    except (TypeError, ValueError):
        snapshot_interval = 50
    if deps.snap_m.should_create_snapshot(chapter_number, snapshot_interval):
        try:
            _locked(
                lambda: deps.snap_m.create_milestone_snapshot(
                    chapter_number, deps.sm, deps.fm, deps.em,
                ),
                deps.lock,
            )
            yield deps.emit({
                "type": "progress",
                "step": "snapshot",
                "workflow_node": node_id,
                "message": f"第{chapter_number}章里程碑快照已创建",
                "ts": _ts(),
            })
        except Exception as ex:
            yield deps.emit({
                "type": "progress",
                "step": "snapshot",
                "workflow_node": node_id,
                "message": f"里程碑快照创建失败，章节状态仍会正常完成：{ex}",
                "level": "warning",
                "ts": _ts(),
            })
    else:
        yield deps.emit({
            "type": "step_done",
            "step": "snapshot",
            "workflow_node": node_id,
            "message": "未到快照间隔，已跳过",
            "ts": _ts(),
        })


async def step_gate(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
    *,
    node_id: str = "",
    message: str = "",
) -> AsyncIterator[dict]:
    chapter_number = deps.chapter_number
    body = str(ctx.chapter_body or "").strip()
    if not body and not getattr(ctx, "dry_run", False):
        body = _locked(lambda: deps.fm.load_final_chapter(chapter_number) or "", deps.lock)
    if not str(body or "").strip():
        yield deps.emit({
            "type": "error",
            "step": "write",
            "workflow_node": node_id,
            "message": "AI 写作未产生有效正文，请检查参考内容或重试",
            "ts": _ts(),
        })
        ctx.done_early = True
        return
    ctx.gate_triggered = True
    ctx.done_early = True
    if getattr(ctx, "dry_run", False):
        msg = message or "试运行正文已生成，结果仅保存到运行记录"
    else:
        msg = message or "正文已写入，请编辑后执行检验与状态更新"
    yield deps.emit({
        "type": "done",
        "step": "write_only",
        "workflow_node": node_id,
        "message": msg,
        "chapter_number": chapter_number,
        "ts": _ts(),
    })


async def finalize_chapter(
    deps: ChapterPipelineDeps,
    ctx: ChapterPipelineContext,
) -> AsyncIterator[dict]:
    chapter_number = deps.chapter_number
    novel_name = deps.novel_name
    nm = deps.novel_manager

    if ctx.entity_timeline_updates:
        try:
            _locked(
                lambda: deps.etp.process_timeline_updates(
                    chapter_number, ctx.entity_timeline_updates,
                ),
                deps.lock,
            )
        except Exception as ex:
            yield deps.emit({
                "type": "progress",
                "step": "entity_timeline",
                "message": f"实体时间线更新失败，已保留章节状态并继续完成：{ex}",
                "level": "warning",
                "ts": _ts(),
            })

    novel_config = nm.get_novel_config(novel_name)
    mem_cfg = (
        novel_config.get("memory_system", {})
        if isinstance(novel_config, dict)
        and isinstance(novel_config.get("memory_system", {}), dict)
        else {}
    )
    try:
        archive_interval = max(1, int(mem_cfg.get("archive_interval", 100)))
    except (TypeError, ValueError):
        archive_interval = 100
    try:
        entity_inactive_window = max(
            1,
            int(mem_cfg.get("entity_inactive_window", 100)),
        )
    except (TypeError, ValueError):
        entity_inactive_window = 100
    if chapter_number % archive_interval == 0:
        try:
            _locked(
                lambda: deps.em.archive_inactive_entities(
                    chapter_number, inactive_window=entity_inactive_window,
                ),
                deps.lock,
            )
        except Exception:
            pass

    try:
        _locked(lambda: nm.finalize_chapter_state(novel_name, chapter_number), deps.lock)
    except Exception as ex:
        yield deps.emit({
            "type": "error",
            "step": "state_backup",
            "message": f"状态备份失败，本章仍为待状态更新，不能继续下一章：{ex}",
            "ts": _ts(),
        })
        ctx.done_early = True
        return

    try:
        chapters = nm.list_chapters(novel_name) or []
        finalized_count = len([c for c in chapters if c.get("state_updated", False)])
        nm.update_meta(
            novel_name,
            {"status": "in_progress", "completed_chapters": finalized_count},
        )
    except Exception as ex:
        yield deps.emit({
            "type": "progress",
            "step": "meta_sync",
            "message": f"章节已完成，但书架进度同步失败，可刷新后重试：{ex}",
            "level": "warning",
            "ts": _ts(),
        })
    yield deps.emit({
        "type": "done",
        "step": "chapter",
        "message": f"第{chapter_number}章生成完成",
        "chapter_number": chapter_number,
        "ts": _ts(),
    })
