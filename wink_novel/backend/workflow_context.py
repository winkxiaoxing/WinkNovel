"""WorkflowContext builder for workflow agent nodes."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional


@dataclass
class WorkflowContext:
    novel_profile: Dict[str, Any] = field(default_factory=dict)
    generation_config: Dict[str, Any] = field(default_factory=dict)
    full_outline: Dict[str, Any] = field(default_factory=dict)
    world_background: str = ""
    volume_outline: Dict[str, Any] = field(default_factory=dict)
    block_outline: Dict[str, Any] = field(default_factory=dict)
    recent_chapters: List[Any] = field(default_factory=list)
    past_plot_summaries: List[Any] = field(default_factory=list)
    chapter_plan: str = ""
    chapter_titles: Dict[str, Any] = field(default_factory=dict)
    chapter_refs: Dict[str, Any] = field(default_factory=dict)
    world_state: str = ""
    entities: Dict[str, Any] = field(default_factory=dict)
    active_entities: Dict[str, Any] = field(default_factory=dict)
    cooldown_entities: Dict[str, Any] = field(default_factory=dict)
    resolved_entities: Dict[str, Any] = field(default_factory=dict)
    entity_timelines: Dict[str, Any] = field(default_factory=dict)
    relationships: Dict[str, Any] = field(default_factory=dict)
    foreshadows: List[Any] = field(default_factory=list)
    state_traces: List[Any] = field(default_factory=list)
    snapshots: List[Any] = field(default_factory=list)
    logic_review: Dict[str, Any] = field(default_factory=dict)
    current_draft: str = ""
    current_final: str = ""
    workbench_notes: Dict[str, Any] = field(default_factory=dict)
    user_hint: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


FIELD_ALIASES = {
    "novel_profile": "novel_profile",
    "novel": "novel_profile",
    "generation_config": "generation_config",
    "config": "generation_config",
    "full_outline": "full_outline",
    "outline": "full_outline",
    "world_background": "world_background",
    "world": "world_background",
    "volume_outline": "volume_outline",
    "volume": "volume_outline",
    "block_outline": "block_outline",
    "block": "block_outline",
    "recent_chapters": "recent_chapters",
    "recent": "recent_chapters",
    "past_plot_summaries": "past_plot_summaries",
    "plot_summaries": "past_plot_summaries",
    "chapter_plan": "chapter_plan",
    "plan": "chapter_plan",
    "chapter_titles": "chapter_titles",
    "titles": "chapter_titles",
    "chapter_refs": "chapter_refs",
    "refs": "chapter_refs",
    "world_state": "world_state",
    "state": "world_state",
    "entities": "entities",
    "entity": "entities",
    "active_entities": "active_entities",
    "cooldown_entities": "cooldown_entities",
    "resolved_entities": "resolved_entities",
    "entity_timelines": "entity_timelines",
    "relationships": "relationships",
    "foreshadows": "foreshadows",
    "foreshadow": "foreshadows",
    "state_traces": "state_traces",
    "snapshots": "snapshots",
    "logic_review": "logic_review",
    "current_draft": "current_draft",
    "current_final": "current_final",
    "workbench_notes": "workbench_notes",
    "user_hint": "user_hint",
    "hint": "user_hint",
}

FIELD_LABELS = {
    "novel_profile": "小说资料",
    "generation_config": "生成配置",
    "full_outline": "全书大纲",
    "world_background": "世界背景",
    "volume_outline": "当前卷纲",
    "block_outline": "当前剧情块",
    "recent_chapters": "近章正文",
    "past_plot_summaries": "过往剧情摘要",
    "chapter_plan": "章节规划",
    "chapter_titles": "章节标题表",
    "chapter_refs": "章节引用",
    "world_state": "世界状态",
    "entities": "实体索引",
    "active_entities": "活跃实体",
    "cooldown_entities": "冷却实体",
    "resolved_entities": "终结实体",
    "entity_timelines": "实体时间线",
    "relationships": "关系网络",
    "foreshadows": "伏笔线索",
    "state_traces": "状态账本",
    "snapshots": "里程碑快照",
    "logic_review": "逻辑检查记录",
    "current_draft": "当前草稿",
    "current_final": "当前定稿",
    "workbench_notes": "工作台记录",
    "user_hint": "用户指令",
}

DEFAULT_CONTEXT_FIELDS = [
    "full_outline", "volume_outline", "block_outline", "chapter_plan",
    "past_plot_summaries", "recent_chapters", "active_entities",
    "cooldown_entities", "resolved_entities", "novel_profile",
    "generation_config", "world_background", "chapter_titles",
    "chapter_refs", "world_state", "entities",
    "entity_timelines", "relationships", "foreshadows", "state_traces",
    "snapshots", "logic_review", "current_draft", "current_final",
    "workbench_notes", "user_hint",
]


def normalize_context_field_names(fields: List[str]) -> List[str]:
    requested: List[str] = []
    for raw in fields or []:
        key = FIELD_ALIASES.get(str(raw or "").strip(), str(raw or "").strip())
        if key and key not in requested:
            requested.append(key)
    order = {key: index for index, key in enumerate(DEFAULT_CONTEXT_FIELDS)}
    return sorted(
        requested,
        key=lambda key: order.get(key, len(order) + requested.index(key)),
    )


def _json_text(value: Any, *, max_chars: int = 12000) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, ensure_ascii=False, indent=2)
        except Exception:
            text = str(value)
    if max_chars > 0 and len(text) > max_chars:
        return text[:max_chars] + "\n...（已截断）"
    return text


def _safe_call(default: Any, fn, *args, **kwargs) -> Any:
    try:
        return fn(*args, **kwargs)
    except Exception:
        return default


def _world_background(world_state: Dict[str, Any]) -> str:
    outline = world_state.get("大纲") if isinstance(world_state, dict) else {}
    if not isinstance(outline, dict):
        return ""
    parts: List[str] = []
    for key in ("作品信息", "故事背景", "世界观", "核心设定", "题材", "风格"):
        value = outline.get(key)
        if value:
            parts.append(f"【{key}】\n{_json_text(value, max_chars=3000)}")
    return "\n\n".join(parts)


def _foreshadows(world_state: Dict[str, Any]) -> List[Any]:
    if not isinstance(world_state, dict):
        return []
    found: List[Any] = []

    def walk(value: Any, key_path: str = "") -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                key_text = str(key)
                next_path = f"{key_path}.{key_text}" if key_path else key_text
                if "伏笔" in key_text or "钩子" in key_text:
                    if child:
                        found.append({next_path: child})
                walk(child, next_path)
        elif isinstance(value, list):
            for idx, child in enumerate(value[:50]):
                walk(child, f"{key_path}[{idx}]")

    walk(world_state)
    return found[:50]


def _past_plot_summaries(
    state_manager: Any,
    current_chapter: int,
    count: int,
) -> List[Dict[str, Any]]:
    """Read per-chapter plot synopses from the traditional state tracker."""
    if state_manager is None or current_chapter <= 0:
        return []
    traces = _safe_call([], state_manager.get_recent_state_traces, current_chapter, count)
    summaries: List[Dict[str, Any]] = []
    for trace in traces if isinstance(traces, list) else []:
        if not isinstance(trace, dict):
            continue
        try:
            chapter = int(trace.get("chapter") or 0)
        except (TypeError, ValueError):
            continue
        if chapter <= 0:
            continue
        trace_summary = trace.get("trace_summary") if isinstance(trace.get("trace_summary"), dict) else {}
        current_plot = trace.get("current_plot") if isinstance(trace.get("current_plot"), dict) else {}
        synopsis = str(
            trace.get("chapter_synopsis")
            or trace_summary.get("本章情节")
            or current_plot.get("本章情节")
            or ""
        ).strip()
        if not synopsis:
            continue
        summaries.append({
            "chapter": chapter,
            "chapter_title": str(trace.get("chapter_title") or f"第{chapter}章").strip(),
            "chapter_synopsis": synopsis,
        })
    summaries.sort(key=lambda item: int(item.get("chapter") or 0))
    return summaries


def _entity_summaries(entity_manager: Any, *, limit: int = 80) -> Dict[str, Any]:
    if entity_manager is None or not hasattr(entity_manager, "load_entity_index"):
        return {}
    index = _safe_call({}, entity_manager.load_entity_index)
    if not isinstance(index, dict):
        return {}
    result: Dict[str, Any] = {}
    count = 0
    for bucket, rows in index.items():
        if count >= limit:
            break
        if not isinstance(rows, dict):
            continue
        items = []
        for entity_id, meta in rows.items():
            if count >= limit:
                break
            if not isinstance(meta, dict):
                continue
            items.append({
                "entity_id": entity_id,
                "name": meta.get("name") or meta.get("名称") or "",
                "importance": meta.get("importance") or "",
                "lifecycle_status": meta.get("lifecycle_status") or "",
                "first_appearance": meta.get("first_appearance"),
                "last_appearance": meta.get("last_appearance"),
            })
            count += 1
        if items:
            result[str(bucket)] = items
    return result


def _entity_id_rows(entity_manager: Any, *, limit: int = 120) -> List[Dict[str, Any]]:
    if entity_manager is None or not hasattr(entity_manager, "load_entity_index"):
        return []
    index = _safe_call({}, entity_manager.load_entity_index)
    if not isinstance(index, dict):
        return []
    rows: List[Dict[str, Any]] = []
    for bucket, items in index.items():
        if not isinstance(items, dict):
            continue
        for entity_id, meta in items.items():
            if len(rows) >= limit:
                return rows
            if not isinstance(meta, dict):
                continue
            row = dict(meta)
            row["entity_id"] = entity_id
            row["entity_type"] = str(bucket)
            rows.append(row)
    return rows


def _entity_card(entity_manager: Any, entity_id: str, entity_type: str = "") -> Dict[str, Any]:
    if entity_manager is None or not hasattr(entity_manager, "get_entity_card"):
        return {}
    try:
        if entity_type:
            return entity_manager.get_entity_card(entity_id, entity_type, read_only=True) or {}
    except TypeError:
        pass
    except Exception:
        return {}
    return _safe_call({}, entity_manager.get_entity_card, entity_id) or {}


def _compact_entity_card(card: Dict[str, Any], *, timeline_limit: int = 3) -> Dict[str, Any]:
    if not isinstance(card, dict):
        return {}
    current_state = card.get("current_state") if isinstance(card.get("current_state"), dict) else {}
    timeline = card.get("timeline") if isinstance(card.get("timeline"), list) else []
    return {
        "entity_id": card.get("entity_id"),
        "entity_type": card.get("entity_type"),
        "name": card.get("name") or card.get("名称"),
        "summary": card.get("summary") or card.get("简介") or "",
        "importance": card.get("importance"),
        "lifecycle_status": card.get("lifecycle_status"),
        "first_appearance": card.get("first_appearance"),
        "last_appearance": card.get("last_appearance"),
        "current_state": current_state,
        "recent_timeline": timeline[-timeline_limit:] if timeline_limit else timeline,
        "resolved_event": card.get("resolved_event"),
    }


def _entities_by_lifecycle(entity_manager: Any, lifecycle_values: set[str], *, limit: int = 40) -> Dict[str, Any]:
    rows = _entity_id_rows(entity_manager, limit=300)
    result: Dict[str, Any] = {}
    for row in rows:
        status = str(row.get("lifecycle_status") or row.get("lifecycle") or "").strip().lower()
        if status not in lifecycle_values:
            continue
        if sum(len(v) for v in result.values()) >= limit:
            break
        etype = str(row.get("entity_type") or "")
        card = _entity_card(entity_manager, str(row.get("entity_id") or ""), etype)
        item = _compact_entity_card({**row, **(card or {})})
        result.setdefault(etype or "entities", []).append(item)
    return result


def _entity_timelines(entity_manager: Any, *, limit: int = 60, per_entity: int = 5) -> Dict[str, Any]:
    rows = _entity_id_rows(entity_manager, limit=limit)
    result: Dict[str, Any] = {}
    for row in rows:
        etype = str(row.get("entity_type") or "")
        entity_id = str(row.get("entity_id") or "")
        card = _entity_card(entity_manager, entity_id, etype)
        timeline = card.get("timeline") if isinstance(card.get("timeline"), list) else []
        if timeline:
            result[entity_id] = {
                "name": card.get("name") or row.get("name") or row.get("名称") or entity_id,
                "entity_type": etype,
                "timeline": timeline[-per_entity:],
            }
    return result


def _entity_relationships(entity_manager: Any, *, limit: int = 80) -> Dict[str, Any]:
    rows = _entity_id_rows(entity_manager, limit=limit)
    result: Dict[str, Any] = {}
    for row in rows:
        etype = str(row.get("entity_type") or "")
        entity_id = str(row.get("entity_id") or "")
        card = _entity_card(entity_manager, entity_id, etype)
        current = card.get("current_state") if isinstance(card.get("current_state"), dict) else {}
        rels = current.get("relationships") if isinstance(current.get("relationships"), dict) else {}
        if rels:
            result[entity_id] = {
                "name": card.get("name") or row.get("name") or row.get("名称") or entity_id,
                "entity_type": etype,
                "relationships": rels,
            }
    return result


def _current_block_outline(novel_manager: Any, novel_name: str, chapter_number: int) -> Dict[str, Any]:
    block_data = _safe_call({}, novel_manager.get_block_outlines, novel_name) if novel_manager else {}
    if not isinstance(block_data, dict):
        return {}
    target = str(chapter_number)
    for _, entry in block_data.items():
        if not isinstance(entry, dict):
            continue
        chapters = entry.get("章节列表") or entry.get("chapters") or []
        if isinstance(chapters, list):
            for item in chapters:
                if isinstance(item, dict) and target in str(item.get("章节号") or item.get("chapter") or ""):
                    return item
        if target in str(entry.get("对应章节") or entry.get("chapter_range") or ""):
            return entry
    return {}


def build_workflow_context(deps: Any, ctx: Any, config: Optional[Dict[str, Any]] = None) -> WorkflowContext:
    """Build a read-only context backpack for workflow nodes."""
    cfg = config or {}
    configured_fields = cfg.get("context_fields")
    selected_fields = (
        set(normalize_context_field_names(configured_fields))
        if isinstance(configured_fields, list)
        else None
    )

    def enabled(field_name: str) -> bool:
        # Callers without an explicit selection retain the legacy full-context
        # behavior. Start nodes always pass a list, including [] for "all off".
        return selected_fields is None or field_name in selected_fields

    try:
        window = int(cfg.get("recent_chapters_window") or getattr(ctx, "recent_chapters_window", 3) or 3)
    except Exception:
        window = 3
    window = max(1, min(3, window))
    try:
        summary_window = int(cfg.get("past_plot_summaries_window") or 5)
    except Exception:
        summary_window = 5
    summary_window = max(1, min(20, summary_window))

    chapter_number = int(getattr(deps, "chapter_number", 0) or getattr(ctx, "chapter_number", 0) or 0)
    novel_name = str(getattr(deps, "novel_name", "") or "")
    nm = getattr(deps, "novel_manager", None)
    needs_world = any(enabled(field_name) for field_name in (
        "full_outline",
        "world_background",
        "world_state",
        "foreshadows",
    ))
    world = (
        _safe_call({}, deps.sm.load_world_state)
        if needs_world and getattr(deps, "sm", None) is not None
        else {}
    )
    outline = world.get("大纲") if isinstance(world, dict) and isinstance(world.get("大纲"), dict) else {}
    chapter_plan = (
        _safe_call({}, deps.sm.get_chapter_outline, chapter_number)
        if enabled("chapter_plan") and getattr(deps, "sm", None) is not None and chapter_number > 0
        else {}
    )
    recent = (
        _safe_call([], deps.fm.get_recent_final_chapters, chapter_number, window, state_manager=deps.sm)
        if enabled("recent_chapters") and getattr(deps, "fm", None) is not None and chapter_number > 0
        else []
    )
    volume_outline = {}
    if enabled("volume_outline") and nm is not None and novel_name:
        vol_name = str(getattr(ctx, "vol_name", "") or "")
        volume_outlines = _safe_call({}, nm.get_volume_outlines, novel_name)
        if isinstance(volume_outlines, dict) and vol_name:
            volume_outline = volume_outlines.get(vol_name) or {}
        if not volume_outline and isinstance(getattr(ctx, "vol_basic_info", None), dict):
            volume_outline = getattr(ctx, "vol_basic_info")

    chapter_refs = (
        _safe_call({}, nm.get_chapter_refs, novel_name, chapter_number)
        if enabled("chapter_refs") and nm is not None and novel_name and chapter_number > 0 and hasattr(nm, "get_chapter_refs")
        else {}
    )
    workbench_notes = {}
    if enabled("workbench_notes") and nm is not None and novel_name:
        workbench_notes = {
            "chapter": _safe_call({}, nm.get_workbench_chapter_chat, novel_name, chapter_number, "chapter")
                if chapter_number > 0 and hasattr(nm, "get_workbench_chapter_chat") else {},
            "plan": _safe_call({}, nm.get_workbench_plan_chat, novel_name)
                if hasattr(nm, "get_workbench_plan_chat") else {},
            "state": _safe_call({}, nm.get_workbench_state_chat, novel_name, str(getattr(ctx, "vol_name", "") or ""))
                if hasattr(nm, "get_workbench_state_chat") else {},
            "memory": _safe_call({}, nm.get_workbench_memory_chat, novel_name)
                if hasattr(nm, "get_workbench_memory_chat") else {},
        }

    return WorkflowContext(
        novel_profile=_safe_call({}, nm.get_novel_info, novel_name) if enabled("novel_profile") and nm is not None and novel_name else {},
        generation_config=getattr(deps, "novel_config", None) if enabled("generation_config") and isinstance(getattr(deps, "novel_config", None), dict) else {},
        full_outline=outline if enabled("full_outline") and isinstance(outline, dict) else {},
        world_background=_world_background(world) if enabled("world_background") else "",
        volume_outline=volume_outline if isinstance(volume_outline, dict) else {},
        block_outline=_current_block_outline(nm, novel_name, chapter_number) if enabled("block_outline") and nm is not None and novel_name and chapter_number > 0 else {},
        recent_chapters=recent if enabled("recent_chapters") and isinstance(recent, list) else [],
        past_plot_summaries=(
            _past_plot_summaries(
                getattr(deps, "sm", None),
                chapter_number,
                summary_window + window,
            )
            if selected_fields is not None and enabled("past_plot_summaries")
            else []
        ),
        chapter_plan=_json_text(chapter_plan, max_chars=12000) if enabled("chapter_plan") else "",
        chapter_titles=_safe_call({}, nm.load_chapter_titles, novel_name) if enabled("chapter_titles") and nm is not None and novel_name and hasattr(nm, "load_chapter_titles") else {},
        chapter_refs=chapter_refs if isinstance(chapter_refs, dict) else {},
        world_state=_json_text(world, max_chars=20000) if enabled("world_state") else "",
        entities=_entity_summaries(getattr(deps, "em", None)) if enabled("entities") else {},
        active_entities=_entities_by_lifecycle(getattr(deps, "em", None), {"active", "hot", "核心", "活跃"}) if enabled("active_entities") else {},
        cooldown_entities=_entities_by_lifecycle(getattr(deps, "em", None), {"cooling", "cooldown", "cold", "冷却", "冷存"}) if enabled("cooldown_entities") else {},
        resolved_entities=_entities_by_lifecycle(getattr(deps, "em", None), {"resolved", "ended", "dead", "终结", "已终结"}) if enabled("resolved_entities") else {},
        entity_timelines=_entity_timelines(getattr(deps, "em", None)) if enabled("entity_timelines") else {},
        relationships=_entity_relationships(getattr(deps, "em", None)) if enabled("relationships") else {},
        foreshadows=(
            _safe_call([], deps.fl.get_pending_foreshadows)
            if getattr(deps, "fl", None) is not None and hasattr(deps.fl, "get_pending_foreshadows")
            else _foreshadows(world)
        ) if enabled("foreshadows") else [],
        state_traces=(
            _safe_call([], deps.sm.get_recent_state_traces, chapter_number, 10)
            if getattr(deps, "sm", None) is not None and chapter_number > 0 and hasattr(deps.sm, "get_recent_state_traces")
            else (_safe_call([], deps.sm.load_state_traces) if getattr(deps, "sm", None) is not None and hasattr(deps.sm, "load_state_traces") else [])
        ) if enabled("state_traces") else [],
        snapshots=_safe_call([], deps.snap_m.list_snapshots) if enabled("snapshots") and getattr(deps, "snap_m", None) is not None and hasattr(deps.snap_m, "list_snapshots") else [],
        logic_review=_safe_call({}, nm.get_chapter_logic_review, novel_name, chapter_number) if enabled("logic_review") and nm is not None and novel_name and chapter_number > 0 and hasattr(nm, "get_chapter_logic_review") else {},
        current_draft=_safe_call("", nm.get_chapter_content, novel_name, chapter_number, "draft") if enabled("current_draft") and nm is not None and novel_name and chapter_number > 0 else "",
        current_final=_safe_call("", nm.get_chapter_content, novel_name, chapter_number, "final") if enabled("current_final") and nm is not None and novel_name and chapter_number > 0 else "",
        workbench_notes=workbench_notes,
        user_hint=str(getattr(ctx, "user_hint", "") or getattr(deps, "user_hint", "") or "") if enabled("user_hint") else "",
    )


def extract_context_fields(
    context: WorkflowContext,
    fields: List[str],
    *,
    default_all: bool = True,
    field_limits: Optional[Dict[str, int]] = None,
) -> str:
    """Render only declared context fields as a prompt-ready text block."""
    if context is None:
        return ""
    data = context.to_dict()
    requested = normalize_context_field_names(fields)
    requested = [f for f in requested if f in data]
    if not requested and default_all:
        requested = DEFAULT_CONTEXT_FIELDS
    if not requested:
        return ""

    parts: List[str] = []
    for field_name in dict.fromkeys(requested):
        value = data.get(field_name)
        if field_name == "recent_chapters" and isinstance(value, list):
            try:
                count = int((field_limits or {}).get("recent_chapters") or len(value))
            except (TypeError, ValueError):
                count = len(value)
            count = max(1, min(3, count))
            value = value[-count:]
        if field_name == "past_plot_summaries" and isinstance(value, list):
            limits = field_limits or {}
            try:
                count = int(limits.get("past_plot_summaries") or len(value))
            except (TypeError, ValueError):
                count = len(value)
            count = max(1, min(20, count))
            try:
                before_chapter = int(
                    limits.get("past_plot_summaries_before_chapter")
                )
            except (TypeError, ValueError):
                before_chapter = 0
            if before_chapter > 0:
                eligible = []
                for item in value:
                    if not isinstance(item, dict):
                        continue
                    try:
                        chapter = int(item.get("chapter") or 0)
                    except (TypeError, ValueError):
                        continue
                    if 0 < chapter < before_chapter:
                        eligible.append(item)
                value = eligible
            value = value[-count:]
        if value in ("", None, [], {}):
            continue
        max_chars = 16000 if field_name == "recent_chapters" else 12000
        parts.append(
            f"## {FIELD_LABELS.get(field_name, field_name)}\n"
            f"{_json_text(value, max_chars=max_chars)}"
        )
    return "\n\n".join(parts)
