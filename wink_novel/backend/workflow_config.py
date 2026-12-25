"""工作流节点配置规范化。"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

# 内置节点默认 prompt（与 chapter_workflow_nodes / nodeRegistry 对齐）。
# 当模板只写了 creative_prompt 时，合并默认配置会留下这些通用 override，运行时必须让位给创意意图。
GENERIC_DEFAULT_PROMPTS = frozenset({
    # legacy short defaults
    "请基于上下文生成可供后续创作使用的场景上下文，包含地点、人物、冲突、氛围和必须遵守的约束。",
    "请基于上下文生成一版可编辑的内容草稿，保持信息完整、结构清晰。",
    "请评估上游内容是否满足目标，输出 verdict(pass/revise/regenerate) 和问题清单。",
    "请以指定角色视角输出对当前场景有用的行动、台词、心理和冲突推进。",
    "请整合上游内容，形成完整、连贯、可交付的最终输出。",
    # strengthened defaults (Q1)
    "你是场景上下文编辑。请基于系统上下文与上游材料，产出可供后续写作直接使用的场景说明。必须覆盖：地点与空间关系、在场人物与彼此张力、当下冲突、氛围感官、必须遵守的设定约束。用清晰条目或短段落输出，不要写完整章节正文，不要输出元评论。",
    "你是内容转换执行者。请根据系统上下文、上游节点输出与用户指令，生成一版可被下游继续处理的内容。默认输出完整可用正文或明确结构化中间稿；信息完整、结构清楚；禁止客套开场、禁止输出「以下是草稿」类元叙述；除非用户要求报告，否则不要输出分析清单。",
    "你是质量评审编辑。请评估上游内容是否达到当前目标。必须输出：1) verdict，只能是 pass / revise / regenerate 之一；2) 简要理由；3) 具体问题清单（位置+问题+改法）。判断要可执行，避免空泛夸奖。不要改写正文本身。",
    "你是指定角色扮演者。请严格以该角色的身份、口吻、认知边界发言或行动。输出对该场景有推进作用的行动、台词、心理或冲突反应；不得全知剧透；不得跳出角色写作者旁白。若未指定角色，先根据上下文选定最相关角色再输出。",
    "你是终稿编辑。请整合全部上游材料，输出完整、连贯、可直接交付的最终正文。只输出正文；保持剧情事实与角色意图一致；删掉重复、空话和元叙述；不要输出修改说明或清单。",
})


def _clean_str(value: Any) -> str:
    return str(value or "").strip()


def _number_or_none(value: Any, kind: str):
    if value in (None, ""):
        return None
    try:
        return int(value) if kind == "int" else float(value)
    except Exception:
        return None


def _legacy_context_fields(config: Dict[str, Any]) -> List[str]:
    fields: List[str] = []
    for key, value in sorted(config.items()):
        if not key.startswith("inj_enabled_"):
            continue
        field = key[len("inj_enabled_"):]
        if not field:
            continue
        if value is False:
            continue
        fields.append(field)
    if fields:
        return fields
    for key in sorted(config):
        if key.startswith("inj_") and not key.startswith("inj_enabled_"):
            field = key[len("inj_"):]
            if field:
                fields.append(field)
    return fields


def _default_prompt_override_for_type(node_type: str = "") -> str:
    nt = str(node_type or "").strip()
    if not nt:
        return ""
    try:
        from backend.chapter_workflow_nodes import NODE_TYPES
        return _clean_str((NODE_TYPES.get(nt) or {}).get("default_config", {}).get("prompt_override"))
    except Exception:
        return ""


def is_generic_default_prompt(text: str, *, node_type: str = "") -> bool:
    """判断是否为内置通用兜底 prompt（可被 creative_prompt 覆盖）。"""
    value = _clean_str(text)
    if not value:
        return True
    if value in GENERIC_DEFAULT_PROMPTS:
        return True
    default_for_type = _default_prompt_override_for_type(node_type)
    return bool(default_for_type and value == default_for_type)


def resolve_node_prompt(config: Dict[str, Any] | None, *, node_type: str = "") -> str:
    """解析节点真正应注入模型的 prompt。

    优先级：
    1. 非通用的 prompt_override（用户显式改过）
    2. creative_prompt / system_prompt（模板与 UI 主字段）
    3. 通用默认 prompt_override（仅作兜底）
    """
    cfg = config if isinstance(config, dict) else {}
    override = _clean_str(cfg.get("prompt_override"))
    creative = _clean_str(cfg.get("creative_prompt"))
    system = _clean_str(cfg.get("system_prompt"))
    section_specs = (
        ("# 输入说明", "prompt_input_desc"),
        ("# 执行逻辑", "prompt_exec_strategy"),
        ("# 输出说明", "prompt_output_desc"),
    )
    has_structured_sections = any(key in cfg for _, key in section_specs)
    if has_structured_sections:
        creative = "\n\n".join(
            f"{header}\n{body}"
            for header, key in section_specs
            if (body := _clean_str(cfg.get(key)))
        )

    # 三段式字段是前端可见且可独立编辑的权威来源，不能被历史 override 反盖。
    if has_structured_sections:
        return creative
    if override and not is_generic_default_prompt(override, node_type=node_type):
        return override
    if creative:
        return creative
    if system:
        return system
    if override:
        return override
    return ""


def resolve_node_prompt_messages(config: Dict[str, Any] | None, *, node_type: str = "") -> Dict[str, Any]:
    """把节点 Prompt 解析为运行时的第二层 system 与第三层 user。

    三段式配置的消息职责固定为：
    - prompt_input_desc -> 第二条 system（局部输入 Prompt）
    - prompt_exec_strategy + prompt_output_desc -> user（任务与交付契约）

    旧节点没有三段式字段时继续把历史 Prompt 放入 user，保证已有用户工作流可运行。
    """
    cfg = config if isinstance(config, dict) else {}
    has_structured_sections = any(
        key in cfg
        for key in ("prompt_input_desc", "prompt_exec_strategy", "prompt_output_desc")
    )
    if not has_structured_sections:
        legacy_prompt = resolve_node_prompt(cfg, node_type=node_type)
        return {
            "structured": False,
            "input_prompt": "",
            "task_prompt": legacy_prompt,
            "full_prompt": legacy_prompt,
        }

    input_body = _clean_str(cfg.get("prompt_input_desc"))
    exec_body = _clean_str(cfg.get("prompt_exec_strategy")) or (
        "按当前节点职责处理第二条 system 中的全局说明与具名局部输入；"
        "先核对事实边界，再完成任务。"
    )
    output_body = _clean_str(cfg.get("prompt_output_desc")) or (
        "输出可被下游直接使用的结果；不附带客套话、执行过程或无关说明。"
    )
    input_prompt = f"# 输入说明\n{input_body}" if input_body else ""
    task_prompt = "\n\n".join(
        f"{header}\n{body}"
        for header, body in (
            ("# 执行逻辑", exec_body),
            ("# 输出说明", output_body),
        )
    )
    full_prompt = "\n\n".join(part for part in (input_prompt, task_prompt) if part)
    return {
        "structured": True,
        "input_prompt": input_prompt,
        "task_prompt": task_prompt,
        "full_prompt": full_prompt,
    }


def scrub_shadowed_prompt_override(
    merged_config: Dict[str, Any],
    *,
    node_type: str = "",
    user_config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """合并 default + 用户配置后，去掉「默认 override 盖住 creative_prompt」的阴影。"""
    out = dict(merged_config or {})
    user = user_config if isinstance(user_config, dict) else {}
    creative = _clean_str(out.get("creative_prompt")) or _clean_str(user.get("creative_prompt"))
    user_override = _clean_str(user.get("prompt_override"))
    current_override = _clean_str(out.get("prompt_override"))
    if creative and not user_override and is_generic_default_prompt(current_override, node_type=node_type):
        out["prompt_override"] = creative
        out["creative_prompt"] = creative
    return out


def normalize_node_config(config: Dict[str, Any] | None, *, node_type: str = "") -> Dict[str, Any]:
    """兼容前端旧字段，并输出后端标准配置。

    标准字段：
    - model_id
    - temperature
    - max_tokens
    - prompt_override
    - context_fields

    为保持当前 Agent 路由兼容，同时保留 model_override / creative_prompt。
    """

    cfg = dict(config or {})
    model_id = (
        _clean_str(cfg.get("model_id"))
        or _clean_str(cfg.get("llm_model"))
        or _clean_str(cfg.get("model_override"))
    )
    prompt = resolve_node_prompt(cfg, node_type=node_type)
    context_fields = cfg.get("context_fields")
    if isinstance(context_fields, str):
        context_fields = [context_fields]
    if not isinstance(context_fields, list):
        context_fields = _legacy_context_fields(cfg)
    context_fields = [_clean_str(x) for x in context_fields if _clean_str(x)]

    field_counts: Dict[str, Any] = {}
    for key, value in cfg.items():
        if key.startswith("inj_") and not key.startswith("inj_enabled_"):
            field = key[len("inj_"):]
            if field:
                field_counts[field] = value

    out = dict(cfg)
    out.update({
        "model_id": model_id,
        "model_override": model_id,
        "temperature": _number_or_none(cfg.get("temperature"), "float"),
        "max_tokens": _number_or_none(cfg.get("max_tokens"), "int"),
        "prompt_override": prompt,
        "creative_prompt": _clean_str(cfg.get("creative_prompt")) or prompt,
        "context_fields": context_fields,
        "context_field_counts": field_counts,
        "legacy": cfg,
    })
    return out


def normalize_llm_overrides(config: Dict[str, Any] | None, *, node_type: str = "") -> Dict[str, Any] | None:
    normalized = normalize_node_config(config, node_type=node_type)
    has_value = any(
        normalized.get(k) not in (None, "", [], {})
        for k in ("model_id", "temperature", "max_tokens", "prompt_override", "context_fields")
    )
    return normalized if has_value else None
