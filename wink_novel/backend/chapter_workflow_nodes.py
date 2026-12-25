"""章节写作工作流：节点类型注册表（后端权威定义，与前端 nodeRegistry 对齐）。"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

NODE_CATEGORIES = ("input", "agent", "control", "output")
DEFAULT_SUPPORTED_TYPES = ["novel_chapter"]
GENERIC_SUPPORTED_TYPES = ["novel_chapter", "dialogue", "screenplay", "mystery", "custom"]
MAX_RECENT_CHAPTERS_WINDOW = 3
DEFAULT_PAST_PLOT_SUMMARIES_WINDOW = 5
MAX_PAST_PLOT_SUMMARIES_WINDOW = 20
DEFAULT_GLOBAL_VARIABLE_KEYS = [
    "full_outline",
    "volume_outline",
    "block_outline",
    "chapter_plan",
    "past_plot_summaries",
    "recent_chapters",
    "active_entities",
    "cooldown_entities",
    "resolved_entities",
]
VISIBLE_GLOBAL_VARIABLE_KEYS = frozenset(DEFAULT_GLOBAL_VARIABLE_KEYS)
LEGACY_ALL_GLOBAL_VARIABLE_KEYS = [
    "novel_profile",
    "generation_config",
    "full_outline",
    "world_background",
    "volume_outline",
    "block_outline",
    "chapter_plan",
    "chapter_titles",
    "chapter_refs",
    "recent_chapters",
    "world_state",
    "entities",
    "active_entities",
    "cooldown_entities",
    "resolved_entities",
    "entity_timelines",
    "relationships",
    "foreshadows",
    "state_traces",
    "snapshots",
    "logic_review",
    "current_draft",
    "current_final",
    "workbench_notes",
    "user_hint",
]
GLOBAL_CONTEXT_FIELD_ORDER = [
    "full_outline",
    "volume_outline",
    "block_outline",
    "chapter_plan",
    "past_plot_summaries",
    "recent_chapters",
    "active_entities",
    "cooldown_entities",
    "resolved_entities",
    *[
        key
        for key in LEGACY_ALL_GLOBAL_VARIABLE_KEYS
        if key not in {
            "full_outline",
            "volume_outline",
            "block_outline",
            "chapter_plan",
            "recent_chapters",
            "active_entities",
            "cooldown_entities",
            "resolved_entities",
        }
    ],
]

# step: SSE step 字段；agent: 关联 Agent 名；requires_llm: 是否调用 LLM
NODE_TYPES: Dict[str, Dict[str, Any]] = {
    "chapter_plan": {
        "label": "章节规划卡",
        "category": "input",
        "description": "读取当前章剧情规划卡，作为写作上下文",
        "step": "chapter_plan",
        "requires_llm": False,
        "outputs": ["plan"],
        "inputs": [],
        "supported_types": DEFAULT_SUPPORTED_TYPES,
    },
    "recent_chapters": {
        "label": "近章正文",
        "category": "input",
        "description": "读取前 N 章已定稿正文（合计最多 16000 字符）",
        "step": "recent_chapters",
        "requires_llm": False,
        "outputs": ["context"],
        "inputs": [],
        "supported_types": DEFAULT_SUPPORTED_TYPES,
        "default_config": {"window": 3},
    },
    "world_state": {
        "label": "世界状态",
        "category": "input",
        "description": "读取世界状态与伏笔信息",
        "step": "world_state",
        "requires_llm": False,
        "outputs": ["state"],
        "inputs": [],
        "supported_types": DEFAULT_SUPPORTED_TYPES,
    },
    "user_hint": {
        "label": "用户指令",
        "category": "input",
        "description": "用户本次写作的补充指令",
        "step": "user_hint",
        "requires_llm": False,
        "outputs": ["hint"],
        "inputs": [],
        "supported_types": GENERIC_SUPPORTED_TYPES,
    },
    "style_samples": {
        "label": "风格样本输入",
        "category": "input",
        "description": "输入用于提取写作特征的小说片段；仅沿局部连线传递，不进入全局上下文",
        "step": "style_samples",
        "requires_llm": False,
        "outputs": ["samples"],
        "inputs": [],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {
            "sample_text": "",
            "max_chars": 30000,
        },
    },
    "text_input": {
        "label": "长文本输入",
        "category": "input",
        "description": "输入待改编、待分析或待处理的长文本；仅沿局部连线传递，不进入全局上下文",
        "step": "text_input",
        "requires_llm": False,
        "outputs": ["text"],
        "inputs": [],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {
            "input_text": "",
            "max_chars": 50000,
            "input_label": "长文本输入",
        },
    },
    "start": {
        "label": "开始",
        "category": "input",
        "description": "从小说系统读取当前状态，组装本次运行可共享的全局变量",
        "step": "start",
        "requires_llm": False,
        "outputs": ["context"],
        "inputs": [],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {
            "context_fields": DEFAULT_GLOBAL_VARIABLE_KEYS,
            "recent_chapters_window": MAX_RECENT_CHAPTERS_WINDOW,
            "past_plot_summaries_window": DEFAULT_PAST_PLOT_SUMMARIES_WINDOW,
        },
    },
    "scene_context": {
        "label": "场景上下文",
        "category": "agent",
        "description": "根据上下文生成场景、氛围、约束或分镜提示",
        "step": "scene_context",
        "agent": "SceneContextAgent",
        "requires_llm": True,
        "outputs": ["scene"],
        "inputs": ["context"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {
            "prompt_override": "你是场景上下文编辑。请基于系统上下文与上游材料，产出可供后续写作直接使用的场景说明。必须覆盖：地点与空间关系、在场人物与彼此张力、当下冲突、氛围感官、必须遵守的设定约束。用清晰条目或短段落输出，不要写完整章节正文，不要输出元评论。",
            "context_fields": DEFAULT_GLOBAL_VARIABLE_KEYS,
            "output_slot": "scene",
        },
    },
    "transform_agent": {
        "label": "执行 Agent",
        "category": "agent",
        "description": "将输入上下文转换为目标内容草稿或结构化中间稿；默认按用户/模板 prompt 约束输出形态",
        "step": "transform_agent",
        "agent": "TransformAgent",
        "requires_llm": True,
        "outputs": ["draft"],
        "inputs": ["context"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {
            "prompt_override": "你是内容转换执行者。请根据系统上下文、上游节点输出与用户指令，生成一版可被下游继续处理的内容。默认输出完整可用正文或明确结构化中间稿；信息完整、结构清楚；禁止客套开场、禁止输出「以下是草稿」类元叙述；除非用户要求报告，否则不要输出分析清单。",
            "context_fields": DEFAULT_GLOBAL_VARIABLE_KEYS,
            "output_slot": "draft",
        },
    },
    "judge_agent": {
        "label": "评审 Agent",
        "category": "agent",
        "description": "评估上游输出质量并给出通过、修改或重写建议（不直接改写正文）",
        "step": "judge_agent",
        "agent": "JudgeAgent",
        "requires_llm": True,
        "outputs": ["verdict"],
        "inputs": ["draft"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {
            "prompt_override": "你是质量评审编辑。请评估上游内容是否达到当前目标。必须输出：1) verdict，只能是 pass / revise / regenerate 之一；2) 简要理由；3) 具体问题清单（位置+问题+改法）。判断要可执行，避免空泛夸奖。不要改写正文本身。",
            "context_fields": DEFAULT_GLOBAL_VARIABLE_KEYS,
            "output_slot": "verdict",
        },
    },
    "character_agent": {
        "label": "角色 Agent",
        "category": "agent",
        "description": "以指定角色视角生成发言、行动、心理或冲突贡献",
        "step": "character_agent",
        "agent": "CharacterAgent",
        "requires_llm": True,
        "outputs": ["character_output"],
        "inputs": ["context", "scene"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {
            "role_profile": "",
            "entity_id": "",
            "prompt_override": "你是指定角色扮演者。请严格以该角色的身份、口吻、认知边界发言或行动。输出对该场景有推进作用的行动、台词、心理或冲突反应；不得全知剧透；不得跳出角色写作者旁白。若未指定角色，先根据上下文选定最相关角色再输出。",
            "context_fields": DEFAULT_GLOBAL_VARIABLE_KEYS,
            "output_slot": "character_output",
        },
    },
    "editor_agent": {
        "label": "编辑 Agent",
        "category": "agent",
        "description": "读取上游材料，汇总、改写并形成可交付的最终正文",
        "step": "editor_agent",
        "agent": "EditorAgent",
        "requires_llm": True,
        "outputs": ["final_output"],
        "inputs": ["draft"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {
            "prompt_override": "你是终稿编辑。请整合全部上游材料，输出完整、连贯、可直接交付的最终正文。只输出正文；保持剧情事实与角色意图一致；删掉重复、空话和元叙述；不要输出修改说明或清单。",
            "context_fields": DEFAULT_GLOBAL_VARIABLE_KEYS,
            "slot_ids": "all",
            "output_slot": "final_output",
        },
    },
    "end": {
        "label": "结束",
        "category": "output",
        "description": "接收直接上游输出，并覆盖写入当前章节正文",
        "step": "end",
        "requires_llm": False,
        "outputs": ["final_output"],
        "inputs": ["final_output"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {"write_back": "auto"},
    },
    "block_outline": {
        "label": "块纲补全",
        "category": "agent",
        "description": "若本章尚无规划卡，自动生成块纲与章卡",
        "step": "block_outline",
        "agent": "BlockOutlineAgent",
        "requires_llm": True,
        "outputs": ["plan"],
        "inputs": ["plan"],
        "supported_types": DEFAULT_SUPPORTED_TYPES,
    },
    "write": {
        "label": "正文写作",
        "category": "agent",
        "description": "调用 WriterAgent 撰写或重写正文",
        "step": "write",
        "agent": "WriterAgent",
        "requires_llm": True,
        "outputs": ["body"],
        "inputs": ["plan", "context", "state", "hint"],
        "supported_types": DEFAULT_SUPPORTED_TYPES,
    },
    "refine": {
        "label": "润色",
        "category": "agent",
        "description": "对正文进行文笔润色",
        "step": "refine",
        "agent": "RefineAgent",
        "requires_llm": True,
        "outputs": ["body"],
        "inputs": ["body"],
        "supported_types": DEFAULT_SUPPORTED_TYPES,
    },
    "logic_check": {
        "label": "逻辑检验",
        "category": "agent",
        "description": "检验正文逻辑与设定一致性",
        "step": "quality_check",
        "agent": "LogicCheckAgent",
        "requires_llm": True,
        "outputs": ["verdict"],
        "inputs": ["body"],
        "supported_types": DEFAULT_SUPPORTED_TYPES,
    },
    "state_update": {
        "label": "状态更新",
        "category": "agent",
        "description": "更新世界状态、实体与时间线",
        "step": "state_update",
        "agent": "StateUpdateAgent",
        "requires_llm": True,
        "outputs": ["state"],
        "inputs": ["body"],
        "supported_types": DEFAULT_SUPPORTED_TYPES,
    },
    "snapshot": {
        "label": "里程碑快照",
        "category": "output",
        "description": "按间隔创建里程碑快照",
        "step": "snapshot",
        "requires_llm": False,
        "outputs": [],
        "inputs": ["body"],
        "supported_types": DEFAULT_SUPPORTED_TYPES,
    },
    "condition": {
        "label": "条件分支",
        "category": "control",
        "description": "根据逻辑检验结果选择分支",
        "step": "condition",
        "requires_llm": False,
        "outputs": ["pass", "fail"],
        "inputs": ["verdict"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {"field": "verdict", "pass_value": "pass"},
    },
    "loop": {
        "label": "重写循环",
        "category": "control",
        "description": "未通过检验时回到写作节点重写",
        "step": "loop",
        "requires_llm": False,
        "outputs": ["continue", "retry"],
        "inputs": ["verdict"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {"max_attempts": 2},
    },
    "gate": {
        "label": "人工确认",
        "category": "control",
        "description": "暂停工作流，等待用户手动检验与更新",
        "step": "gate",
        "requires_llm": False,
        "outputs": [],
        "inputs": ["body"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {"message": "正文已写入，请编辑后手动检验与更新状态"},
    },
    "snippet": {
        "label": "流程片段",
        "category": "control",
        "description": "可复用的多 Agent 流程块，插入后折叠显示",
        "step": "snippet",
        "requires_llm": False,
        "outputs": ["out"],
        "inputs": ["in"],
        "supported_types": GENERIC_SUPPORTED_TYPES,
        "default_config": {},
    },
}

DEFAULT_PRESET_IDS = ("preset_standard",)


def list_node_types(content_type: str = "") -> List[Dict[str, Any]]:
    from backend.workflow_quality import NODE_FUNCTION_DEFINITIONS
    ct = str(content_type or "").strip()
    items = []
    for type_id, meta in NODE_TYPES.items():
        supported = list(meta.get("supported_types") or DEFAULT_SUPPORTED_TYPES)
        if ct and ct not in supported:
            continue
        items.append({
            "id": type_id,
            "label": meta.get("label", type_id),
            "category": meta.get("category", "agent"),
            "description": meta.get("description", ""),
            "step": meta.get("step", type_id),
            "agent": meta.get("agent"),
            "requires_llm": bool(meta.get("requires_llm")),
            "inputs": list(meta.get("inputs") or []),
            "outputs": list(meta.get("outputs") or []),
            "supported_types": supported,
            "default_config": dict(meta.get("default_config") or {}),
            "function_definition": dict(NODE_FUNCTION_DEFINITIONS.get(type_id) or {}),
        })
    return items


def is_valid_node_type(node_type: str) -> bool:
    return str(node_type or "") in NODE_TYPES


START_NODE_ID = "n_start"
END_NODE_ID = "n_end"
INPUT_KEY_PATTERN = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]{0,63}$")


def normalize_input_key(value: Any, fallback: str = "input") -> str:
    """把用户输入或旧数据转换为可安全用于 ``{{inputs.key}}`` 的变量键。"""
    raw = str(value or "").strip()
    cleaned = re.sub(r"[^a-zA-Z0-9_]", "_", raw)
    cleaned = re.sub(r"_+", "_", cleaned).strip("_")
    if not cleaned or not re.match(r"^[a-zA-Z_]", cleaned):
        fallback_raw = re.sub(r"[^a-zA-Z0-9_]", "_", str(fallback or "input"))
        fallback_raw = re.sub(r"_+", "_", fallback_raw).strip("_")
        cleaned = fallback_raw if fallback_raw and re.match(r"^[a-zA-Z_]", fallback_raw) else "input"
    return cleaned[:64]


def _ensure_edge_input_bindings(
    edges: List[Dict[str, Any]],
    nodes: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """为每条入线补齐目标节点范围内唯一、稳定且可持久化的输入变量。"""
    nodes_by_id = {
        str(node.get("id") or ""): node
        for node in nodes or []
        if isinstance(node, dict) and str(node.get("id") or "")
    }
    used_by_target: Dict[str, set[str]] = {}
    for edge in edges or []:
        if not isinstance(edge, dict):
            continue
        source_id = str(edge.get("source") or "")
        target_id = str(edge.get("target") or "")
        source = nodes_by_id.get(source_id) or {}
        source_type = str(source.get("type") or "")
        source_config = source.get("config") if isinstance(source.get("config"), dict) else {}
        source_meta = NODE_TYPES.get(source_type) or {}
        source_slot = str(
            source_config.get("output_slot")
            or edge.get("sourceHandle")
            or ((source_meta.get("outputs") or [""])[0])
            or source_id
            or "input"
        )
        data = edge.get("data") if isinstance(edge.get("data"), dict) else {}
        requested_key = normalize_input_key(data.get("inputKey"), source_slot)
        used = used_by_target.setdefault(target_id, set())
        input_key = requested_key
        suffix = 2
        while input_key in used:
            suffix_text = f"_{suffix}"
            input_key = f"{requested_key[:64 - len(suffix_text)]}{suffix_text}"
            suffix += 1
        used.add(input_key)
        source_label = str((source.get("data") or {}).get("label") or source_meta.get("label") or source_id or input_key)
        input_label = str(data.get("inputLabel") or source_label or input_key).strip()[:80]
        edge["data"] = {
            **data,
            "inputKey": input_key,
            "inputLabel": input_label or input_key,
        }
    return edges


def _is_legacy_all_global_selection(fields: Any) -> bool:
    if not isinstance(fields, list):
        return False
    known = set(LEGACY_ALL_GLOBAL_VARIABLE_KEYS)
    unique: List[str] = []
    for raw in fields:
        key = str(raw or "").strip()
        if key in known and key not in unique:
            unique.append(key)
    return len(unique) == len(LEGACY_ALL_GLOBAL_VARIABLE_KEYS)


def _canonical_context_fields(fields: Any) -> List[str]:
    if not isinstance(fields, list):
        return []
    unique: List[str] = []
    for raw in fields:
        key = str(raw or "").strip()
        if key in VISIBLE_GLOBAL_VARIABLE_KEYS and key not in unique:
            unique.append(key)
    order = {key: index for index, key in enumerate(GLOBAL_CONTEXT_FIELD_ORDER)}
    return sorted(
        unique,
        key=lambda key: order.get(key, len(order) + unique.index(key)),
    )


def _ensure_boundary_nodes(nodes: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """旧模板 / 官方预设可能不含 start/end，加载与保存时自动补全（对齐前端 ensureWorkflowBoundaryNodes）。"""
    result = list(nodes or [])
    if not any(n.get("type") == "start" for n in result):
        min_x = min((float(n.get("position", {}).get("x") or 0) for n in result), default=80.0)
        start_meta = NODE_TYPES["start"]
        result.insert(0, {
            "id": START_NODE_ID,
            "type": "start",
            "position": {"x": max(40.0, min_x - 300.0), "y": 220.0},
            "config": dict(start_meta.get("default_config") or {}),
        })
    if not any(n.get("type") == "end" for n in result):
        max_x = max((float(n.get("position", {}).get("x") or 0) + 260.0 for n in result), default=560.0)
        end_meta = NODE_TYPES["end"]
        result.append({
            "id": END_NODE_ID,
            "type": "end",
            "position": {"x": max_x + 40.0, "y": 220.0},
            "config": dict(end_meta.get("default_config") or {}),
        })
    return result


def _pick_persistent_edge_data(edge: Dict[str, Any]) -> Dict[str, Any]:
    """仅保留需要持久化的连线样式字段，剔除运行态标记（active/running/edgeScope 等）。"""
    raw = edge.get("data") if isinstance(edge.get("data"), dict) else {}
    # 以 data.animated 为准；edge.animated 可能被预览/运行态临时关掉
    animated = raw.get("animated") is not False
    out: Dict[str, Any] = {
        "lineStyle": str(raw.get("lineStyle") or "bezier"),
        "animated": bool(animated),
    }
    stroke_color = raw.get("strokeColor")
    if isinstance(stroke_color, str) and stroke_color.strip():
        out["strokeColor"] = stroke_color.strip()
    try:
        stroke_width = float(raw.get("strokeWidth") or 0)
    except (TypeError, ValueError):
        stroke_width = 0.0
    if stroke_width > 0:
        out["strokeWidth"] = stroke_width
    dash = raw.get("dashStyle")
    if isinstance(dash, str) and dash.strip() and dash.strip() != "solid":
        out["dashStyle"] = dash.strip()
    try:
        opacity = float(raw.get("strokeOpacity") or 0)
    except (TypeError, ValueError):
        opacity = 0.0
    if opacity > 0:
        out["strokeOpacity"] = opacity
    if raw.get("smoothStepRadius") is not None:
        try:
            out["smoothStepRadius"] = float(raw.get("smoothStepRadius"))
        except (TypeError, ValueError):
            pass
    if raw.get("showArrow") is False:
        out["showArrow"] = False
    anim_speed = raw.get("animSpeed")
    if isinstance(anim_speed, str) and anim_speed.strip() and anim_speed.strip() != "normal":
        out["animSpeed"] = anim_speed.strip()
    label = raw.get("label")
    if isinstance(label, str) and label.strip():
        out["label"] = label.strip()
    input_key = raw.get("inputKey")
    if isinstance(input_key, str) and input_key.strip():
        out["inputKey"] = normalize_input_key(input_key)
    input_label = raw.get("inputLabel")
    if isinstance(input_label, str) and input_label.strip():
        out["inputLabel"] = input_label.strip()[:80]
    return out


def _normalize_snippet_edge_data(snippet: Dict[str, Any]) -> Dict[str, Any]:
    """保留片段结构，并为内部连线补齐可持久化的样式 data。"""
    out = dict(snippet)
    edges = snippet.get("edges")
    if not isinstance(edges, list):
        return out
    normalized_edges: List[Dict[str, Any]] = []
    for i, edge in enumerate(edges):
        if not isinstance(edge, dict):
            continue
        src = str(edge.get("source") or "").strip()
        tgt = str(edge.get("target") or "").strip()
        if not src or not tgt:
            continue
        item: Dict[str, Any] = {
            "id": str(edge.get("id") or f"e{i}"),
            "source": src,
            "target": tgt,
            "sourceHandle": str(edge.get("sourceHandle") or "").strip() or None,
            "targetHandle": str(edge.get("targetHandle") or "").strip() or None,
            "data": _pick_persistent_edge_data(edge),
        }
        normalized_edges.append(item)
    out["edges"] = _ensure_edge_input_bindings(normalized_edges, list(snippet.get("nodes") or []))
    return out


def normalize_workflow(workflow: Optional[Dict[str, Any]], *, default_id: str = "preset_standard") -> Dict[str, Any]:
    """校验并补齐工作流定义。"""
    if not isinstance(workflow, dict):
        workflow = {}
    wf_id = str(workflow.get("id") or default_id).strip() or default_id
    nodes = workflow.get("nodes")
    edges = workflow.get("edges")
    if not isinstance(nodes, list):
        nodes = []
    if not isinstance(edges, list):
        edges = []
    normalized_nodes = []
    for i, node in enumerate(nodes):
        if not isinstance(node, dict):
            continue
        node_id = str(node.get("id") or f"n{i}").strip()
        node_type = str(node.get("type") or "").strip()
        if not node_id or not is_valid_node_type(node_type):
            continue
        pos = node.get("position") if isinstance(node.get("position"), dict) else {}
        config = node.get("config") if isinstance(node.get("config"), dict) else {}
        meta = NODE_TYPES[node_type]
        user_config = dict(config)
        merged_config = dict(meta.get("default_config") or {})
        merged_config.update(user_config)
        from backend.workflow_config import scrub_shadowed_prompt_override
        merged_config = scrub_shadowed_prompt_override(
            merged_config,
            node_type=node_type,
            user_config=user_config,
        )
        if node_type == "start":
            fields = merged_config.get("context_fields")
            if not isinstance(fields, list) or _is_legacy_all_global_selection(fields):
                merged_config["context_fields"] = list(DEFAULT_GLOBAL_VARIABLE_KEYS)
            try:
                recent_window = int(merged_config.get("recent_chapters_window") or MAX_RECENT_CHAPTERS_WINDOW)
            except (TypeError, ValueError):
                recent_window = MAX_RECENT_CHAPTERS_WINDOW
            merged_config["recent_chapters_window"] = max(
                1,
                min(MAX_RECENT_CHAPTERS_WINDOW, recent_window),
            )
            try:
                summary_window = int(
                    merged_config.get("past_plot_summaries_window")
                    or DEFAULT_PAST_PLOT_SUMMARIES_WINDOW
                )
            except (TypeError, ValueError):
                summary_window = DEFAULT_PAST_PLOT_SUMMARIES_WINDOW
            merged_config["past_plot_summaries_window"] = max(
                1,
                min(MAX_PAST_PLOT_SUMMARIES_WINDOW, summary_window),
            )
        if isinstance(merged_config.get("context_fields"), list):
            merged_config["context_fields"] = _canonical_context_fields(
                merged_config["context_fields"]
            )
        entry: Dict[str, Any] = {
            "id": node_id,
            "type": node_type,
            "position": {"x": float(pos.get("x") or 0), "y": float(pos.get("y") or 0)},
            "config": merged_config,
        }
        node_data = node.get("data")
        if isinstance(node_data, dict) and node_data:
            entry["data"] = dict(node_data)
        if node_type == "snippet":
            snippet_payload = node.get("snippet")
            if isinstance(snippet_payload, dict):
                entry["snippet"] = _normalize_snippet_edge_data(snippet_payload)
        normalized_nodes.append(entry)
    normalized_nodes = _ensure_boundary_nodes(normalized_nodes)
    start_node = next((n for n in normalized_nodes if n.get("type") == "start"), None)
    start_fields = {
        str(x or "").strip()
        for x in ((start_node or {}).get("config") or {}).get("context_fields", [])
        if str(x or "").strip()
    }
    start_recent_window = int(
        ((start_node or {}).get("config") or {}).get("recent_chapters_window")
        or MAX_RECENT_CHAPTERS_WINDOW
    )
    start_summary_window = int(
        ((start_node or {}).get("config") or {}).get("past_plot_summaries_window")
        or DEFAULT_PAST_PLOT_SUMMARIES_WINDOW
    )
    for entry in normalized_nodes:
        if entry.get("type") == "start":
            continue
        cfg = entry.get("config") if isinstance(entry.get("config"), dict) else {}
        fields = cfg.get("context_fields")
        if isinstance(fields, list):
            cfg["context_fields"] = _canonical_context_fields([
                x for x in fields if str(x or "").strip() in start_fields
            ])
        if cfg.get("recent_chapters_window") is not None:
            try:
                node_recent_window = int(cfg.get("recent_chapters_window"))
            except (TypeError, ValueError):
                node_recent_window = start_recent_window
            cfg["recent_chapters_window"] = max(
                1,
                min(start_recent_window, node_recent_window),
            )
        if cfg.get("past_plot_summaries_window") is not None:
            try:
                node_summary_window = int(cfg.get("past_plot_summaries_window"))
            except (TypeError, ValueError):
                node_summary_window = start_summary_window
            cfg["past_plot_summaries_window"] = max(
                1,
                min(start_summary_window, node_summary_window),
            )
    node_ids = {n["id"] for n in normalized_nodes}
    source_only_node_ids = {
        str(node.get("id") or "")
        for node in normalized_nodes
        if not list((NODE_TYPES.get(str(node.get("type") or "")) or {}).get("inputs") or [])
        and str(node.get("type") or "") in {"start", "style_samples", "text_input"}
    }
    normalized_edges = []
    for i, edge in enumerate(edges):
        if not isinstance(edge, dict):
            continue
        src = str(edge.get("source") or "").strip()
        tgt = str(edge.get("target") or "").strip()
        if (
            not src
            or not tgt
            or src not in node_ids
            or tgt not in node_ids
            or tgt in source_only_node_ids
        ):
            continue
        normalized_edges.append({
            "id": str(edge.get("id") or f"e{i}"),
            "source": src,
            "target": tgt,
            "sourceHandle": str(edge.get("sourceHandle") or "").strip() or None,
            "targetHandle": str(edge.get("targetHandle") or "").strip() or None,
            "data": _pick_persistent_edge_data(edge),
        })
    normalized_edges = _ensure_edge_input_bindings(normalized_edges, normalized_nodes)
    variables = workflow.get("variables")
    if not isinstance(variables, list):
        variables = []
    return {
        "id": wf_id,
        "name": str(workflow.get("name") or wf_id),
        "description": str(workflow.get("description") or ""),
        "scope": str(workflow.get("scope") or "chapter"),
        "version": int(workflow.get("version") or 1),
        "content_type": str(workflow.get("content_type") or "novel_chapter"),
        "multi_agent_mode": str(workflow.get("multi_agent_mode") or "parallel"),
        "preset": bool(workflow.get("preset")),
        "template_id": str(workflow.get("template_id") or "").strip() or None,
        "nodes": normalized_nodes,
        "edges": normalized_edges,
        "variables": variables,
    }
