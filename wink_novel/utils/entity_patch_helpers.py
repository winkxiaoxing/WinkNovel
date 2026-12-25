"""实体卡片手动补全：校验并应用 entity_fields patch。"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Tuple

PROTECTED_ENTITY_FIELDS = frozenset({
    "entity_id", "entity_type", "timeline", "created_at",
    "first_appearance", "last_appearance",
})

_ENTITY_CARD_SCHEMA_KEYS = frozenset({
    "entity_id", "entity_type", "name", "importance",
    "first_appearance", "last_appearance", "lifecycle_status",
    "cooling_since", "resolved_event", "current_state", "timeline",
    "key_attributes", "summary", "created_at", "updated_at",
    "lifecycle_manual", "abilities", "power_level", "speech_templates",
})


_ENTITY_FIELD_ALIASES = {
    "摘要": "summary",
    "简介": "summary",
    "实体摘要": "summary",
    "角色描述": "key_attributes.description",
    "描述": "key_attributes.description",
    "身份": "key_attributes.role",
    "角色": "key_attributes.role",
    "关系": "current_state.relationships",
    "人际关系": "current_state.relationships",
    "地点": "current_state.location",
    "状态": "current_state.status",
    "身体": "current_state.body_state",
    "身体状况": "current_state.body_state",
    "修为": "current_state.power_level",
}


def _clean_entity_field_path(raw: str) -> str:
    k = str(raw or "").strip()
    k = re.sub(r"^\*+|\*+$", "", k)
    k = k.strip("`").strip()
    k = re.sub(r"<[^>]+>", "", k)
    k = re.sub(r"\s+", "", k)
    return _ENTITY_FIELD_ALIASES.get(k, k)


def _assign_entity_field_path(target: Dict[str, Any], field_path: str, value: Any) -> None:
    path = _clean_entity_field_path(field_path)
    if not path or value is None:
        return
    parts = [p for p in path.split(".") if p]
    if not parts:
        return
    top = parts[0]
    if top in ("key_attributes", "current_state") and len(parts) >= 2:
        sub = ".".join(parts[1:])
        bucket = target.setdefault(top, {})
        if isinstance(bucket, dict):
            bucket[sub] = value
        return
    if len(parts) == 1:
        target[top] = value


def repair_entity_card_malformed_keys(card: Dict[str, Any]) -> bool:
    """将 **current_state.body_state** 等误写顶层 key 迁回正确嵌套字段。"""
    if not isinstance(card, dict):
        return False
    changed = False
    for key in list(card.keys()):
        cleaned = _clean_entity_field_path(key)
        if not cleaned:
            card.pop(key, None)
            changed = True
            continue
        if key == cleaned:
            continue
        val = card.pop(key, None)
        if val is None:
            changed = True
            continue
        _assign_entity_field_path(card, cleaned, val)
        changed = True
    return changed


def normalize_entity_fields(patch: Any) -> Dict[str, Any]:
    if not isinstance(patch, dict):
        return {}
    out: Dict[str, Any] = {}
    for key, val in patch.items():
        k = _clean_entity_field_path(str(key or ""))
        if not k or k in PROTECTED_ENTITY_FIELDS:
            continue
        if k in ("key_attributes", "current_state") and isinstance(val, dict):
            cleaned = {str(sk): sv for sk, sv in val.items() if str(sk).strip()}
            if cleaned:
                bucket = out.setdefault(k, {})
                if isinstance(bucket, dict):
                    bucket.update(cleaned)
                else:
                    out[k] = cleaned
        elif "." in k:
            _assign_entity_field_path(out, k, val)
        elif val is not None and str(val).strip():
            out[k] = val
    return out


def flatten_applied_entity_field_paths(fields: Dict[str, Any]) -> List[str]:
    paths: List[str] = []
    for key, val in (fields or {}).items():
        if key in ("key_attributes", "current_state") and isinstance(val, dict):
            for sub in val:
                paths.append(f"{key}.{sub}")
        else:
            paths.append(str(key))
    return paths


def validate_entity_patch(entity_id: str, entity_fields: Any) -> Tuple[bool, str, Dict[str, Any]]:
    eid = str(entity_id or "").strip()
    if not eid:
        return False, "entity_id 不能为空", {}
    fields = normalize_entity_fields(entity_fields)
    if not fields:
        return False, "entity_fields 无有效字段", {}
    return True, "", fields


def apply_entity_patch(
    entity_manager,
    entity_id: str,
    entity_type: str,
    entity_fields: Dict[str, Any],
) -> Dict[str, Any]:
    """应用实体字段 patch，返回更新后的卡片摘要。"""
    ok, err, fields = validate_entity_patch(entity_id, entity_fields)
    if not ok:
        raise ValueError(err)
    card = entity_manager.get_entity_card(entity_id, entity_type)
    if not card:
        raise ValueError(f"实体不存在：{entity_id}")
    if not entity_manager.patch_entity_fields(entity_id, fields):
        raise ValueError("实体字段更新失败")
    updated = entity_manager.get_entity_card(entity_id, entity_type) or {}
    applied_keys: List[str] = flatten_applied_entity_field_paths(fields)
    return {
        "entity_id": entity_id,
        "entity_type": entity_type or updated.get("entity_type") or "",
        "applied_fields": applied_keys,
        "entity_card": updated,
    }
