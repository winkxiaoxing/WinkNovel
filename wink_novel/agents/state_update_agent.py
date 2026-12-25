"""
状态更新Agent接口
"""

import json
import os
import re
from datetime import datetime
from core.agent_client import get_client
from utils.state_manager import StateManager
from utils.file_manager import FileManager
from utils.validator import parse_state_update_result
from utils.agent_injection_io import save_and_read_injection_markdown, attach_agent_injection, apply_llm_overrides_to_payload
from typing import Dict, Any, Optional, Iterator, List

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

def _build_state_update_payload(
    chapter_number: int,
    *,
    state_manager: StateManager,
    file_manager: FileManager,
    memory_retriever=None,
    novel_dir: str = None,
    user_hint: str = "",
    chapter_content: Optional[str] = None,
    persist_injection: bool = True,
    chapter_outline_override: Optional[Dict[str, Any]] = None,
) -> tuple[Dict[str, Any], Dict[str, Any]]:
    sm = state_manager
    fm = file_manager
    novel_name = os.path.basename(str(novel_dir or "")).strip()
    content = (
        str(chapter_content)
        if chapter_content is not None
        else sm.get_chapter(chapter_number, fm)
    )
    chapter_outline = (
        dict(chapter_outline_override)
        if isinstance(chapter_outline_override, dict) and chapter_outline_override
        else (sm.get_chapter_outline(chapter_number) or {})
    )

    if memory_retriever is not None:
        payload = memory_retriever.build_context_for_state_update(
            chapter_number, chapter_outline, content, fm, sm,
            read_only=not persist_injection,
        )
    else:
        payload = {"章节内容": content}

    hint = str(user_hint or "").strip()
    if hint:
        payload["更新参考"] = hint

    attach_agent_injection(payload, "StateUpdateAgent", chapter_number=chapter_number)
    _, md_text = save_and_read_injection_markdown(
        novel_dir=novel_dir,
        agent_name="StateUpdateAgent",
        payload=payload,
        chapter_number=chapter_number,
        persist=persist_injection,
    )
    payload["novel_name"] = novel_name
    payload["chapter_number"] = chapter_number
    if md_text:
        payload["注入文档内容"] = md_text
    return payload, chapter_outline


def _finalize_state_update_result(result: Dict[str, Any], chapter_outline: Dict[str, Any]) -> Dict[str, Any]:
    _merge_new_entities_from_chapter_outline(result, chapter_outline)
    result.setdefault("本章伏笔操作", result.get("本章伏笔操作", []))
    plot_data = result.get("当前剧情") if isinstance(result.get("当前剧情"), dict) else {}
    if not plot_data and isinstance(result, dict):
        plot_data = result
    if isinstance(plot_data, dict) and not plot_data.get("活跃剧情弧"):
        plot_data["活跃剧情弧"] = _build_active_arcs_from_chapter_outline(chapter_outline)
    if isinstance(plot_data, dict):
        result["当前剧情"] = plot_data
    return result


def _apply_state_update_result(
    chapter_number: int,
    result: Dict[str, Any],
    chapter_outline: Dict[str, Any],
    *,
    state_manager: StateManager,
    file_manager: FileManager,
) -> tuple:
    sm = state_manager
    fm = file_manager
    result = _finalize_state_update_result(result, chapter_outline)
    plot_data = result.get("当前剧情") if isinstance(result.get("当前剧情"), dict) else {}
    sm.update_current_plot(plot_data)
    sm.save_next_chapter_ref(result.get("本章开篇参考", {}))
    sm.append_state_trace(_build_state_trace_entry(chapter_number, chapter_outline, result))
    logs_dir = fm.logs_dir
    log_file = os.path.join(logs_dir, f"state_changes_{chapter_number}.json")
    with open(log_file, "w", encoding="utf-8") as f:
        json.dump({
            "章节": chapter_number,
            "变更时间": datetime.now().isoformat(),
            "完整输出": result,
        }, f, ensure_ascii=False, indent=2)
    return plot_data, result


def iter_update_world_state(
    chapter_number: int,
    state_manager: Optional[StateManager] = None,
    file_manager: Optional[FileManager] = None,
    memory_retriever=None,
    novel_dir: str = None,
    user_hint: str = "",
    llm_overrides: Optional[dict] = None,
    chapter_content: Optional[str] = None,
    persist_result: bool = True,
    chapter_outline_override: Optional[Dict[str, Any]] = None,
) -> Iterator[Dict[str, Any]]:
    """流式状态更新：yield thinking / delta / done 事件。"""
    from core.llm_agent_messages import resolve_agent_messages

    sm = state_manager if state_manager is not None else get_state_manager()
    fm = file_manager if file_manager is not None else get_file_manager()
    payload, chapter_outline = _build_state_update_payload(
        chapter_number,
        state_manager=sm,
        file_manager=fm,
        memory_retriever=memory_retriever,
        novel_dir=novel_dir,
        user_hint=user_hint,
        chapter_content=chapter_content,
        persist_injection=persist_result,
        chapter_outline_override=chapter_outline_override,
    )
    apply_llm_overrides_to_payload(payload, llm_overrides)

    yield {"type": "thinking", "message": "正在分析本章状态变更…"}

    client = get_client(novel_dir)
    user_data = client._payload_to_user_text(payload) if hasattr(client, "_payload_to_user_text") else ""
    messages = resolve_agent_messages(
        "StateUpdateAgent",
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
            "StateUpdateAgent", payload, on_delta=_on_delta, overrides=llm_overrides,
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
            stream_iter = client.iter_stream_text_parts(messages, agent_name="StateUpdateAgent")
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

        response = client.call_agent_stream("StateUpdateAgent", payload, on_delta=_on_delta)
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

    result = parse_state_update_result(response)
    if persist_result:
        plot_data, full_result = _apply_state_update_result(
            chapter_number,
            result,
            chapter_outline,
            state_manager=sm,
            file_manager=fm,
        )
    else:
        full_result = _finalize_state_update_result(result, chapter_outline)
        plot_data = (
            full_result.get("当前剧情")
            if isinstance(full_result.get("当前剧情"), dict)
            else {}
        )
    yield {
        "type": "done",
        "plot_data": plot_data,
        "result": full_result,
    }


def update_world_state(chapter_number: int,
                        state_manager: Optional[StateManager] = None,
                        file_manager: Optional[FileManager] = None,
                        memory_retriever=None,
                        novel_dir: str = None,
                        user_hint: str = "",
                        llm_overrides: Optional[dict] = None,
                        chapter_content: Optional[str] = None,
                        persist_result: bool = True,
                        chapter_outline_override: Optional[Dict[str, Any]] = None) -> tuple:
    """
    根据章节内容更新世界状态，并返回实体时间线更新。

    Returns:
        tuple: (state_updates, entity_timeline_updates)
    """
    sm = state_manager if state_manager is not None else get_state_manager()
    fm = file_manager if file_manager is not None else get_file_manager()
    last_done: Dict[str, Any] = {}
    for evt in iter_update_world_state(
        chapter_number,
        state_manager=sm,
        file_manager=fm,
        memory_retriever=memory_retriever,
        novel_dir=novel_dir,
        user_hint=user_hint,
        llm_overrides=llm_overrides,
        chapter_content=chapter_content,
        persist_result=persist_result,
        chapter_outline_override=chapter_outline_override,
    ):
        if evt.get("type") == "done":
            last_done = evt
    plot_data = last_done.get("plot_data") if isinstance(last_done.get("plot_data"), dict) else {}
    full_result = last_done.get("result") if isinstance(last_done.get("result"), dict) else {}
    return plot_data, full_result


def _build_active_arcs_from_chapter_outline(chapter_outline: Dict[str, Any]) -> list[Dict[str, str]]:
    """
    Agent 有时会漏输出 当前剧情.活跃剧情弧。
    用当前章的“弧段位置/弧段说明/结尾落点”生成一个最小弧段条目，确保 UI 不为空。
    """
    if not isinstance(chapter_outline, dict):
        return []

    arc_desc = str(chapter_outline.get("弧段说明", "") or "").strip()
    end_point = str(chapter_outline.get("结尾落点", "") or "").strip()
    arc_pos = str(chapter_outline.get("弧段位置", "") or "").strip()

    if not arc_desc and not end_point:
        return []

    status = "进行中"
    if arc_pos in ("收束", "独立"):
        status = "已完成"

    arc_name = (arc_desc[:10] + "...") if len(arc_desc) > 10 else (arc_desc or "主线弧")
    progress = end_point[:18] if end_point else arc_desc[:18]

    return [
        {
            "弧段名": arc_name,
            "进度": progress,
            "状态": status,
            "核心冲突": arc_desc,
        }
    ]


def _merge_new_entities_from_chapter_outline(result: Dict[str, Any], chapter_outline: Dict[str, Any]):
    """
    细纲里通常有“新角色/新地点”，但 StateUpdateAgent 有时会漏回传。
    这里做兜底合并，保证实体链路可落库、可注入。
    """
    if not isinstance(result, dict) or not isinstance(chapter_outline, dict):
        return

    outline_new_chars = chapter_outline.get("新角色", [])
    outline_new_places = chapter_outline.get("新地点", [])
    if not isinstance(outline_new_chars, list):
        outline_new_chars = []
    if not isinstance(outline_new_places, list):
        outline_new_places = []

    result.setdefault("新增角色", [])
    result.setdefault("新增实体", {})
    result["新增实体"].setdefault("地点", [])

    existing_new_chars = result.get("新增角色", [])
    existing_char_names = {
        str(c.get("姓名") or c.get("名称") or "").strip()
        for c in existing_new_chars if isinstance(c, dict)
    }
    for c in outline_new_chars:
        if not isinstance(c, dict):
            continue
        name = str(c.get("姓名") or c.get("名称") or "").strip()
        if not name or name in existing_char_names:
            continue
        result["新增角色"].append({
            "姓名": name,
            "身份": c.get("身份", ""),
            "阵营": c.get("阵营", ""),
            "层级": c.get("层级", "次要"),
        })
        existing_char_names.add(name)

    existing_places = result["新增实体"].get("地点", [])
    existing_place_names = {
        str(p.get("名称") or "").strip()
        for p in existing_places if isinstance(p, dict)
    }
    for p in outline_new_places:
        if not isinstance(p, dict):
            continue
        name = str(p.get("名称") or "").strip()
        if not name or name in existing_place_names:
            continue
        result["新增实体"]["地点"].append({
            "名称": name,
            "描述": p.get("空间特征", "") or p.get("描述", ""),
            "危险因素": p.get("危险因素", ""),
        })
        existing_place_names.add(name)


def _build_state_trace_entry(chapter_number: int,
                             chapter_outline: Dict[str, Any],
                             result: Dict[str, Any]) -> Dict[str, Any]:
    current_plot = result.get("当前剧情", {}) or {}
    char_updates = result.get("角色状态更新", {}) or {}
    entity_counts = {"core": 0, "major": 0, "minor": 0}
    trace_entities = []
    for name, update in char_updates.items():
        if not isinstance(update, dict):
            continue
        tier = str(update.get("层级", "次要"))
        importance = "core" if "核心" in tier else ("major" if "重要" in tier else "minor")
        entity_counts[importance] += 1

        situation = update.get("处境", {}) if isinstance(update.get("处境"), dict) else {}
        drive = update.get("驱动", {}) if isinstance(update.get("驱动"), dict) else {}
        power = update.get("实力", {}) if isinstance(update.get("实力"), dict) else {}
        rel_changes = update.get("关系变化", {}) if isinstance(update.get("关系变化"), dict) else {}

        trace_entities.append({
            "name": name,
            "importance": importance,
            "event": str(update.get("事件摘要", "") or "")[:40],
            "location": situation.get("位置", ""),
            "status": situation.get("状态", ""),
            "power_level": power.get("等级", ""),
            "body_state": update.get("身体", ""),
            "relationships": list(rel_changes.keys())[:4],
        })

    trace_entities.sort(key=lambda x: {"core": 0, "major": 1, "minor": 2}.get(x["importance"], 9))
    opening_refs = (result.get("本章开篇参考", {}) or {}).get("关键遗留状态", []) or []

    # 本章情节摘要：优先取 agent 输出的「本章情节」（约 180-250 字叙事段），
    # 退化才用「故事走向」（一句话）。它是后续章节写作时最重要的"上文记忆"。
    chapter_synopsis = str(current_plot.get("本章情节", "") or "").strip()
    mainline_oneliner = str(current_plot.get("故事走向", "") or "").strip()
    if not chapter_synopsis:
        chapter_synopsis = mainline_oneliner

    # 遗留钩子：合并 agent 主输出与「本章开篇参考」，去重保留前 6 条（中长期参照）。
    hooks_raw: list = []
    seen_hooks = set()
    for h in (opening_refs or []):
        text = str(h or "").strip()
        if text and text not in seen_hooks:
            seen_hooks.add(text)
            hooks_raw.append(text)

    trace_summary = {
        "章末态势": mainline_oneliner,  # 一句话，章末姿态（≤48字）
        "地点": current_plot.get("当前地点", ""),
        "角色变更数": entity_counts,
        "高优先角色": [e["name"] for e in trace_entities if e["importance"] in ("core", "major")][:5],
        "遗留钩子": hooks_raw[:6],
        # 兼容旧字段：前端在过渡期可能仍按 "主线" 读，保留同义映射
        "主线": mainline_oneliner,
        "本章情节": chapter_synopsis,
    }
    return {
        "chapter": chapter_number,
        "created_at": datetime.now().isoformat(),
        "chapter_title": chapter_outline.get("章节名称", f"第{chapter_number}章"),
        "chapter_synopsis": chapter_synopsis,
        "trace_summary": trace_summary,
        "character_updates": trace_entities[:12],
        "resolved_entities": ((result.get("生命周期变更", {}) or {}).get("转为resolved", []) or [])[:10],
        "foreshadow_changes": {
            "outline_ops": result.get("本章伏笔操作", []) or [],
            "legacy": result.get("伏笔变更", {}) or {}
        }
    }


def _extract_foreshadow_ops_from_outline(chapter_outline: Dict[str, Any]) -> list:
    """从细纲中提取标准伏笔操作，兼容旧字段「本章激活伏笔」"""
    if not isinstance(chapter_outline, dict):
        return []
    ops = chapter_outline.get("本章伏笔操作", [])
    if isinstance(ops, list) and ops:
        normalized = []
        for item in ops:
            if not isinstance(item, dict):
                continue
            normalized.append({
                "操作": str(item.get("操作", "") or "").strip(),
                "id": str(item.get("id", "") or "").strip(),
                "伏笔": str(item.get("伏笔", "") or item.get("内容", "") or "").strip(),
                "描述": str(item.get("描述", "") or item.get("回收描述", "") or "").strip(),
            })
        return [x for x in normalized if x.get("操作")]

    # 旧格式兜底：本章激活伏笔 = [id...]
    activated = chapter_outline.get("本章激活伏笔", [])
    if isinstance(activated, list):
        result = []
        for raw in activated:
            text = str(raw).strip()
            if not text:
                continue
            # 仅当明确是 fs_xxx 时才写入 id，否则按内容匹配
            if re.fullmatch(r"fs_\d+", text):
                result.append({"操作": "激活", "id": text, "伏笔": "", "描述": ""})
            else:
                result.append({"操作": "激活", "id": "", "伏笔": text, "描述": ""})
        return result
    return []
