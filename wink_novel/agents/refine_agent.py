"""
润色 Agent：对已有章节正文做语言润色，不改变剧情事实。
输出保存至 data/chapters/refine/第N章.txt
"""

import json
import os
import re
from typing import Any, Callable, Dict, Optional

from core.agent_client import get_client
from utils.state_manager import StateManager
from utils.file_manager import FileManager
from utils.agent_injection_io import save_and_read_injection_markdown, attach_agent_injection, apply_llm_overrides_to_payload

_state_manager = None
_file_manager = None


def get_state_manager():
    global _state_manager
    if _state_manager is None:
        _state_manager = StateManager()
    return _state_manager


def get_file_manager():
    global _file_manager
    if _file_manager is None:
        _file_manager = FileManager()
    return _file_manager


def _parse_refine_output(raw_response: str) -> Dict[str, Any]:
    """从 RefineAgent 输出中解析润色正文。"""
    text = str(raw_response or "").strip()
    if not text:
        return {"正文": ""}

    code_fence_match = re.search(r"```json\s*([\s\S]*?)\s*```", text)
    json_candidate = code_fence_match.group(1) if code_fence_match else text
    l = json_candidate.find("{")
    r = json_candidate.rfind("}")
    if l >= 0 and r > l:
        try:
            block = json_candidate[l : r + 1]
            try:
                obj = json.loads(block)
            except Exception:
                obj = None
                try:
                    from json_repair import repair_json
                    obj = json.loads(repair_json(block))
                except Exception:
                    pass
            if obj and isinstance(obj, dict):
                body = obj.get("正文", obj.get("正文内容", ""))
                if isinstance(body, str):
                    return {"正文": body}
        except Exception:
            pass

    body_key_pos = text.rfind('"正文"')
    if body_key_pos < 0:
        body_key_pos = text.rfind('"正文内容"')
    if body_key_pos >= 0:
        colon_pos = text.find(":", body_key_pos)
        if colon_pos >= 0:
            start = colon_pos + 1
            i = start
            while i < len(text) and text[i] in " \t\n\r":
                i += 1
            if i < len(text) and text[i] == '"':
                i += 1
                buf = []
                escaped = False
                while i < len(text):
                    ch = text[i]
                    if escaped:
                        buf.append(ch)
                        escaped = False
                    elif ch == "\\":
                        escaped = True
                    elif ch == '"':
                        break
                    else:
                        buf.append(ch)
                    i += 1
                return {"正文": "".join(buf)}

    return {"正文": text}


def refine_chapter_content(
    chapter_number: int,
    original_content: str,
    state_manager: Optional[StateManager] = None,
    file_manager: Optional[FileManager] = None,
    memory_retriever: Optional[Any] = None,
    novel_dir: str = None,
    novel_config: dict = None,
    user_requirements: str = "",
    on_delta: Optional[Callable[[str], None]] = None,
    llm_overrides: Optional[dict] = None,
    persist_output: bool = True,
) -> Dict[str, Any]:
    """
    润色指定章节正文。

    Returns:
        dict: 包含键「正文」
    """
    sm = state_manager if state_manager is not None else get_state_manager()
    fm = file_manager if file_manager is not None else get_file_manager()
    novel_name = os.path.basename(str(novel_dir or "")).strip()

    chapter_outline = sm.get_chapter_outline(chapter_number) or {}
    chapter_name = str(chapter_outline.get("章节名称", "") or "").strip()
    if not chapter_name and novel_dir:
        titles_path = os.path.join(
            str(novel_dir), "data", "chapters", "chapter_titles.json"
        )
        if os.path.isfile(titles_path):
            try:
                with open(titles_path, "r", encoding="utf-8") as f:
                    titles = json.load(f)
                if isinstance(titles, dict):
                    chapter_name = str(
                        titles.get(str(chapter_number), "") or ""
                    ).strip()
            except Exception:
                pass

    configured_style = (
        (novel_config or {}).get("generation", {}).get("writing_style") or "默认"
    )

    user_req = str(user_requirements or "").strip()
    payload = {
        "章节名称": chapter_name,
        "写作风格": str(configured_style),
        "原文": original_content,
    }
    if user_req:
        payload["用户需求"] = user_req

    attach_agent_injection(payload, "RefineAgent", chapter_number=chapter_number)
    apply_llm_overrides_to_payload(payload, llm_overrides)
    _, md_text = save_and_read_injection_markdown(
        novel_dir=novel_dir,
        agent_name="RefineAgent",
        payload=payload,
        chapter_number=chapter_number,
        persist=persist_output,
    )
    payload["novel_name"] = novel_name
    payload["chapter_number"] = chapter_number
    if md_text:
        payload["注入文档内容"] = md_text

    client = get_client(novel_dir)
    try:
        if llm_overrides and hasattr(client, "call_agent_stream_with_overrides"):
            response = client.call_agent_stream_with_overrides(
                "RefineAgent", payload, on_delta=on_delta, overrides=llm_overrides,
            )
        else:
            response = client.call_agent_stream("RefineAgent", payload, on_delta=on_delta)
    except TypeError:
        response = client.call_agent_stream("RefineAgent", payload)

    result = _parse_refine_output(response)
    body = result.get("正文", "")
    if body and persist_output:
        fm.save_refine_chapter(chapter_number, body)
    return result
