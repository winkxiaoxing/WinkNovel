"""Model picker and runtime configuration for user-supplied OpenAI-compatible models."""

from __future__ import annotations

from typing import Any, Dict, Optional
from urllib.parse import urlsplit, urlunsplit

from core.custom_gateway.models import (
    get_custom_group,
    get_custom_model_option as get_catalog_option,
    get_custom_model_runtime_credentials,
    list_custom_model_options,
)
from core.llm_registry import (
    finalize_llm_model_row,
    normalize_reasoning_effort,
    resolve_catalog_temperature,
)


def normalize_custom_base_url(url: str) -> str:
    raw = str(url or "").strip()
    if not raw:
        return ""
    if "://" not in raw:
        raw = f"https://{raw}"
    parsed = urlsplit(raw)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("请填写有效的 HTTP 或 HTTPS API 地址")
    if parsed.query or parsed.fragment:
        raise ValueError("API 地址不能包含查询参数或片段")
    path = parsed.path.rstrip("/")
    if path.endswith("/chat/completions"):
        path = path.removesuffix("/chat/completions")
    if not path:
        path = "/v1"
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def get_gateway_info_payload() -> Dict[str, Any]:
    options = list_custom_model_options()
    return {
        "groups": [get_custom_group()] if options else [],
        "options": options,
    }


def resolve_catalog_option_config(option_id: str) -> Optional[Dict[str, Any]]:
    """将 catalog option id + 全局/模型级 API Key 解析为 DeepSeekChatClient 可用配置。"""
    opt = get_catalog_option(option_id)
    if not opt:
        return None

    creds = get_custom_model_runtime_credentials(option_id)
    api_key = str(creds.get("api_key") or "").strip()
    base_url = str(creds.get("base_url") or "").strip()
    if not api_key or not base_url:
        return None

    thinking_raw = opt.get("thinking") if isinstance(opt.get("thinking"), dict) else {}
    thinking = {
        "enabled": bool(thinking_raw.get("enabled", False)),
        "reasoning_effort": normalize_reasoning_effort(thinking_raw.get("reasoning_effort", "high")),
    }
    temperature = resolve_catalog_temperature(opt)

    cfg: Dict[str, Any] = {
        "id": str(opt.get("id") or "").strip(),
        "label": str(opt.get("label") or opt.get("id") or "").strip(),
        "provider": "openai_compat",
        "api_key": api_key,
        "api_key_env": "",
        "base_url": base_url,
        "model": str(opt.get("model") or "").strip(),
        "stream": bool(opt.get("stream", True)),
        "timeout": float(opt.get("timeout", 300)),
        "max_retries": int(opt.get("max_retries", 3)),
        "max_tokens": opt.get("max_tokens", 8192),
        "temperature": temperature,
        "supports_temperature": temperature is not None,
        "model_series": str(opt.get("model_series") or "openai_compat").strip(),
        "thinking": thinking,
    }
    return finalize_llm_model_row(cfg)
