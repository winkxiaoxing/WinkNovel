"""
写作Agent接口

WriterAgent 优先承接块纲「本章章节卡」；若无章节卡则回退到 VolumeOutline 块故事。
每轮输出：正文（不再输出后续规划）。
"""

import json
import os
import re
from core.agent_client import get_client
from utils.chapter_word_count import chapter_word_count_for_writer
from utils.state_manager import StateManager
from utils.file_manager import FileManager
from utils.validator import parse_draft_chapter_result
from utils.memory_retriever import slim_outline_for_agents, resolve_volume_block_story_for_chapter
from utils.agent_injection_io import save_and_read_injection_markdown, attach_agent_injection, apply_llm_overrides_to_payload
from typing import Dict, Any, Optional, Callable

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


def _decode_json_string_body(raw: str) -> str:
    """从流式/破损 JSON 的 `"正文":"..."` 片段提取字符串值。"""
    key_idx = raw.rfind('"正文"')
    if key_idx < 0:
        key_idx = raw.rfind('"正文内容"')
    if key_idx < 0:
        return ""
    colon_idx = raw.find(":", key_idx)
    if colon_idx < 0:
        return ""
    first_quote = raw.find('"', colon_idx + 1)
    if first_quote < 0:
        return ""
    i = first_quote + 1
    escaped = False
    buf = []
    while i < len(raw):
        ch = raw[i]
        if escaped:
            if ch == "n":
                buf.append("\n")
            elif ch == "r":
                buf.append("\r")
            elif ch == "t":
                buf.append("\t")
            elif ch in ('"', "\\"):
                buf.append(ch)
            elif ch == "u" and i + 4 < len(raw):
                hex_part = raw[i + 1 : i + 5]
                if re.fullmatch(r"[0-9a-fA-F]{4}", hex_part):
                    buf.append(chr(int(hex_part, 16)))
                    i += 4
                else:
                    buf.append(ch)
            else:
                buf.append(ch)
            escaped = False
            i += 1
            continue
        if ch == "\\":
            escaped = True
            i += 1
            continue
        if ch == '"':
            break
        buf.append(ch)
        i += 1
    return "".join(buf)


def _markdown_fallback_body(text: str) -> str:
    """
    模型未按 JSON 输出、直接写 Markdown 正文时的兜底。
    常见形态：`# 第N章 标题\\n\\n正文...`
    """
    text = str(text or "").strip()
    if len(text) < 30:
        return ""
    head = text.lstrip()
    if head.startswith("{") or head.startswith("```json") or '"正文"' in text:
        return ""
    lines = text.split("\n", 1)
    first = lines[0].strip()
    if first.startswith("#"):
        body = lines[1].strip() if len(lines) > 1 else ""
        return body if len(body) >= 20 else ""
    if "{" not in text[:400]:
        return text
    return ""


def _title_from_markdown(text: str) -> str:
    for line in str(text or "").splitlines():
        line = line.strip()
        if not line.startswith("#"):
            continue
        title = line.lstrip("#").strip()
        m = re.match(r"第\d+章\s*(.+)", title)
        return (m.group(1) if m else title)[:20].strip()
    return ""


def _normalize_body_display(text: str) -> str:
    """流式 JSON 片段里未解码的字面量 \\n 等转为真实空白符。"""
    s = str(text or "")
    if not s or ("\\n" not in s and "\\r" not in s and "\\t" not in s):
        return s
    return s.replace("\\n", "\n").replace("\\r", "\r").replace("\\t", "\t")


def extract_writer_body_from_raw(raw_response: str) -> str:
    """从 Writer 原始流式/完整输出中提取正文（JSON 优先，Markdown 兜底）。"""
    parsed = _parse_writer_output(raw_response)
    body = str(parsed.get("正文") or "").strip()
    if body:
        return _normalize_body_display(body)
    partial = _decode_json_string_body(str(raw_response or ""))
    if partial.strip():
        return _normalize_body_display(partial)
    return _normalize_body_display(_markdown_fallback_body(str(raw_response or "")))


def resolve_writer_chapter_body(
    *,
    draft_body: str = "",
    parsed_result: Optional[Dict[str, Any]] = None,
    writer_raw: str = "",
    streaming_body: str = "",
    final_body: str = "",
) -> str:
    """
    写作完成后统一解析正文：draft → 解析结果 → 流式原文 → 进度快照 → 终稿。
    用于避免「界面有字、draft 为空」导致状态更新失败。
    """
    body = str(draft_body or "").strip()
    if body:
        return body
    if isinstance(parsed_result, dict):
        body = str(parsed_result.get("正文") or "").strip()
        if body:
            return body
    body = extract_writer_body_from_raw(str(writer_raw or "")).strip()
    if body:
        return body
    body = str(streaming_body or "").strip()
    if body:
        return body
    return str(final_body or "").strip()


def _parse_writer_output(raw_response: str) -> Dict[str, Any]:
    """
    从 Writer 输出中解析正文。

    Writer 输出格式：
    {
      "章节名称": "...",
      "正文": "..."
    }

    兼容旧格式：正常解析正文。
    """
    text = str(raw_response or '').strip()
    if not text:
        return {}

    # 尝试从 JSON 中提取
    code_fence_match = re.search(r'```json\s*([\s\S]*?)\s*```', text)
    json_candidate = code_fence_match.group(1) if code_fence_match else text
    l = json_candidate.find('{')
    r = json_candidate.rfind('}')
    if l >= 0 and r > l:
        try:
            block = json_candidate[l:r + 1]
            # 尝试 json_repair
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
                # 提取正文
                body = obj.get("正文", obj.get("正文内容", ""))
                if isinstance(body, str) and body.strip():
                    pass
                else:
                    body = ""

                chapter_name = obj.get("章节名称", obj.get("章节名", ""))
                return {
                    "章节名称": chapter_name,
                    "正文": body,
                }
        except Exception:
            pass

    # 回退：从 "正文" 键值对中手动提取
    title_match = re.search(r'["""]章节名称["""]\s*:\s*["""]([^"""]{1,20})["""]', text)
    title = title_match.group(1) if title_match else ""

    # 提取正文：找 "正文" 或 "正文内容" 键，匹配到配对的引号
    body_lines = []
    brace_depth = 0
    quote_depth = 0
    escaped = False

    # 简单策略：找最后一个 "正文" 之后的内容直到 JSON 结束
    body_key_pos = text.rfind('"正文"')
    if body_key_pos < 0:
        body_key_pos = text.rfind('"正文内容"')
    if body_key_pos >= 0:
        colon_pos = text.find(':', body_key_pos)
        if colon_pos >= 0:
            start = colon_pos + 1
            # 跳过空白和引号
            i = start
            while i < len(text) and text[i] in ' \t\n\r':
                i += 1
            if i < len(text) and text[i] == '"':
                # 找到了引号包围的字符串
                i += 1  # 跳过开始的引号
                buf = []
                while i < len(text):
                    ch = text[i]
                    if escaped:
                        buf.append('\\')
                        buf.append(ch)
                        escaped = False
                    elif ch == '\\':
                        escaped = True
                    elif ch == '"':
                        break
                    else:
                        buf.append(ch)
                    i += 1
                body = ''.join(buf)
            else:
                body = text[start:].strip()
        else:
            body = ""
    else:
        body = ""

    if not str(body).strip():
        body = _markdown_fallback_body(text)
        if body and not title:
            title = _title_from_markdown(text)

    return {
        "章节名称": title,
        "正文": body,
    }


def generate_chapter_content(chapter_number: int,
                              writing_style: str = "默认",
                              state_manager: Optional[StateManager] = None,
                              file_manager: Optional[FileManager] = None,
                              entity_manager: Optional['EntityManager'] = None,
                              snapshot_manager: Optional['SnapshotManager'] = None,
                              memory_retriever: Optional['MemoryRetriever'] = None,
                              novel_dir: str = None,
                              novel_config: dict = None,
                              review_comments: Optional[list] = None,
                              original_content: Optional[str] = None,
                              user_hint: Optional[str] = None,
                              on_delta: Optional[Callable[[str], None]] = None,
                              recent_chapters_count: int = 3,
                              llm_overrides: Optional[dict] = None,
                              persist_output: bool = True,
                              chapter_outline_override: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """
    生成章节内容。

    Args:
        original_content: 重写时的原始问题正文（与审稿意见一起注入）

    Returns:
        chapter_content_dict - 包含章节名称和正文
    """
    sm = state_manager if state_manager is not None else get_state_manager()
    fm = file_manager if file_manager is not None else get_file_manager()
    novel_name = os.path.basename(str(novel_dir or "")).strip()

    world_state = sm.load_world_state()

    # 从 world_state 获取块故事（优先读取 volume_outlines.json）
    block_story = _get_block_story_for_chapter(chapter_number, world_state, state_manager=sm)

    word_count_cfg = (novel_config or {}).get("generation", {}).get("chapter_word_count", {})
    word_count = chapter_word_count_for_writer(word_count_cfg)

    if entity_manager and snapshot_manager and memory_retriever:
        payload = memory_retriever.build_context_for_writing(
            chapter_number, block_story, world_state, sm, fm,
            review_comments=review_comments,
            original_content=original_content,
            user_hint=user_hint,
            read_only=not persist_output,
            chapter_card_override=chapter_outline_override,
        )
    else:
        if chapter_number == 1:
            previous_chapters = ""
        else:
            previous_chapters = fm.get_recent_final_chapters(
                chapter_number, count=max(1, min(10, int(recent_chapters_count or 3))), state_manager=sm
            )

        full_outline = world_state["大纲"]
        payload = {
            "目标章节号": chapter_number,
            "大纲": slim_outline_for_agents(full_outline),
            "块故事": block_story,
            "当前剧情": world_state["当前剧情"],
            "前文内容": previous_chapters,
        }
        if review_comments:
            payload["审稿意见"] = review_comments
        if original_content:
            payload["问题正文"] = original_content
        hint = str(user_hint or "").strip()
        if hint:
            payload["用户剧情参考"] = hint

    configured_style = (
        (novel_config or {}).get("generation", {}).get("writing_style")
        or writing_style
        or "默认"
    )
    payload["写作风格"] = str(configured_style)
    payload["字数要求"] = word_count

    attach_agent_injection(payload, "WriterAgent", chapter_number=chapter_number)
    apply_llm_overrides_to_payload(payload, llm_overrides)
    _, md_text = save_and_read_injection_markdown(
        novel_dir=novel_dir,
        agent_name="WriterAgent",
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
                "WriterAgent", payload, on_delta=on_delta, overrides=llm_overrides,
            )
        else:
            response = client.call_agent_stream("WriterAgent", payload, on_delta=on_delta)
    except TypeError:
        response = client.call_agent_stream("WriterAgent", payload)

    # 解析输出（流式展示能解析但终态 JSON 破损时，用原文多层兜底）
    chapter_content = _parse_writer_output(response)
    body = str(chapter_content.get("正文") or "").strip()
    if not body:
        body = extract_writer_body_from_raw(response).strip()
        if body:
            chapter_content["正文"] = body

    title = chapter_content.get("章节名称") or chapter_content.get("章节名")
    if title:
        if persist_output:
            sm.merge_chapter_title_from_writer(chapter_number, str(title).strip())
    elif body:
        md_title = _title_from_markdown(response)
        if md_title:
            chapter_content["章节名称"] = md_title
            if persist_output:
                sm.merge_chapter_title_from_writer(chapter_number, md_title)

    if persist_output:
        fm.save_chapter_file(chapter_number, body, "final")

    return chapter_content


def _get_block_story_for_chapter(chapter_number: int, world_state: Dict[str, Any], state_manager=None) -> Dict[str, Any]:
    """从卷剧情块定位本章块故事；逻辑集中在 ``memory_retriever.resolve_volume_block_story_for_chapter``。"""
    return resolve_volume_block_story_for_chapter(
        chapter_number, world_state, state_manager=state_manager
    )
