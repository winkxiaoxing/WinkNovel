"""
直连 LLM 端点（问卷脑洞 / 大纲共创 / 续写大纲）的分层 messages 组装。
"""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from utils.llm_message_assembly import assemble_layered_llm_messages


def json_context(data: Any) -> str:
    """将上下文 dict 序列化为 user 段正文。"""
    if data is None:
        return ""
    if isinstance(data, str):
        return data.strip()
    try:
        return json.dumps(data, ensure_ascii=False)
    except Exception:
        return str(data)


def build_direct_llm_messages(
    *,
    system_skill: str,
    context_data: Any = None,
    format_rules: str = "",
    user_task: str = "",
) -> List[Dict[str, str]]:
    """
    直连端点标准四层：
    system1=skill → user1=上下文 JSON → system2=格式/约束 → user2=用户本轮输入
    """
    return assemble_layered_llm_messages(
        system_long=str(system_skill or "").strip(),
        context_user=json_context(context_data),
        system_round=str(format_rules or "").strip(),
        task_user=str(user_task or "").strip(),
    )


def build_continue_outline_messages(
    system_skill: str,
    user_payload: Dict[str, Any],
) -> List[Dict[str, str]]:
    """续写大纲直连端点：上下文 / Schema / 用户输入 分层。"""
    payload = dict(user_payload or {})
    format_keys = ("Schema模板", "JSON字段要求", "禁用同义字段", "任务")
    task_keys = ("用户本轮输入", "补充说明", "本轮用户消息", "用户大纲原文")
    ctx = {
        k: v for k, v in payload.items()
        if k not in format_keys and k not in task_keys
    }
    fmt = {k: payload[k] for k in format_keys if k in payload and payload[k] not in (None, "", [], {})}
    task = {k: payload[k] for k in task_keys if k in payload and payload[k] not in (None, "", [], {})}
    fmt_text = json_context(fmt) if fmt else ""
    if fmt_text:
        fmt_text = "【Schema 与任务约束】\n" + fmt_text
    task_text = json_context(task) if task else ""
    return build_direct_llm_messages(
        system_skill=system_skill,
        context_data=ctx,
        format_rules=fmt_text,
        user_task=task_text,
    )


def split_payload_for_direct(
    payload: Dict[str, Any],
    *,
    context_keys: List[str],
    format_keys: Optional[List[str]] = None,
    task_keys: List[str],
    format_rules_prefix: str = "【输出格式与字段约束】",
) -> tuple[Dict[str, Any], str, str]:
    """从平铺 payload 拆出 context / format_rules / user_task 三段。"""
    ctx: Dict[str, Any] = {}
    fmt: Dict[str, Any] = {}
    task: Dict[str, Any] = {}
    format_keys = list(format_keys or ["JSON字段要求", "Schema模板", "禁用同义字段"])
    for key, val in (payload or {}).items():
        if key in task_keys:
            task[key] = val
        elif key in format_keys:
            fmt[key] = val
        elif key in context_keys or (
            key not in task_keys and key not in format_keys
        ):
            ctx[key] = val
    fmt_text = ""
    if fmt:
        fmt_text = format_rules_prefix + "\n" + json_context(fmt)
    task_text = json_context(task) if task else ""
    return ctx, fmt_text, task_text
