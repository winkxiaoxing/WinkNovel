"""
质量评估 Agent 接口（原逻辑检查 Agent）
对章节正文做质量把关（通常为 Writer 输出的草稿，不经润色），输出 verdict（pass/polish）和问题列表。
"""

from core.agent_client import get_client
from utils.state_manager import StateManager
from utils.file_manager import FileManager
from utils.validator import parse_logic_check_result
from utils.agent_injection_io import save_and_read_injection_markdown, attach_agent_injection, apply_llm_overrides_to_payload
from typing import Any, Dict, Iterator, List, Optional, Tuple
import json
import os
from datetime import datetime

CHECK_MODE_DISCOVER = "discover"
CHECK_MODE_VERIFY = "verify"


def resolve_issues_to_verify(
    prior_review: Optional[dict],
    verify_issue_indices: Optional[List[int]] = None,
) -> Tuple[str, Optional[List[dict]]]:
    """
    决定本次 LogicCheck 是「首次发现问题」还是「验证已知问题是否已修复」。

    Returns:
        (check_mode, issues_to_verify) — discover 时 issues_to_verify 为 None
    """
    if not prior_review or not isinstance(prior_review, dict):
        return CHECK_MODE_DISCOVER, None
    issues = prior_review.get("问题列表")
    if not isinstance(issues, list) or not issues:
        return CHECK_MODE_DISCOVER, None

    if verify_issue_indices is not None:
        picked = []
        for raw in verify_issue_indices:
            try:
                idx = int(raw)
            except (TypeError, ValueError):
                continue
            if 0 <= idx < len(issues) and isinstance(issues[idx], dict):
                picked.append(issues[idx])
        if picked:
            return CHECK_MODE_VERIFY, picked

    user_map = prior_review.get("issue_user_status")
    if isinstance(user_map, dict):
        open_items = [
            issues[i]
            for i in range(len(issues))
            if user_map.get(str(i), "open") == "open" and isinstance(issues[i], dict)
        ]
        if open_items:
            return CHECK_MODE_VERIFY, open_items

    return CHECK_MODE_VERIFY, [i for i in issues if isinstance(i, dict)]


def _build_quality_check_payload(
    chapter_number: int,
    polished_content: str,
    state_manager: StateManager,
    file_manager: FileManager,
    memory_retriever=None,
    novel_dir: str = None,
    check_mode: str = CHECK_MODE_DISCOVER,
    issues_to_verify: Optional[List[dict]] = None,
    user_hint: str = "",
    persist_injection: bool = True,
    chapter_outline_override: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], str, str]:
    novel_name = os.path.basename(str(novel_dir or "")).strip()
    chapter_outline = (
        dict(chapter_outline_override)
        if isinstance(chapter_outline_override, dict) and chapter_outline_override
        else state_manager.get_chapter_outline(chapter_number)
    )

    if memory_retriever is not None:
        payload = memory_retriever.build_context_for_quality_check(
            chapter_number, chapter_outline, polished_content, file_manager, state_manager,
            read_only=not persist_injection,
        )
    else:
        prev_parts: List[str] = []
        if chapter_number > 1:
            for i in range(max(1, chapter_number - 1), chapter_number):
                c = file_manager.load_chapter_content(i)
                if c and str(c).strip():
                    ol = state_manager.get_chapter_outline(i) or {}
                    cname = str(ol.get("章节名称", "") or "").strip()
                    if cname:
                        prev_parts.append(f"【第{i}章｜{cname}】\n{c}\n")
                    else:
                        prev_parts.append(f"【第{i}章完整内容】\n{c}\n")
        previous_chapters = "\n".join(prev_parts)
        payload = {
            "章节正文": polished_content,
            "前文内容": previous_chapters,
        }

    mode = str(check_mode or CHECK_MODE_DISCOVER).strip().lower()
    verify_list = issues_to_verify if isinstance(issues_to_verify, list) else []
    if mode == CHECK_MODE_VERIFY and verify_list:
        payload["检验模式"] = "验证修复"
        payload["待验证问题"] = verify_list
        mode_label = "验证修复"
    else:
        payload["检验模式"] = "首次检验"
        mode_label = "首次检验"

    hint = str(user_hint or "").strip()
    if hint:
        payload["检验参考"] = hint

    attach_agent_injection(payload, "LogicCheckAgent", chapter_number=chapter_number)
    _, md_text = save_and_read_injection_markdown(
        novel_dir=novel_dir,
        agent_name="LogicCheckAgent",
        payload=payload,
        chapter_number=chapter_number,
        persist=persist_injection,
    )
    payload["novel_name"] = novel_name
    payload["chapter_number"] = chapter_number
    if md_text:
        payload["注入文档内容"] = md_text
    return payload, mode_label, mode


def _finalize_quality_check_result(result: dict) -> dict:
    if "verdict" not in result:
        has_critical = any(
            p.get("严重程度") == "必须修改"
            for p in result.get("问题列表", [])
        )
        result["verdict"] = "polish" if has_critical else "pass"
        result.setdefault("重润色原因", "")
    return result


def iter_check_chapter_quality(
    chapter_number: int,
    polished_content: str,
    state_manager: Optional[StateManager] = None,
    file_manager: Optional[FileManager] = None,
    memory_retriever=None,
    novel_dir: str = None,
    check_mode: str = CHECK_MODE_DISCOVER,
    issues_to_verify: Optional[List[dict]] = None,
    user_hint: str = "",
    llm_overrides: Optional[dict] = None,
) -> Iterator[Dict[str, Any]]:
    """流式质量检验：yield thinking / delta / done 事件。"""
    from utils.state_manager import StateManager as SM
    from utils.file_manager import FileManager as FM
    from core.llm_agent_messages import resolve_agent_messages

    sm = state_manager if state_manager is not None else SM()
    fm = file_manager if file_manager is not None else FM()
    payload, mode_label, _mode = _build_quality_check_payload(
        chapter_number,
        polished_content,
        sm,
        fm,
        memory_retriever=memory_retriever,
        novel_dir=novel_dir,
        check_mode=check_mode,
        issues_to_verify=issues_to_verify,
        user_hint=user_hint,
    )
    apply_llm_overrides_to_payload(payload, llm_overrides)
    yield {
        "type": "thinking",
        "message": f"正在逻辑检验（{mode_label}）…",
        "check_mode": _mode,
    }

    client = get_client(novel_dir)
    user_data = client._payload_to_user_text(payload) if hasattr(client, "_payload_to_user_text") else ""
    messages = resolve_agent_messages(
        "LogicCheckAgent",
        payload,
        novel_dir=novel_dir,
        user_data_fallback=user_data,
    )

    content_parts: List[str] = []
    stream_iter = None
    if llm_overrides and hasattr(client, "call_agent_stream_with_overrides"):
        pending: List[str] = []

        def _on_delta(ch: str) -> None:
            piece = str(ch or "")
            if piece:
                pending.append(piece)

        response = client.call_agent_stream_with_overrides(
            "LogicCheckAgent", payload, on_delta=_on_delta, overrides=llm_overrides,
        )
        if pending:
            for piece in pending:
                content_parts.append(piece)
                yield {"type": "delta", "delta": piece}
        else:
            text = str(response or "")
            if text:
                content_parts.append(text)
                yield {"type": "delta", "delta": text}
    elif hasattr(client, "iter_stream_text_parts"):
        try:
            stream_iter = client.iter_stream_text_parts(messages, agent_name="LogicCheckAgent")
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

        response = client.call_agent_stream("LogicCheckAgent", payload, on_delta=_on_delta)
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
        response = client._finalize_agent_text("".join(content_parts), "").strip()
    else:
        response = "".join(content_parts).strip()

    result = _finalize_quality_check_result(parse_logic_check_result(response))

    logs_dir = fm.logs_dir
    log_file = os.path.join(logs_dir, f"quality_check_{chapter_number}.json")
    with open(log_file, "w", encoding="utf-8") as f:
        json.dump({
            "章节": chapter_number,
            "检查时间": datetime.now().isoformat(),
            "检验模式": payload.get("检验模式"),
            "检查结果": result,
        }, f, ensure_ascii=False, indent=2)

    yield {
        "type": "done",
        "review": result,
        "verdict": str(result.get("verdict") or "pass"),
        "issue_count": len(result.get("问题列表") or []),
    }


def check_chapter_quality(chapter_number: int,
                           polished_content: str,
                           state_manager: Optional[StateManager] = None,
                           file_manager: Optional[FileManager] = None,
                           memory_retriever=None,
                           novel_dir: str = None,
                           check_mode: str = CHECK_MODE_DISCOVER,
                           issues_to_verify: Optional[List[dict]] = None,
                           user_hint: str = "",
                           on_delta=None,
                           llm_overrides: Optional[dict] = None,
                           persist_result: bool = True,
                           chapter_outline_override: Optional[Dict[str, Any]] = None) -> dict:
    """
    对润色后的章节正文做质量评估

    Args:
        chapter_number: 章节号
        polished_content: 待评估的正文内容（多为 Writer 草稿）
        check_mode: discover=首次全面检验；verify=验证待验证问题是否已修复
        issues_to_verify: verify 模式下注入的原始问题列表

    Returns:
        dict: 包含 verdict（pass/polish）、问题列表、重润色原因
    """
    from utils.state_manager import StateManager as SM
    from utils.file_manager import FileManager as FM

    sm = state_manager if state_manager is not None else SM()
    fm = file_manager if file_manager is not None else FM()
    payload, _mode_label, _mode = _build_quality_check_payload(
        chapter_number,
        polished_content,
        sm,
        fm,
        memory_retriever=memory_retriever,
        novel_dir=novel_dir,
        check_mode=check_mode,
        issues_to_verify=issues_to_verify,
        user_hint=user_hint,
        persist_injection=persist_result,
        chapter_outline_override=chapter_outline_override,
    )
    apply_llm_overrides_to_payload(payload, llm_overrides)

    client = get_client(novel_dir)
    if llm_overrides and hasattr(client, "call_agent_stream_with_overrides"):
        response = client.call_agent_stream_with_overrides(
            "LogicCheckAgent", payload, on_delta=on_delta, overrides=llm_overrides,
        )
    else:
        response = client.call_agent_stream("LogicCheckAgent", payload, on_delta=on_delta)
    result = _finalize_quality_check_result(parse_logic_check_result(response))

    if persist_result:
        logs_dir = fm.logs_dir
        log_file = os.path.join(logs_dir, f"quality_check_{chapter_number}.json")
        with open(log_file, "w", encoding="utf-8") as f:
            json.dump({
                "章节": chapter_number,
                "检查时间": datetime.now().isoformat(),
                "检验模式": payload.get("检验模式") if isinstance(payload, dict) else _mode,
                "检查结果": result,
            }, f, ensure_ascii=False, indent=2)

    return result


# 兼容旧调用（task_runner 中原来调用 check_chapter_logic）
def check_chapter_logic(chapter_number: int,
                        state_manager=None,
                        file_manager=None,
                        novel_dir: str = None) -> dict:
    """兼容旧接口，从 final 文件读取内容后调用质量评估"""
    from utils.state_manager import StateManager as SM
    from utils.file_manager import FileManager as FM
    sm = state_manager if state_manager is not None else SM()
    fm = file_manager if file_manager is not None else FM()
    content = fm.load_final_chapter(chapter_number)
    return check_chapter_quality(chapter_number, content, sm, fm, novel_dir=novel_dir)
