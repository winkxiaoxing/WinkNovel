"""
各 Agent / 直连端点的 Chat Completions messages 解析。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from core.agent_prompt_loader import (
    load_system_prompt,
    load_writer_prompts,
    load_volume_outline_prompts,
    load_block_outline_prompts,
    load_logic_check_prompts,
    load_state_update_prompts,
    load_trace_review_prompts,
    load_trace_patch_suggest_prompts,
    load_entity_enrich_prompts,
    load_refine_prompts,
)
from utils.llm_message_assembly import (
    assemble_from_injection_parts,
    assemble_layered_llm_messages,
    get_injection_parts,
    injection_parts_nonempty,
    layered_messages_to_coze_text,
)

_LAYERED_EXEC_AGENTS = frozenset(
    {
        "VolumeOutlineAgent",
        "BlockOutlineAgent",
        "LogicCheckAgent",
        "StateUpdateAgent",
        "TraceReviewAgent",
        "TracePatchSuggestAgent",
        "EntityEnrichAgent",
    }
)

_PROMPT_LOADERS = {
    "VolumeOutlineAgent": load_volume_outline_prompts,
    "BlockOutlineAgent": load_block_outline_prompts,
    "LogicCheckAgent": load_logic_check_prompts,
    "StateUpdateAgent": load_state_update_prompts,
    "TraceReviewAgent": load_trace_review_prompts,
    "TracePatchSuggestAgent": load_trace_patch_suggest_prompts,
    "EntityEnrichAgent": load_entity_enrich_prompts,
}


def resolve_agent_messages(
    agent_name: str,
    payload: Optional[Dict[str, Any]],
    *,
    novel_dir: Optional[str] = None,
    user_data_fallback: str = "",
) -> List[Dict[str, str]]:
    """根据 agent_name 与 payload.injection_parts 组装 messages；无 parts 时回退旧结构。"""
    parts = get_injection_parts(payload or {})
    if injection_parts_nonempty(parts):
        assert parts is not None
        if agent_name == "WriterAgent":
            book_rules, exec_guide = load_writer_prompts(novel_dir=novel_dir)
            return assemble_from_injection_parts(exec_guide, book_rules, parts)
        if agent_name == "RefineAgent":
            hard_rules, exec_guide = load_refine_prompts(novel_dir=novel_dir)
            return assemble_from_injection_parts(hard_rules, exec_guide, parts)
        if agent_name == "OutlineAgent":
            system = load_system_prompt(agent_name)
            return assemble_layered_llm_messages(
                system_long=system,
                context_user=str(parts.get("context_user") or ""),
                task_user=str(parts.get("task_user") or ""),
            )
        if agent_name in _LAYERED_EXEC_AGENTS:
            hard_rules, exec_guide = _PROMPT_LOADERS[agent_name]()
            return assemble_from_injection_parts(exec_guide, hard_rules, parts)

    if isinstance(payload, dict):
        explicit_messages = payload.get("messages")
        if isinstance(explicit_messages, list):
            cleaned: List[Dict[str, str]] = []
            for message in explicit_messages:
                if not isinstance(message, dict):
                    continue
                role = str(message.get("role") or "").strip()
                content = str(message.get("content") or "").strip()
                if role in {"system", "user", "assistant"} and content:
                    cleaned.append({"role": role, "content": content})
            if cleaned:
                return cleaned

    user_data = str(user_data_fallback or "").strip()
    if not user_data and isinstance(payload, dict):
        injected = payload.get("注入文档内容")
        if isinstance(injected, str) and injected.strip():
            user_data = injected.strip()

    if agent_name == "WriterAgent":
        book_rules, exec_guide = load_writer_prompts(novel_dir=novel_dir)
        return assemble_layered_llm_messages(
            system_long=exec_guide,
            system_book=book_rules,
            context_user=user_data,
        )
    if agent_name == "RefineAgent":
        hard_rules, _ = load_refine_prompts(novel_dir=novel_dir)
        return assemble_layered_llm_messages(system_long=hard_rules, context_user=user_data)
    if agent_name in _LAYERED_EXEC_AGENTS:
        hard_rules, exec_guide = _PROMPT_LOADERS[agent_name]()
        return assemble_layered_llm_messages(
            system_long=exec_guide,
            system_book=hard_rules,
            context_user=user_data,
        )
    system = load_system_prompt(agent_name)
    return assemble_layered_llm_messages(system_long=system, context_user=user_data)


def resolve_coze_user_content(
    agent_name: str,
    payload: Optional[Dict[str, Any]],
    *,
    novel_dir: Optional[str] = None,
) -> str:
    user_fb = ""
    if isinstance(payload, dict):
        injected = payload.get("注入文档内容")
        if isinstance(injected, str):
            user_fb = injected
    if injection_parts_nonempty(get_injection_parts(payload or {})):
        msgs = resolve_agent_messages(
            agent_name, payload, novel_dir=novel_dir, user_data_fallback=user_fb,
        )
        return layered_messages_to_coze_text(msgs)
    if isinstance(payload, dict) and isinstance(payload.get("messages"), list):
        msgs = resolve_agent_messages(
            agent_name, payload, novel_dir=novel_dir, user_data_fallback=user_fb,
        )
        if msgs:
            return layered_messages_to_coze_text(msgs)
    if user_fb.strip():
        return user_fb.strip()
    import json
    return json.dumps(payload or {}, ensure_ascii=False)
