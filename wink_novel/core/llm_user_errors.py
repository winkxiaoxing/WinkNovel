"""面向用户的 LLM / Agent 配置错误提示（按使用场景区分指引位置）。"""

from __future__ import annotations

import json
import re
from typing import Any, Dict, Optional, Tuple

from core.llm_registry import CONTINUE_AGENT_SCHEMA, CONTINUE_PREP_LEGACY_KEYS

# continue key -> 中文名
_CONTINUE_LABELS: Dict[str, str] = dict(CONTINUE_AGENT_SCHEMA)
_PREP_LABEL = _CONTINUE_LABELS.get("continue_prepare", "准备阶段 Agent")
for _legacy in CONTINUE_PREP_LEGACY_KEYS:
    _CONTINUE_LABELS.setdefault(_legacy, _PREP_LABEL)

# 运行时 agent 名 -> continue key（准备阶段统一映射到 continue_prepare）
_AGENT_TO_CONTINUE_KEY: Dict[str, str] = {
    ck: ck for ck in _CONTINUE_LABELS
}
_AGENT_TO_CONTINUE_KEY.update({
    "ContinueOutlineFormat": "continue_prepare",
    "ContinueOutlineDeconstruct": "continue_prepare",
})

_BOOK_AGENT_LABELS: Dict[str, str] = {
    "VolumeOutlineAgent": "卷纲 Agent",
    "BlockOutlineAgent": "块纲 Agent",
    "chapter_plan_brainstorm": "剧情规划（块纲 Agent）",
    "plot_plan_brainstorm": "剧情规划（块纲 Agent）",
    "WriterAgent": "正文写作 Agent",
    "LogicCheckAgent": "逻辑检查 Agent",
    "StateUpdateAgent": "状态更新 Agent",
    "RefineAgent": "润色 Agent",
    "OutlineAgent": "大纲 Agent",
}

_GLOBAL_AGENT_LABELS: Dict[str, str] = {
    "outline_draft_brainstorm": "脑洞共创",
    "outline_draft_deconstruct": "续写",
    "questionnaire_brainstorm": "问卷脑洞",
    "OutlineAgent": "大纲 Agent",
    "RefineAgent": "润色 Agent",
}

_LEGACY_BAD_HINT = "API 配置界面"

# 工作流 step -> (agent_name, config_context)
_PIPELINE_STEP_AGENTS: Dict[str, Tuple[str, str]] = {
    "outline": ("OutlineAgent", "global"),
    "write": ("WriterAgent", "novel"),
    "quality_check": ("LogicCheckAgent", "novel"),
    "state_update": ("StateUpdateAgent", "novel"),
    "refine": ("RefineAgent", "novel"),
    "volume_outline": ("VolumeOutlineAgent", "continue"),
    "block_outline": ("BlockOutlineAgent", "continue"),
}


def is_json_decode_error(ex: BaseException) -> bool:
    if isinstance(ex, json.JSONDecodeError):
        return True
    msg = str(ex).strip().lower()
    return "expecting value" in msg or "jsondecodeerror" in msg


def empty_llm_response_message(*, context_label: str = "模型") -> str:
    label = (context_label or "模型").strip() or "模型"
    return (
        f"{label}：未返回任何内容。"
        "本次输入未被清除，请直接重试；若多次出现，请检查网络与所选模型是否可用，"
        "或在「AI 配置」中更换模型。"
    )


def format_json_parse_error(*, context_label: str = "模型输出") -> str:
    label = (context_label or "模型输出").strip() or "模型输出"
    return (
        f"{label}：无法解析为 JSON（常见原因：模型返回空内容、纯文本说明，或 JSON 被截断）。"
        "请重试；若多次失败，请检查「AI 配置」中的模型与余额/配额，或更换模型。"
    )


def format_agent_pipeline_error(
    ex: Exception,
    *,
    step: str = "",
    agent_name: str = "",
    context: str = "",
) -> str:
    """生成工作流 / SSE 面向用户的 Agent 错误提示。"""
    step_key = str(step or "").strip()
    mapped = _PIPELINE_STEP_AGENTS.get(step_key, ("", ""))
    agent = str(agent_name or mapped[0] or "").strip()
    ctx = str(context or mapped[1] or "global").strip() or "global"
    label = agent_display_label(agent, context=ctx) if agent else (step_key or "任务")

    msg = str(ex).strip()
    if not msg:
        return empty_llm_response_message(context_label=label)

    if is_json_decode_error(ex) or "expecting value" in msg.lower():
        return format_json_parse_error(context_label=label)

    if any(token in msg for token in ("未返回任何内容", "无法解析为 JSON", "Agent 配置", "AI 配置")):
        return msg

    return format_llm_exception_message(ex, context=ctx, agent_name=agent, agent_label=label)


def agent_display_label(agent_name: str, *, context: str = "") -> str:
    name = str(agent_name or "").strip()
    if not name:
        return "Agent"
    # 书架/续写创作阶段 Agent 统一使用本书六 Agent 中文名
    if name in _BOOK_AGENT_LABELS:
        return _BOOK_AGENT_LABELS[name]
    ctx = str(context or "global").strip().lower()
    ck = _AGENT_TO_CONTINUE_KEY.get(name)
    if ck and _CONTINUE_LABELS.get(ck):
        return _CONTINUE_LABELS[ck]
    if name in _GLOBAL_AGENT_LABELS:
        return _GLOBAL_AGENT_LABELS[name]
    return name


def build_llm_config_message(
    reason: str,
    *,
    context: str,
    agent_name: str = "",
    model_id: str = "",
) -> str:
    """
    reason: no_agent | invalid_model | no_api_key
    context: continue | novel | global | refine_external
    """
    label = agent_display_label(agent_name, context=context)
    mid = str(model_id or "").strip()
    target = "顶部「AI 配置」→「全局 Agent 配置」"

    if reason == "invalid_model":
        suffix = f"（绑定模型 ID：{mid}）" if mid else ""
        return (
            f"{label} 调用未启动：绑定模型当前不可用{suffix}。"
            "该模型已不在网关当前可用列表中，或已从模型目录移除；"
            f"请前往{target}重新选择标记为「可用」的模型。"
        )

    if reason == "no_agent":
        return (
            f"全局 Agent 尚未绑定模型（当前请求：{label}）。"
            f"请前往{target}选择模型并保存。"
        )

    # no_api_key
    return (
        f"全局 Agent 所用模型未配置 API Key（当前请求：{label}）。"
        "请前往顶部「AI 配置」完成接入配置，并在「全局 Agent 配置」中确认已选择模型。"
    )


def _is_quota_or_balance_error(msg: str) -> bool:
    lower = str(msg or "").lower()
    if any(k in lower for k in (
        "insufficient_user_quota",
        "insufficient quota",
        "insufficient balance",
        "insufficient credit",
        "credit balance",
        "out of credit",
        "out of credits",
        "payment required",
        "pre-consumption",
        "pre_consume_token_quota_failed",
        "token quota is not enough",
        "quota is not enough",
        "need quota",
        "remain quota",
        "预扣",
        "剩余额度",
        "余额不足",
        "配额不足",
        "额度不足",
        "额度已用尽",
        "额度已耗尽",
        "余额已用尽",
        "余额已耗尽",
        "令牌额度不足",
        "可用额度不足",
        "需要充值",
        "quota exceeded",
        "exceeded your current quota",
    )):
        return True
    if "insufficient" in lower and "quota" in lower:
        return True
    if "not enough" in lower and "quota" in lower:
        return True
    if "余额" in msg and any(k in msg for k in ("不足", "失败", "需要")):
        return True
    if "额度" in msg and any(k in msg for k in ("不足", "用尽", "耗尽", "为零", "失败")):
        return True
    return False


def _is_upstream_or_model_error(msg: str) -> bool:
    lower = str(msg or "").lower()
    return any(k in lower for k in (
        "do_request_failed",
        "upstream error",
        "model_not_found",
        "no available channel",
        "model is not available",
        "channel not found",
        "service unavailable",
        "bad gateway",
        "bad_gateway",
        "temporarily unavailable",
    ))


def _is_auth_error(msg: str) -> bool:
    lower = str(msg or "").lower()
    if _is_quota_or_balance_error(msg) or _is_upstream_or_model_error(msg):
        return False
    if any(k in lower for k in (
        "invalid api key",
        "incorrect api key",
        "invalid_api_key",
        "invalid token",
        "token is invalid",
        "expired token",
        "unauthorized",
    )):
        return True
    if "authentication_error" in lower:
        return True
    if "authentication" in lower and "authorization is wrong" in lower:
        return True
    # OpenAI SDK: Error code: 401；避免把 Error code: 500 等误判（勿用裸 "401" in lower）
    if "error code: 401" in lower or lower.startswith("401 ") or " 401 " in lower:
        return True
    # 403 且非余额/预扣：仅当明确指向 Key/鉴权时再归类为鉴权错误
    if "403" in lower:
        if any(k in lower for k in (
            "invalid api key",
            "invalid token",
            "invalid key",
            "permission denied",
            "forbidden",
        )):
            return False
        if any(k in lower for k in ("api key", "token", "auth", "credential")):
            return True
    return False


def _format_upstream_error_message(
    *,
    context: str,
    agent_name: str,
    agent_label: str,
    model_id: str,
    raw_msg: str = "",
) -> str:
    base = agent_label or agent_display_label(agent_name, context=context)
    mid = str(model_id or "").strip()
    model_hint = f"（绑定模型 ID：{mid}）" if mid else ""
    lower = str(raw_msg or "").lower()
    if "model_not_found" in lower or "no available channel" in lower:
        detail = "当前网关暂无该模型可用通道，或你的令牌无权调用该模型。"
    elif "do_request_failed" in lower or "upstream error" in lower:
        detail = "模型服务的上游暂时不可用。"
    else:
        detail = "模型服务暂时不可用。"
    return (
        f"{base} 调用失败：模型服务异常{model_hint}。"
        f"{detail}"
        "建议在顶部「AI 配置」→「全局 Agent 配置」中改绑其他可用模型后重试；"
        "若仍失败，请稍后再试或联系网关管理员。"
    )


def _format_quota_error_message(
    *,
    context: str,
    agent_name: str,
    agent_label: str,
    model_id: str,
    raw_msg: str = "",
) -> str:
    base = agent_label or agent_display_label(agent_name, context=context)
    mid = str(model_id or "").strip()
    model_hint = f"（绑定模型 ID：{mid}）" if mid else ""
    detail = ""
    lower = str(raw_msg or "").lower()
    if "insufficient_user_quota" in lower or "预扣" in raw_msg or "剩余" in raw_msg:
        detail = "网关预扣费校验未通过（正文写作上下文较大时，单次预扣额度可能高于普通对话）。"
    return (
        f"{base} 调用失败：API 余额或预扣额度不足{model_hint}。"
        f"{detail}"
        "请检查该模型的服务商账户额度，"
        "或暂时将「全局 Agent」改为消耗更低的可用模型后再试。"
    )


def _is_rate_limit_error(msg: str) -> bool:
    lower = str(msg or "").lower()
    return any(k in lower for k in (
        "rate limit",
        "rate_limit",
        "too many requests",
        "requests per minute",
        "tokens per minute",
    )) or bool(re.search(r"(?:error code:|http)?\s*429\b", lower))


def _format_rate_limit_message(*, context: str, agent_name: str, agent_label: str) -> str:
    base = agent_label or agent_display_label(agent_name, context=context)
    return (
        f"{base} 暂时无法调用：模型服务请求过于频繁。"
        "当前内容和输入仍保留，请稍后重试。"
    )


def format_llm_exception_message(
    ex: Exception,
    *,
    context: str = "global",
    agent_name: str = "",
    agent_label: str = "",
    model_id: str = "",
) -> str:
    """将异常转为用户可读提示；若已是新格式则原样返回。"""
    msg = str(ex).strip()
    if not msg:
        return build_llm_config_message("no_api_key", context=context, agent_name=agent_name)

    if _LEGACY_BAD_HINT not in msg and any(
        token in msg
        for token in (
            " Agent 调用",
            "续写 Agent",
            "本书 Agent",
            "全局 Agent",
            "润色 Agent",
            "Agent 配置",
            "AI 配置",
        )
    ):
        return msg

    lower = msg.lower()
    if any(k in lower for k in (
        "未配置 api",
        "api key is missing",
        "missing api key",
        "no api key",
        "api key not configured",
    )):
        return build_llm_config_message("no_api_key", context=context, agent_name=agent_name, model_id=model_id)

    if _is_quota_or_balance_error(msg) or ("insufficient" in lower and "quota" in lower):
        return _format_quota_error_message(
            context=context,
            agent_name=agent_name,
            agent_label=agent_label,
            model_id=model_id,
            raw_msg=msg,
        )

    if _is_rate_limit_error(msg):
        return _format_rate_limit_message(
            context=context,
            agent_name=agent_name,
            agent_label=agent_label,
        )

    if _is_upstream_or_model_error(msg):
        return _format_upstream_error_message(
            context=context,
            agent_name=agent_name,
            agent_label=agent_label,
            model_id=model_id,
            raw_msg=msg,
        )

    if _is_auth_error(msg):
        base = agent_label or agent_display_label(agent_name, context=context)
        mid = str(model_id or "").strip()
        model_hint = f"（绑定模型 ID：{mid}）" if mid else ""
        if any(k in lower for k in ("invalid token", "token is invalid", "expired token")):
            return (
                f"{base} 调用失败：API 凭据被网关拒绝{model_hint}。"
                "网关未返回余额信息，可能是 API Key 无效、过期或被停用，"
                "也可能是额度耗尽后令牌被网关停用。"
                "请在「AI 配置」中测试该模型，并检查服务商账户状态。"
            )
        return (
            f"{base} 调用失败：API 鉴权错误{model_hint}。"
            "请前往顶部「AI 配置」检查 API Key 是否正确、有效且与当前接入方式匹配。"
        )

    if is_json_decode_error(ex):
        base = agent_label or agent_display_label(agent_name, context=context)
        return format_json_parse_error(context_label=base)

    if any(k in lower for k in ("quota", "余额", "配额", "exceeded")) and "403" not in lower:
        return _format_quota_error_message(
            context=context,
            agent_name=agent_name,
            agent_label=agent_label,
            model_id=model_id,
            raw_msg=msg,
        )

    prefix = agent_label or agent_display_label(agent_name, context=context)
    if re.search(
        r"(traceback|error code:|http\s*\d{3}|request id|stack|exception|connectionerror|"
        r"timeout|<html|openai\.|requests\.)",
        lower,
    ) or (msg.isascii() and len(msg) > 40):
        return (
            f"{prefix} 调用未完成：模型服务或网络返回异常。"
            "当前输入仍保留，请稍后重试；若持续失败，请在「AI 配置」中测试连接或更换模型。"
        )
    if len(msg) > 180:
        msg = msg[:177] + "..."
    return f"{prefix} 调用未完成：{msg}"


def infer_config_context(
    *,
    novel_dir: Optional[str] = None,
    agent_map_override: Optional[Dict[str, str]] = None,
    external_refine: bool = False,
) -> str:
    if external_refine:
        return "refine_external"
    if novel_dir:
        try:
            from core.llm_registry import is_continue_novel_dir
            if is_continue_novel_dir(novel_dir):
                if agent_map_override is not None:
                    return "continue"
                return "continue"
        except Exception:
            pass
        return "novel"
    return "global"
