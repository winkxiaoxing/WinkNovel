"""创作资产：持久化到 work_space/workflow_assets/。"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend.chapter_workflow_nodes import is_valid_node_type
from backend.novel_manager import WORKSPACE_ROOT

_SAFE_ID = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")

_NODE_TYPE_TO_ROOT = {
    "text_input": "input",
    "style_samples": "input",
    "transform_agent": "transform",
    "editor_agent": "editor",
    "judge_agent": "judge",
    "character_agent": "character",
    "write": "transform",
    "block_outline": "transform",
    "chapter_plan": "transform",
    "logic_check": "judge",
    "state_update": "transform",
    "refine": "transform",
}

_LEGACY_ROOT_TO_NEW = {
    "write": "transform",
    "plan": "transform",
    "refine": "transform",
    "state": "transform",
    "state_summary": "transform",
    "logic": "judge",
}

_VALID_ROOT_GROUPS = frozenset(
    {"input", "transform", "judge", "editor", "character"}
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _assets_dir() -> str:
    path = os.path.join(WORKSPACE_ROOT, "workflow_assets")
    os.makedirs(path, exist_ok=True)
    return path


def _read_json(path: str) -> Optional[Dict[str, Any]]:
    if not path or not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _write_json(path: str, data: Dict[str, Any]) -> None:
    from backend.workflow_meta_store import atomic_write_json
    atomic_write_json(path, data)


def _read_creative_prompt(config: Dict[str, Any]) -> str:
    cfg = config if isinstance(config, dict) else {}
    direct = str(cfg.get("creative_prompt") or "").strip()
    if direct:
        return direct
    sp = str(cfg.get("system_prompt") or "").strip()
    up = str(cfg.get("user_prompt") or "").strip()
    parts = [p for p in (sp, up) if p]
    return "\n\n".join(parts)


def _normalize_asset_config(config: Any, *, preserve_summary: bool = False) -> Dict[str, Any]:
    cfg = dict(config) if isinstance(config, dict) else {}
    creative = _read_creative_prompt(cfg)
    if creative:
        cfg["creative_prompt"] = creative
    cfg.pop("system_prompt", None)
    cfg.pop("user_prompt", None)
    if preserve_summary:
        cfg["variant"] = "summary"
    return cfg


def _infer_root_group(node_type: str, config: Optional[Dict[str, Any]] = None) -> str:
    explicit = ""
    if isinstance(config, dict):
        explicit = str(config.get("rootGroup") or "").strip()
    explicit = _LEGACY_ROOT_TO_NEW.get(explicit, explicit)
    if explicit in _VALID_ROOT_GROUPS:
        return explicit
    nt = str(node_type or "").strip()
    if nt == "state_update" and isinstance(config, dict) and config.get("variant") == "summary":
        return "transform"
    return _NODE_TYPE_TO_ROOT.get(nt, "transform")


def _normalize_asset(data: Dict[str, Any], *, default_id: str = "") -> Dict[str, Any]:
    aid = str(data.get("id") or default_id or "").strip()
    node_type = str(data.get("nodeType") or data.get("node_type") or "").strip()
    if not aid or not _SAFE_ID.match(aid):
        raise ValueError("资产 id 仅允许字母、数字、下划线与连字符")
    if not is_valid_node_type(node_type):
        raise ValueError(f"无效的节点类型：{node_type}")
    raw_root = str(data.get("rootGroup") or data.get("root_group") or "").strip()
    preserve_summary = raw_root == "state_summary" or (
        isinstance(data.get("config"), dict) and data["config"].get("variant") == "summary"
    )
    root_group = _LEGACY_ROOT_TO_NEW.get(raw_root, raw_root)
    if root_group not in _VALID_ROOT_GROUPS:
        root_group = _infer_root_group(node_type, data.get("config") if isinstance(data.get("config"), dict) else {})
    config = _normalize_asset_config(data.get("config"), preserve_summary=preserve_summary)
    return {
        "id": aid,
        "name": str(data.get("name") or aid).strip() or aid,
        "nodeType": node_type,
        "rootGroup": root_group,
        "description": str(data.get("description") or ""),
        "genre": str(data.get("genre") or "general").strip() or "general",
        "folderId": str(data.get("folderId") or data.get("folder_id") or "").strip(),
        "config": config,
        "favorite": bool(data.get("favorite")),
        "schema_version": max(1, int(data.get("schema_version") or 1)),
        "revision": max(0, int(data.get("revision") or 0)),
        "created_at": str(data.get("created_at") or _now_iso()),
        "updated_at": str(data.get("updated_at") or _now_iso()),
    }


def _asset_summary(asset: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": asset["id"],
        "name": asset.get("name") or asset["id"],
        "nodeType": asset.get("nodeType") or "",
        "rootGroup": asset.get("rootGroup") or "",
        "description": asset.get("description") or "",
        "genre": asset.get("genre") or "general",
        "folderId": asset.get("folderId") or "",
        "config": dict(asset.get("config") or {}),
        "favorite": bool(asset.get("favorite")),
        "schema_version": int(asset.get("schema_version") or 1),
        "revision": int(asset.get("revision") or 0),
        "created_at": asset.get("created_at") or "",
        "updated_at": asset.get("updated_at") or "",
    }


def list_workflow_assets() -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    root = _assets_dir()
    for fn in sorted(os.listdir(root)):
        if not fn.endswith(".json"):
            continue
        data = _read_json(os.path.join(root, fn))
        if not data:
            continue
        try:
            asset = _normalize_asset(data, default_id=fn[:-5])
        except ValueError:
            continue
        items.append(_asset_summary(asset))
    items.sort(key=lambda x: (not x.get("favorite"), x.get("updated_at") or ""), reverse=False)
    items.sort(key=lambda x: not x.get("favorite"))
    return items


def load_workflow_asset(asset_id: str) -> Optional[Dict[str, Any]]:
    aid = str(asset_id or "").strip()
    if not aid or not _SAFE_ID.match(aid):
        return None
    data = _read_json(os.path.join(_assets_dir(), f"{aid}.json"))
    if not data:
        return None
    try:
        return _normalize_asset(data, default_id=aid)
    except ValueError:
        return None


def save_workflow_asset(asset: Dict[str, Any], *, base_revision: Optional[int] = None) -> Dict[str, Any]:
    data = dict(asset or {})
    aid = str(data.get("id") or "").strip()
    if not aid:
        aid = f"asset_{int(datetime.now(timezone.utc).timestamp() * 1000)}"
        data["id"] = aid
    normalized = _normalize_asset(data, default_id=aid)
    path = os.path.join(_assets_dir(), f"{normalized['id']}.json")
    existing = _read_json(path)
    if os.path.isfile(path) and existing is None:
        raise ValueError("创作资产文件损坏，系统已停止覆盖；请先运行数据健康检查或从备份恢复")
    if existing and base_revision is not None:
        server_revision = max(1, int(existing.get("revision") or 1))
        if int(base_revision) != server_revision:
            raise ValueError(f"WORKFLOW_ASSET_REVISION_CONFLICT:{server_revision}")
    now = _now_iso()
    if existing and existing.get("created_at"):
        normalized["created_at"] = existing["created_at"]
    else:
        normalized["created_at"] = normalized.get("created_at") or now
    normalized["updated_at"] = now
    normalized["schema_version"] = 1
    normalized["revision"] = max(1, int((existing or {}).get("revision") or 0) + 1)
    _write_json(path, normalized)
    return normalized


def delete_workflow_asset(asset_id: str) -> bool:
    aid = str(asset_id or "").strip()
    if not aid:
        return False
    path = os.path.join(_assets_dir(), f"{aid}.json")
    if os.path.isfile(path):
        os.remove(path)
        return True
    return False


def import_local_assets(assets: List[Dict[str, Any]]) -> Dict[str, Any]:
    imported = 0
    skipped = 0
    for raw in assets or []:
        if not isinstance(raw, dict):
            skipped += 1
            continue
        aid = str(raw.get("id") or "").strip()
        if not aid:
            aid = f"asset_{int(datetime.now(timezone.utc).timestamp() * 1000)}_{imported}"
        path = os.path.join(_assets_dir(), f"{aid}.json")
        if os.path.isfile(path):
            skipped += 1
            continue
        try:
            save_workflow_asset({**raw, "id": aid})
            imported += 1
        except ValueError:
            skipped += 1
    return {"imported": imported, "skipped": skipped}
