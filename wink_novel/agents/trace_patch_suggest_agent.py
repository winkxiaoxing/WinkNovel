"""状态追踪补录建议 Agent：对照正文/规划/追踪记录流式输出结构化补录建议（不写库）。

与 TraceReviewAgent 的区别：
- TraceReviewAgent 输出长篇 Markdown 审阅报告，供作者人工判断
- TracePatchSuggestAgent 输出简短摘要 + 结构化 trace_suggestions JSON 数组，可被系统直接 apply
"""

from __future__ import annotations

import json
import os
import re
from typing import Any, Dict, Iterator, List, Optional

from core.agent_client import get_client
from utils.file_manager import FileManager
from utils.state_manager import StateManager


_TRACE_PATCH_BLOCK_RE = re.compile(
    r"```(?:trace-patch-suggestions|json)\s*\n(.*?)\n```",
    re.DOTALL | re.IGNORECASE,
)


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


def _build_payload(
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
        payload["补录参考"] = hint

    novel_name = os.path.basename(str(novel_dir or "")).strip()
    if novel_name:
        payload["novel_name"] = novel_name
    payload["chapter_number"] = int(chapter_number)
    return payload


def _extract_suggestions(text: str) -> List[Dict[str, Any]]:
    """从 Agent 输出中解析 trace-patch-suggestions JSON 块。"""
    raw = str(text or "")
    candidates: List[str] = []
    for m in _TRACE_PATCH_BLOCK_RE.finditer(raw):
        candidates.append(m.group(1).strip())
    # 兜底：尝试取最后一个 { 到末尾
    if not candidates and "{" in raw:
        candidates.append(raw[raw.find("{"):])

    for blob in candidates:
        try:
            parsed = json.loads(blob)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict):
            suggestions = parsed.get("trace_suggestions")
            if isinstance(suggestions, list):
                return [s for s in suggestions if isinstance(s, dict)]
        if isinstance(parsed, list):
            return [s for s in parsed if isinstance(s, dict)]
    return []


def iter_suggest_chapter_trace_patch(
    chapter_number: int,
    chapter_content: str,
    chapter_name: str = "",
    state_manager: Optional[StateManager] = None,
    file_manager: Optional[FileManager] = None,
    novel_dir: str = None,
    user_hint: str = "",
) -> Iterator[Dict[str, Any]]:
    """流式追踪补录建议：yield thinking / delta / done 事件。

    done 事件包含：
    - review: 完整 Markdown + JSON 原文
    - trace_suggestions: 解析出的结构化建议数组
    - chapter_num: 章节号
    """
    from core.llm_agent_messages import resolve_agent_messages

    body = str(chapter_content or "").strip()
    if not body:
        yield {"type": "error", "message": "当前章节暂无正文，无法生成补录建议"}
        return

    sm = state_manager if state_manager is not None else StateManager()
    fm = file_manager if file_manager is not None else FileManager()
    payload = _build_payload(
        chapter_number,
        body,
        chapter_name=chapter_name,
        state_manager=sm,
        file_manager=fm,
        novel_dir=novel_dir,
        user_hint=user_hint,
    )

    yield {"type": "thinking", "message": "正在对照正文生成补录建议…"}

    client = get_client(novel_dir)
    user_data = client._payload_to_user_text(payload) if hasattr(client, "_payload_to_user_text") else ""
    if not user_data:
        user_data = json.dumps(payload, ensure_ascii=False, indent=2)
    messages = resolve_agent_messages(
        "TracePatchSuggestAgent",
        payload,
        novel_dir=novel_dir,
        user_data_fallback=user_data,
    )

    content_parts: List[str] = []
    stream_iter = None
    if hasattr(client, "iter_stream_text_parts"):
        try:
            stream_iter = client.iter_stream_text_parts(messages, agent_name="TracePatchSuggestAgent")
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

        response = client.call_agent_stream("TracePatchSuggestAgent", payload, on_delta=_on_delta)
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

    suggestions = _extract_suggestions(review_text)

    yield {
        "type": "done",
        "review": review_text,
        "trace_suggestions": suggestions,
        "chapter_num": int(chapter_number),
    }
