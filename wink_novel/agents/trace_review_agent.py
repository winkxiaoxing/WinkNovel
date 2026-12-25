"""状态追踪审阅 Agent：对照正文/规划/追踪记录流式输出审阅报告（不写库）。"""

from __future__ import annotations

import json
import os
from typing import Any, Dict, Iterator, List, Optional, Tuple

from core.agent_client import get_client
from utils.file_manager import FileManager
from utils.state_manager import StateManager


def _load_chapter_plan_card(
    chapter_number: int,
    state_manager: StateManager,
    file_manager: FileManager,
) -> Dict[str, Any]:
    outline = state_manager.get_chapter_outline(chapter_number) or {}
    if outline:
        return outline
    try:
        block_outlines = file_manager.load_block_outlines() or {}
        from utils.chapter_plan_helpers import chapter_num_from_card
        for bo in block_outlines.values():
            if not isinstance(bo, dict):
                continue
            for ch in bo.get("章节列表") or []:
                if isinstance(ch, dict) and chapter_num_from_card(ch) == int(chapter_number):
                    return ch
    except Exception:
        pass
    return {}


def _load_recent_traces(state_manager: StateManager, chapter_number: int, limit: int = 5) -> List[Dict[str, Any]]:
    traces = state_manager.load_state_traces() or []
    if not isinstance(traces, list):
        return []
    rows = [t for t in traces if isinstance(t, dict)]
    rows.sort(key=lambda x: int(x.get("chapter") or 0), reverse=True)
    out = []
    for t in rows:
        ch = int(t.get("chapter") or 0)
        if ch == int(chapter_number):
            continue
        out.append(t)
        if len(out) >= limit:
            break
    return out


def _build_trace_review_payload(
    chapter_number: int,
    chapter_content: str,
    chapter_name: str = "",
    state_manager: Optional[StateManager] = None,
    file_manager: Optional[FileManager] = None,
    novel_dir: str = None,
    user_hint: str = "",
) -> Dict[str, Any]:
    sm = state_manager if state_manager is not None else StateManager()
    fm = file_manager if file_manager is not None else FileManager()
    body = str(chapter_content or "").strip()
    name = str(chapter_name or "").strip()
    if not name:
        ol = sm.get_chapter_outline(chapter_number) or {}
        name = str(ol.get("章节名称") or "").strip()

    current_trace = sm.get_state_trace_by_chapter(chapter_number) or {}
    plan_card = _load_chapter_plan_card(chapter_number, sm, fm)
    recent = _load_recent_traces(sm, chapter_number)

    payload: Dict[str, Any] = {
        "章节号": int(chapter_number),
        "章节名称": name,
        "章节正文": body,
        "本章剧情规划": plan_card,
        "当前章追踪": current_trace,
        "最近追踪": recent,
    }
    hint = str(user_hint or "").strip()
    if hint:
        payload["审阅参考"] = hint

    novel_name = os.path.basename(str(novel_dir or "")).strip()
    if novel_name:
        payload["novel_name"] = novel_name
    payload["chapter_number"] = int(chapter_number)
    return payload


def iter_review_chapter_trace(
    chapter_number: int,
    chapter_content: str,
    chapter_name: str = "",
    state_manager: Optional[StateManager] = None,
    file_manager: Optional[FileManager] = None,
    novel_dir: str = None,
    user_hint: str = "",
) -> Iterator[Dict[str, Any]]:
    """流式追踪审阅：yield thinking / delta / done 事件（不写库）。"""
    from core.llm_agent_messages import resolve_agent_messages

    body = str(chapter_content or "").strip()
    if not body:
        yield {"type": "error", "message": "当前章节暂无正文，无法审阅状态追踪"}
        return

    sm = state_manager if state_manager is not None else StateManager()
    fm = file_manager if file_manager is not None else FileManager()
    payload = _build_trace_review_payload(
        chapter_number,
        body,
        chapter_name=chapter_name,
        state_manager=sm,
        file_manager=fm,
        novel_dir=novel_dir,
        user_hint=user_hint,
    )

    yield {"type": "thinking", "message": "正在审阅本章状态追踪…"}

    client = get_client(novel_dir)
    user_data = client._payload_to_user_text(payload) if hasattr(client, "_payload_to_user_text") else ""
    if not user_data:
        user_data = json.dumps(payload, ensure_ascii=False, indent=2)
    messages = resolve_agent_messages(
        "TraceReviewAgent",
        payload,
        novel_dir=novel_dir,
        user_data_fallback=user_data,
    )

    content_parts: List[str] = []
    stream_iter = None
    if hasattr(client, "iter_stream_text_parts"):
        try:
            stream_iter = client.iter_stream_text_parts(messages, agent_name="TraceReviewAgent")
        except TypeError:
            stream_iter = client.iter_stream_text_parts(messages)
    if stream_iter is not None:
        for piece in stream_iter:
            ch = str((piece or {}).get("content") or "")
            if ch:
                content_parts.append(ch)
                yield {"type": "delta", "delta": ch}
    else:
        pending: List[str] = []

        def _on_delta(ch: str) -> None:
            piece = str(ch or "")
            if piece:
                pending.append(piece)

        response = client.call_agent_stream("TraceReviewAgent", payload, on_delta=_on_delta)
        if pending:
            for piece in pending:
                content_parts.append(piece)
                yield {"type": "delta", "delta": piece}
        else:
            text = str(response or "")
            if text:
                content_parts.append(text)
                yield {"type": "delta", "delta": text}

    if hasattr(client, "_finalize_agent_text"):
        review_text = client._finalize_agent_text("".join(content_parts), "").strip()
    else:
        review_text = "".join(content_parts).strip()

    yield {
        "type": "done",
        "review": review_text,
        "chapter_num": int(chapter_number),
    }
