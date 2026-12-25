"""
LLM Chat Completions 分层 messages 组装（Writer / 工作流 Agent / 直连端点共用）。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional


def get_injection_parts(payload: Optional[Dict[str, Any]]) -> Optional[Dict[str, str]]:
    """从 payload 读取 injection_parts（兼容 writer_injection_parts）。"""
    if not isinstance(payload, dict):
        return None
    parts = payload.get("injection_parts")
    if isinstance(parts, dict):
        return parts
    legacy = payload.get("writer_injection_parts")
    if isinstance(legacy, dict):
        return legacy
    return None


def injection_parts_nonempty(parts: Optional[Dict[str, str]]) -> bool:
    if not isinstance(parts, dict):
        return False
    for key in ("context_user", "constraints_system", "task_user"):
        if str(parts.get(key) or "").strip():
            return True
    return False


def assemble_layered_llm_messages(
    *,
    system_long: str = "",
    context_user: str = "",
    system_book: str = "",
    system_round: str = "",
    task_user: str = "",
) -> List[Dict[str, str]]:
    """
    标准五段式（按需省略空段）：
    system_long → user context → system_book → system_round → user task
    """
    msgs: List[Dict[str, str]] = []
    if str(system_long or "").strip():
        msgs.append({"role": "system", "content": str(system_long).strip()})
    if str(context_user or "").strip():
        msgs.append({"role": "user", "content": str(context_user).strip()})
    if str(system_book or "").strip():
        msgs.append({"role": "system", "content": str(system_book).strip()})
    if str(system_round or "").strip():
        msgs.append({"role": "system", "content": str(system_round).strip()})
    if str(task_user or "").strip():
        msgs.append({"role": "user", "content": str(task_user).strip()})
    return msgs


def assemble_from_injection_parts(
    system_long: str,
    system_book: str,
    parts: Dict[str, str],
) -> List[Dict[str, str]]:
    """工作流 Agent：exec/hard 在外部加载，parts 提供 user/system 三段正文。"""
    return assemble_layered_llm_messages(
        system_long=system_long,
        context_user=str((parts or {}).get("context_user") or ""),
        system_book=system_book,
        system_round=str((parts or {}).get("constraints_system") or ""),
        task_user=str((parts or {}).get("task_user") or ""),
    )


def layered_messages_to_coze_text(messages: List[Dict[str, str]]) -> str:
    """Coze 单条 user 回退：保留分层标记。"""
    blocks: List[str] = []
    for i, msg in enumerate(messages or []):
        if not isinstance(msg, dict):
            continue
        role = str(msg.get("role") or "user").strip().upper()
        content = str(msg.get("content") or "").strip()
        if not content:
            continue
        blocks.append(f"=== [{role} #{i + 1}] ===\n{content}")
    return "\n\n".join(blocks).strip()


def build_markdown_from_injection_parts(
    parts: Dict[str, str],
    *,
    layer_note: str = "",
) -> str:
    """落盘：按 API 发送顺序拼接各段。"""
    chunks: List[str] = []
    if layer_note.strip():
        chunks.append(layer_note.strip())
    for key in ("context_user", "constraints_system", "task_user"):
        text = str((parts or {}).get(key) or "").strip()
        if text:
            chunks.append(text)
    body = "\n\n---\n\n".join(chunks).strip()
    return (body + "\n") if body else ""
