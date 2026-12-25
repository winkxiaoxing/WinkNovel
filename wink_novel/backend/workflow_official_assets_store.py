"""官方创作组件：从 config/workflow_assets 读取完整节点快照。

每个组件 JSON 保存完整节点信息（nodeType / config / Prompt 等），
加载时直接读文件，不再从工作流模板实时派生。
用户资产仍保存在 work_space/workflow_assets。
"""

from __future__ import annotations

import json
import os
import re
from copy import deepcopy
from typing import Any, Dict, List, Optional

from utils.paths import get_resource_path, get_writable_config

_SAFE_ID = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
_VALID_ROOT_GROUPS = frozenset({"input", "transform", "judge", "editor", "character"})
_NODE_TYPE_TO_ROOT = {
    "text_input": "input",
    "style_samples": "input",
    "transform_agent": "transform",
    "scene_context": "transform",
    "editor_agent": "editor",
    "judge_agent": "judge",
    "character_agent": "character",
}


def _assets_dir() -> str:
    return get_resource_path("config/workflow_assets")


def _read_json(path: str) -> Optional[Dict[str, Any]]:
    if not path or not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def load_official_assets_manifest() -> Dict[str, Any]:
    bundled = os.path.join(_assets_dir(), "manifest.json")
    data = _read_json(bundled)
    if not data:
        data = _read_json(get_writable_config("config/workflow_assets/manifest.json"))
    if not isinstance(data, dict):
        return {
            "schema_version": 3,
            "revision": 1,
            "source": "official_component_snapshots",
            "assets": [],
        }
    return data


def _manifest_filenames() -> List[str]:
    names: List[str] = []
    for entry in load_official_assets_manifest().get("assets") or []:
        if isinstance(entry, str):
            filename = entry
        elif isinstance(entry, dict):
            filename = str(entry.get("file") or "")
        else:
            continue
        filename = os.path.basename(filename)
        if filename.endswith(".json") and filename != "manifest.json":
            names.append(filename)
    return names


def _infer_root_group(node_type: str, explicit: str = "") -> str:
    root = str(explicit or "").strip()
    if root in _VALID_ROOT_GROUPS:
        return root
    return _NODE_TYPE_TO_ROOT.get(str(node_type or "").strip(), "transform")


def _normalize_official_asset(raw: Dict[str, Any], *, default_id: str = "") -> Optional[Dict[str, Any]]:
    aid = str(raw.get("id") or default_id or "").strip()
    if not aid or not _SAFE_ID.match(aid):
        return None
    node_type = str(raw.get("nodeType") or raw.get("node_type") or "").strip()
    name = str(raw.get("name") or "").strip()
    if not node_type or not name:
        return None
    config = raw.get("config")
    if not isinstance(config, dict):
        config = {}
    origin = raw.get("origin")
    if not isinstance(origin, dict):
        origin = {}
    return {
        "id": aid,
        "name": name,
        "nodeType": node_type,
        "rootGroup": _infer_root_group(node_type, str(raw.get("rootGroup") or raw.get("root_group") or "")),
        "description": str(raw.get("description") or ""),
        "genre": str(raw.get("genre") or "general").strip() or "general",
        "folderId": "",
        "config": deepcopy(config),
        "favorite": False,
        "schema_version": max(1, int(raw.get("schema_version") or 2)),
        "revision": max(1, int(raw.get("revision") or 1)),
        "source": "official",
        "isOfficial": True,
        "catalog_visible": raw.get("catalog_visible") is not False,
        "featured": bool(raw.get("featured")),
        "origin": {
            "template_id": str(origin.get("template_id") or ""),
            "workflow_name": str(origin.get("workflow_name") or ""),
            "node_id": str(origin.get("node_id") or ""),
        },
        "created_at": str(raw.get("created_at") or ""),
        "updated_at": str(raw.get("updated_at") or ""),
    }


def _load_official_assets() -> List[Dict[str, Any]]:
    root = _assets_dir()
    assets: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for filename in _manifest_filenames():
        data = _read_json(os.path.join(root, filename))
        if not data:
            continue
        asset = _normalize_official_asset(data, default_id=filename[:-5])
        if not asset:
            continue
        aid = asset["id"]
        if aid in seen:
            continue
        seen.add(aid)
        assets.append(asset)
    return assets


def get_official_asset_ids(*, catalog_visible_only: bool = False) -> List[str]:
    return [
        str(asset["id"])
        for asset in _load_official_assets()
        if not catalog_visible_only or asset.get("catalog_visible")
    ]


def load_official_asset(asset_id: str) -> Optional[Dict[str, Any]]:
    aid = str(asset_id or "").strip()
    if not aid or not _SAFE_ID.match(aid):
        return None
    for asset in _load_official_assets():
        if asset.get("id") == aid:
            return deepcopy(asset)
    return None


def list_official_assets(*, catalog_visible_only: bool = True) -> List[Dict[str, Any]]:
    return [
        deepcopy(asset)
        for asset in _load_official_assets()
        if not catalog_visible_only or asset.get("catalog_visible")
    ]
