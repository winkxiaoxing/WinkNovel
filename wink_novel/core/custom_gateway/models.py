from __future__ import annotations

import json
import os
import re
from datetime import datetime
from typing import Any, Dict, List, Optional, Set

from utils.atomic_io import atomic_write_json
from utils.paths import get_writable_config

CUSTOM_GROUP = {
    "id": "custom",
    "label": "手动添加",
    "order": -1,
}


def _models_store_path() -> str:
    return get_writable_config("config/custom_gateway_models.json")


def _now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _read_store() -> Dict[str, Any]:
    fp = _models_store_path()
    if not os.path.isfile(fp):
        return {"models": []}
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return {"models": []}
    if not isinstance(data, dict):
        return {"models": []}
    models = data.get("models")
    if not isinstance(models, list):
        data["models"] = []
    return data


def _write_store(data: Dict[str, Any]) -> None:
    fp = _models_store_path()
    atomic_write_json(fp, data, keep_last_good=False)


def _slug_custom_option_id(model_name: str, existing_ids: Set[str]) -> str:
    base = re.sub(r"[^\w.\-:+]", "-", str(model_name or "").strip())
    base = re.sub(r"-+", "-", base).strip("-") or "model"
    candidate = f"custom-{base}"
    if candidate not in existing_ids:
        return candidate
    i = 2
    while f"{candidate}-{i}" in existing_ids:
        i += 1
    return f"{candidate}-{i}"


def _raw_models() -> List[Dict[str, Any]]:
    store = _read_store()
    out: List[Dict[str, Any]] = []
    for item in store.get("models") or []:
        if isinstance(item, dict) and str(item.get("model") or "").strip():
            out.append(dict(item))
    return out


def _norm_model_name(model_name: str) -> str:
    return str(model_name or "").strip()


def _norm_base_url(base_url: str) -> str:
    from core.gateway_catalog import normalize_custom_base_url

    return normalize_custom_base_url(str(base_url or "").strip())


def _norm_reasoning_effort(value: Any) -> str:
    from core.llm_registry import normalize_reasoning_effort

    return normalize_reasoning_effort(value)


def _mask_api_key(key: str) -> str:
    k = str(key or "").strip()
    if not k:
        return ""
    if len(k) <= 8:
        return "********"
    return f"{k[:4]}…{k[-4:]}"


def _find_raw_model(option_id: str) -> Optional[Dict[str, Any]]:
    oid = str(option_id or "").strip()
    if not oid:
        return None
    for item in _raw_models():
        if str(item.get("id") or "").strip() == oid:
            return dict(item)
    return None


def _resolve_row_api_key(row: Dict[str, Any], *, incoming: Optional[str] = None) -> str:
    cleaned = str(incoming if incoming is not None else row.get("api_key") or "").strip()
    if cleaned in ("", "********", "****"):
        return str(row.get("api_key") or "").strip()
    return cleaned


def _to_list_row(raw: Dict[str, Any]) -> Dict[str, Any]:
    model = _norm_model_name(raw.get("model"))
    base_url = _norm_base_url(raw.get("base_url") or "")
    api_key = str(raw.get("api_key") or "").strip()
    thinking_enabled = bool(raw.get("thinking_enabled", False))
    return {
        "id": str(raw.get("id") or "").strip(),
        "model": model,
        "label": str(raw.get("label") or model).strip() or model,
        "base_url": base_url,
        "api_key_hint": _mask_api_key(api_key),
        "has_own_api_key": bool(api_key),
        "uses_default_connection": not base_url and not api_key,
        "thinking_enabled": thinking_enabled,
        "reasoning_effort": _norm_reasoning_effort(raw.get("reasoning_effort", "high")),
        "added_at": str(raw.get("added_at") or "").strip(),
    }


def _to_catalog_option(raw: Dict[str, Any]) -> Dict[str, Any]:
    oid = str(raw.get("id") or "").strip()
    model = _norm_model_name(raw.get("model"))
    label = str(raw.get("label") or model or oid).strip() or model
    base_url = _norm_base_url(raw.get("base_url") or "")
    has_own_key = bool(str(raw.get("api_key") or "").strip())
    thinking_enabled = bool(raw.get("thinking_enabled", False))
    reasoning_effort = _norm_reasoning_effort(raw.get("reasoning_effort", "high"))
    return {
        "id": oid,
        "group": CUSTOM_GROUP["id"],
        "model": model,
        "label": label,
        "model_series": "openai_compat",
        "thinking_enabled": thinking_enabled,
        "thinking": {
            "enabled": thinking_enabled,
            "reasoning_effort": reasoning_effort,
        },
        "status": "active",
        "source": "manual",
        "synced_at": str(raw.get("added_at") or "").strip(),
        "owned_by": "custom",
        "base_url": base_url,
        "has_own_api_key": has_own_key,
        "uses_default_connection": not base_url and not has_own_key,
    }


def list_custom_model_options() -> List[Dict[str, Any]]:
    return [_to_catalog_option(item) for item in _raw_models()]


def list_custom_models_payload() -> Dict[str, Any]:
    rows = [_to_list_row(item) for item in _raw_models()]
    return {"models": rows, "count": len(rows)}


def get_custom_model_runtime_credentials(option_id: str) -> Dict[str, Any]:
    """读取自定义模型独立渠道配置（供 resolve_catalog_option_config 使用）。"""
    row = _find_raw_model(option_id)
    if not row:
        return {}
    return {
        "base_url": _norm_base_url(row.get("base_url") or ""),
        "api_key": str(row.get("api_key") or "").strip(),
        "thinking_enabled": bool(row.get("thinking_enabled", False)),
        "reasoning_effort": _norm_reasoning_effort(row.get("reasoning_effort", "high")),
    }


def get_custom_model_option(option_id: str) -> Optional[Dict[str, Any]]:
    oid = str(option_id or "").strip()
    if not oid:
        return None
    for item in _raw_models():
        if str(item.get("id") or "").strip() == oid:
            return _to_catalog_option(item)
    return None


def is_custom_model_id(option_id: str) -> bool:
    return get_custom_model_option(option_id) is not None


def add_custom_model(
    *,
    model: str,
    label: str = "",
    base_url: str = "",
    api_key: str = "",
    thinking_enabled: bool = False,
    reasoning_effort: str = "high",
) -> Dict[str, Any]:
    model_name = _norm_model_name(model)
    if not model_name:
        raise ValueError("请填写模型名称")
    if len(model_name) > 200:
        raise ValueError("模型名称过长（最多 200 字符）")

    norm_url = _norm_base_url(base_url)
    norm_key = str(api_key or "").strip()
    if norm_key in ("********", "****"):
        norm_key = ""
    if not norm_url:
        raise ValueError("请填写 API 地址")
    if not norm_key:
        raise ValueError("请填写 API Key")

    store = _read_store()
    models: List[Dict[str, Any]] = [
        dict(item) for item in (store.get("models") or []) if isinstance(item, dict)
    ]

    existing_ids = {str(item.get("id") or "").strip() for item in models if str(item.get("id") or "").strip()}
    oid = _slug_custom_option_id(model_name, existing_ids)
    display_label = str(label or "").strip() or model_name
    row = {
        "id": oid,
        "model": model_name,
        "label": display_label,
        "base_url": norm_url,
        "api_key": norm_key,
        "thinking_enabled": bool(thinking_enabled),
        "reasoning_effort": _norm_reasoning_effort(reasoning_effort),
        "added_at": _now_iso(),
    }
    models.append(row)
    store["models"] = models
    _write_store(store)
    return _to_catalog_option(row)


def update_custom_model(
    option_id: str,
    *,
    model: Optional[str] = None,
    label: Optional[str] = None,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    thinking_enabled: Optional[bool] = None,
    reasoning_effort: Optional[str] = None,
    clear_base_url: bool = False,
    clear_api_key: bool = False,
) -> Dict[str, Any]:
    oid = str(option_id or "").strip()
    if not oid:
        raise ValueError("缺少模型 id")

    store = _read_store()
    models: List[Dict[str, Any]] = [
        dict(item) for item in (store.get("models") or []) if isinstance(item, dict)
    ]
    target_idx = next(
        (i for i, item in enumerate(models) if str(item.get("id") or "").strip() == oid),
        -1,
    )
    if target_idx < 0:
        raise ValueError("模型不存在")

    row = dict(models[target_idx])
    next_model = _norm_model_name(model) if model is not None else _norm_model_name(row.get("model"))
    if not next_model:
        raise ValueError("请填写模型名称")
    if len(next_model) > 200:
        raise ValueError("模型名称过长（最多 200 字符）")

    row["model"] = next_model
    if label is not None:
        row["label"] = str(label or "").strip() or next_model
    elif model is not None and not str(row.get("label") or "").strip():
        row["label"] = next_model

    if clear_base_url:
        row["base_url"] = ""
    elif base_url is not None:
        row["base_url"] = _norm_base_url(base_url)

    if clear_api_key:
        row["api_key"] = ""
    elif api_key is not None:
        row["api_key"] = _resolve_row_api_key(row, incoming=api_key)

    next_url = _norm_base_url(row.get("base_url") or "")
    next_key = str(row.get("api_key") or "").strip()
    if not next_url:
        raise ValueError("请填写 API 地址")
    if not next_key:
        raise ValueError("请填写 API Key")
    row["base_url"] = next_url

    if thinking_enabled is not None:
        row["thinking_enabled"] = bool(thinking_enabled)
    if reasoning_effort is not None:
        row["reasoning_effort"] = _norm_reasoning_effort(reasoning_effort)

    models[target_idx] = row
    store["models"] = models
    _write_store(store)
    return _to_catalog_option(row)


def remove_custom_model(option_id: str) -> bool:
    oid = str(option_id or "").strip()
    if not oid:
        raise ValueError("缺少模型 id")

    store = _read_store()
    models: List[Dict[str, Any]] = [
        dict(item) for item in (store.get("models") or []) if isinstance(item, dict)
    ]
    kept = [item for item in models if str(item.get("id") or "").strip() != oid]
    if len(kept) == len(models):
        return False
    store["models"] = kept
    _write_store(store)
    return True


def has_configured_custom_models() -> bool:
    for item in _raw_models():
        if _norm_base_url(item.get("base_url") or "") and str(item.get("api_key") or "").strip():
            return True
    return False


def _format_llm_test_error(exc: Exception) -> str:
    try:
        from openai import APIStatusError

        if isinstance(exc, APIStatusError):
            body = exc.body if isinstance(getattr(exc, "body", None), dict) else {}
            err = body.get("error") if isinstance(body.get("error"), dict) else {}
            msg = str(err.get("message") or getattr(exc, "message", "") or "").strip()
            code = int(getattr(exc, "status_code", 0) or 0)
            low = msg.lower()
            if code == 402 or "insufficient balance" in low or "余额" in msg:
                return "服务商账户余额不足，请检查该模型的服务商账户"
            if code == 401 or "invalid" in low and "key" in low:
                return "API Key 无效或已过期"
            if code == 404:
                return f"模型不存在或不可用{('：' + msg) if msg else ''}"
            if msg:
                return f"API 返回错误 ({code})：{msg}"
            return f"API 返回错误 ({code})"
    except Exception:
        pass
    text = str(exc or "").strip()
    return text or "测试失败"


def test_custom_model(option_id: str) -> Dict[str, Any]:
    from core.gateway_catalog import resolve_catalog_option_config
    from core.deepseek_client import DeepSeekChatClient

    oid = str(option_id or "").strip()
    if not oid:
        raise ValueError("缺少模型 id")

    cfg = resolve_catalog_option_config(oid)
    if not cfg:
        raise ValueError("模型配置无效，请检查 API 地址、Key 与模型名称")

    client = DeepSeekChatClient(config=cfg)
    try:
        reply = client._complete_sync([{"role": "user", "content": "你好"}])
    except Exception as e:
        raise ValueError(_format_llm_test_error(e)) from e
    text = str(reply or "").strip()
    if not text:
        raise ValueError("模型未返回有效回复")
    preview = text if len(text) <= 120 else f"{text[:117]}…"
    return {
        "message": "测试成功",
        "detail": preview,
        "reply": text,
    }


def get_custom_group() -> Dict[str, Any]:
    return dict(CUSTOM_GROUP)
