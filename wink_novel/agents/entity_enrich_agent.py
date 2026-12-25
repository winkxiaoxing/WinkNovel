"""实体补全分析 Agent：对照出场章及前 N 章正文流式输出字段建议（不写库）。"""

from __future__ import annotations

import json
from typing import Any, Dict, Iterator, List, Optional

from core.agent_client import get_client


def _build_entity_enrich_payload(
    entity_card: Dict[str, Any],
    chapter_context: Dict[str, Any],
    entity_type: str = "characters",
    user_hint: str = "",
) -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "实体类型": str(entity_type or "characters"),
        "实体卡片": entity_card if isinstance(entity_card, dict) else {},
        "实体章节上下文": chapter_context if isinstance(chapter_context, dict) else {},
    }
    hint = str(user_hint or "").strip()
    if hint:
        payload["补全参考"] = hint
    return payload


def iter_enrich_entity_card(
    entity_card: Dict[str, Any],
    chapter_context: Dict[str, Any],
    *,
    entity_type: str = "characters",
    novel_dir: str = None,
    user_hint: str = "",
) -> Iterator[Dict[str, Any]]:
    """流式实体补全分析：yield thinking / delta / done（不写库）。"""
    from core.llm_agent_messages import resolve_agent_messages

    eid = str(entity_card.get("entity_id") or entity_card.get("id") or "").strip() if isinstance(entity_card, dict) else ""
    if not eid:
        yield {"type": "error", "message": "缺少有效实体卡片"}
        return

    chapters = (chapter_context or {}).get("章节正文") or []
    if not chapters:
        yield {"type": "error", "message": "实体尚无可用出场章节正文，无法分析补全"}
        return

    payload = _build_entity_enrich_payload(
        entity_card,
        chapter_context,
        entity_type=entity_type,
        user_hint=user_hint,
    )

    yield {"type": "thinking", "message": "正在分析实体字段补全…"}

    client = get_client(novel_dir)
    user_data = client._payload_to_user_text(payload) if hasattr(client, "_payload_to_user_text") else ""
    if not user_data:
        user_data = json.dumps(payload, ensure_ascii=False, indent=2)
    messages = resolve_agent_messages(
        "EntityEnrichAgent",
        payload,
        novel_dir=novel_dir,
        user_data_fallback=user_data,
    )

    content_parts: List[str] = []
    stream_iter = None
    if hasattr(client, "iter_stream_text_parts"):
        try:
            stream_iter = client.iter_stream_text_parts(messages, agent_name="EntityEnrichAgent")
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

        response = client.call_agent_stream("EntityEnrichAgent", payload, on_delta=_on_delta)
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

    yield {"type": "done", "review": review_text}
