"""工作流用户数据：workspace 真相源、浏览器旧数据迁移与健康检查。"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import threading
import uuid
from copy import deepcopy
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend.novel_manager import WORKSPACE_ROOT
from backend.workflow_meta_store import atomic_write_json

SCHEMA_VERSION = 1
_SAFE_ID = re.compile(r"^[\w\-\u4e00-\u9fff]{1,128}$")
_SAFE_JSON_FILENAME = re.compile(r"^[\w\-\u4e00-\u9fff]{1,128}\.json$")
_LOCK = threading.RLock()
_SECTION_NAMES = {
    "snippets",
    "asset_folders",
    "workflow_groups",
    "activity",
    "drafts",
    "preferences",
}


class WorkflowDataCorruption(RuntimeError):
    def __init__(self, path: str, message: str) -> None:
        super().__init__(message)
        self.path = path


class WorkflowDataRevisionConflict(ValueError):
    def __init__(self, section: str, server_revision: int, client_revision: int) -> None:
        super().__init__(f"{section} 已在其他窗口更新")
        self.section = section
        self.server_revision = server_revision
        self.client_revision = client_revision


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _saved_at_ms(value: Any) -> int:
    """草稿 savedAt 以毫秒时间戳为准；兼容误写入的 ISO 字符串。"""
    if value is None or value == "":
        return 0
    if isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        return int(value)
    text = str(value).strip()
    if not text:
        return 0
    try:
        return int(float(text))
    except (TypeError, ValueError):
        pass
    normalized = text.replace("Z", "+00:00")
    try:
        return int(datetime.fromisoformat(normalized).timestamp() * 1000)
    except ValueError:
        return 0


def _root() -> str:
    path = os.path.join(WORKSPACE_ROOT, "workflow_data")
    os.makedirs(path, exist_ok=True)
    return path


def _data_path() -> str:
    return os.path.join(_root(), "user_data.json")


def _manifest_path() -> str:
    return os.path.join(_root(), "manifest.json")


def _backup_dir() -> str:
    path = os.path.join(_root(), "backups")
    os.makedirs(path, exist_ok=True)
    return path


# user_data 快照仅作迁移/导入回退；不自动膨胀。与维护策略默认一致。
_MAX_USER_DATA_BACKUPS = 5


def _prune_user_data_backups(keep: int = _MAX_USER_DATA_BACKUPS) -> None:
    root = _backup_dir()
    try:
        names = [name for name in os.listdir(root) if name.endswith(".json")]
    except OSError:
        return
    entries = sorted(
        (os.path.join(root, name) for name in names),
        key=lambda path: os.path.getmtime(path) if os.path.isfile(path) else 0.0,
        reverse=True,
    )
    retain = max(1, int(keep or _MAX_USER_DATA_BACKUPS))
    for path in entries[retain:]:
        try:
            os.remove(path)
        except OSError:
            pass


def _default_sections() -> Dict[str, Any]:
    return {
        "snippets": [],
        "asset_folders": {
            "folders": [{"id": "folder_default", "name": "未分类", "color": "#64748b", "system": True}],
            "assignments": {},
        },
        "workflow_groups": {
            "groups": [
                {"id": "default", "name": "默认", "color": "#8b5cf6"},
                {"id": "daily", "name": "日更连载", "color": "#14b8a6"},
                {"id": "premium", "name": "精品打磨", "color": "#f59e0b"},
            ],
            "assignments": {},
            "favorites": [],
        },
        "activity": {
            "recent": [],
            "runs": [],
            "usage": {},
            "assetRecent": [],
            "assetUsage": {},
            "nodeTypeRecent": [],
            "snippetRecent": [],
            "events": [],
        },
        "drafts": {},
        "preferences": {
            "hidden_official": {"presets": [], "assets": [], "nodes": []},
            "deleted_catalog_templates": [],
            "chapter_write_modes": {},
        },
    }


def _new_store(workspace_id: str = "") -> Dict[str, Any]:
    sections = _default_sections()
    return {
        "schema_version": SCHEMA_VERSION,
        "workspace_id": workspace_id or f"ws_{uuid.uuid4().hex}",
        "revision": 1,
        "section_revisions": {key: 1 for key in sections},
        "sections": sections,
        "migration_receipts": [],
        "created_at": _now_iso(),
        "updated_at": _now_iso(),
    }


def _read_json_strict(path: str) -> Dict[str, Any]:
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as file:
            value = json.load(file)
    except Exception as exc:
        raise WorkflowDataCorruption(path, f"工作流数据文件损坏：{os.path.basename(path)}") from exc
    if not isinstance(value, dict):
        raise WorkflowDataCorruption(path, f"工作流数据格式错误：{os.path.basename(path)}")
    return value


def _normalize_store(raw: Dict[str, Any]) -> Dict[str, Any]:
    if not raw:
        return _new_store()
    version = int(raw.get("schema_version") or 0)
    if version > SCHEMA_VERSION:
        raise WorkflowDataCorruption(_data_path(), f"工作流数据版本 {version} 高于当前支持版本 {SCHEMA_VERSION}")
    out = dict(raw)
    defaults = _default_sections()
    sections = out.get("sections") if isinstance(out.get("sections"), dict) else {}
    for key, default in defaults.items():
        if key not in sections or not isinstance(sections.get(key), type(default)):
            sections[key] = deepcopy(default)
    out["sections"] = sections
    out["schema_version"] = SCHEMA_VERSION
    out["workspace_id"] = str(out.get("workspace_id") or f"ws_{uuid.uuid4().hex}")
    out["revision"] = max(1, int(out.get("revision") or 1))
    revisions = out.get("section_revisions") if isinstance(out.get("section_revisions"), dict) else {}
    out["section_revisions"] = {key: max(1, int(revisions.get(key) or 1)) for key in defaults}
    out["migration_receipts"] = list(out.get("migration_receipts") or [])[-100:]
    out.setdefault("created_at", _now_iso())
    out.setdefault("updated_at", _now_iso())
    return out


def _manifest_for(store: Dict[str, Any], *, last_backup: str = "") -> Dict[str, Any]:
    sections = store.get("sections") or {}
    counts = {
        "snippets": len(sections.get("snippets") or []),
        "asset_folders": len((sections.get("asset_folders") or {}).get("folders") or []),
        "workflow_groups": len((sections.get("workflow_groups") or {}).get("groups") or []),
        "activity_events": len((sections.get("activity") or {}).get("events") or []),
        "drafts": len(sections.get("drafts") or {}),
    }
    previous = {}
    try:
        previous = _read_json_strict(_manifest_path())
    except WorkflowDataCorruption:
        previous = {}
    return {
        "schema_version": SCHEMA_VERSION,
        "application_version": "1.0.0",
        "workspace_id": store["workspace_id"],
        "revision": store["revision"],
        "section_revisions": dict(store.get("section_revisions") or {}),
        "substores": {
            "user_data": SCHEMA_VERSION,
            "workflows": 1,
            "workflow_assets": 1,
            "workflow_runs": 2,
        },
        "counts": counts,
        "data_checksum": _fingerprint(store.get("sections") or {}),
        "updated_at": store.get("updated_at") or _now_iso(),
        "last_backup": last_backup or previous.get("last_backup") or "",
        "last_migration": (store.get("migration_receipts") or [{}])[-1].get("at", ""),
    }


def _save_store(store: Dict[str, Any], *, last_backup: str = "") -> Dict[str, Any]:
    store["schema_version"] = SCHEMA_VERSION
    store["updated_at"] = _now_iso()
    atomic_write_json(_data_path(), store)
    # 写后回读，防止磁盘/序列化问题被当成成功。
    verified = _read_json_strict(_data_path())
    if int(verified.get("revision") or 0) != int(store.get("revision") or 0):
        raise IOError("工作流数据写后校验失败")
    atomic_write_json(_manifest_path(), _manifest_for(store, last_backup=last_backup))
    return deepcopy(store)


def load_user_data() -> Dict[str, Any]:
    with _LOCK:
        raw = _read_json_strict(_data_path())
        store = _normalize_store(raw)
        if not raw:
            return _save_store(store)
        return deepcopy(store)


def _fingerprint(value: Any) -> str:
    payload = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _safe_item_id(value: Any, fallback: str) -> str:
    item_id = str(value or "").strip()
    return item_id if item_id and _SAFE_ID.match(item_id) else fallback


def _merge_object_list(server: List[Dict[str, Any]], local: List[Dict[str, Any]], prefix: str) -> tuple[List[Dict[str, Any]], Dict[str, Any]]:
    result = [dict(item) for item in server if isinstance(item, dict)]
    by_id = {str(item.get("id") or ""): item for item in result if item.get("id")}
    summary: Dict[str, Any] = {
        "found": len(local or []),
        "imported": 0,
        "updated": 0,
        "skipped": 0,
        "conflicted": 0,
        "invalid": 0,
        "object_ids": {"imported": [], "skipped": [], "conflicted": [], "invalid": []},
    }
    for index, raw in enumerate(local or []):
        if not isinstance(raw, dict):
            summary["invalid"] += 1
            summary["object_ids"]["invalid"].append(f"index:{index}")
            continue
        item = deepcopy(raw)
        item_id = _safe_item_id(item.get("id"), f"{prefix}_{index}_{_fingerprint(item)[:8]}")
        item["id"] = item_id
        existing = by_id.get(item_id)
        if existing is None:
            result.append(item)
            by_id[item_id] = item
            summary["imported"] += 1
            summary["object_ids"]["imported"].append(item_id)
        elif _fingerprint(existing) == _fingerprint(item):
            summary["skipped"] += 1
            summary["object_ids"]["skipped"].append(item_id)
        else:
            copy_id = _safe_item_id(f"{item_id}_local_{_fingerprint(item)[:8]}", f"{prefix}_{uuid.uuid4().hex[:12]}")
            item["id"] = copy_id
            item["migration_conflict_of"] = item_id
            result.append(item)
            by_id[copy_id] = item
            summary["conflicted"] += 1
            summary["object_ids"]["conflicted"].append(copy_id)
    return result, summary


def _merge_organizer(server: Dict[str, Any], local: Dict[str, Any], list_key: str) -> tuple[Dict[str, Any], Dict[str, Any]]:
    out = deepcopy(server) if isinstance(server, dict) else {}
    merged, summary = _merge_object_list(
        list(out.get(list_key) or []),
        list((local or {}).get(list_key) or []),
        list_key.rstrip("s") or "item",
    )
    out[list_key] = merged
    valid_ids = {str(item.get("id") or "") for item in merged}
    assignments = dict(out.get("assignments") or {})
    for object_id, group_id in dict((local or {}).get("assignments") or {}).items():
        if str(group_id) in valid_ids and object_id not in assignments:
            assignments[str(object_id)] = str(group_id)
    out["assignments"] = assignments
    if list_key == "groups":
        out["favorites"] = sorted(set(out.get("favorites") or []) | set((local or {}).get("favorites") or []))
    return out, summary


def _merge_activity(server: Dict[str, Any], local: Dict[str, Any]) -> Dict[str, Any]:
    out = deepcopy(server) if isinstance(server, dict) else {}
    local = local if isinstance(local, dict) else {}
    for key in ("recent", "runs", "assetRecent", "nodeTypeRecent", "snippetRecent"):
        rows = [row for row in list(out.get(key) or []) + list(local.get(key) or []) if isinstance(row, dict)]
        seen = set()
        unique = []
        for row in sorted(rows, key=lambda x: str(x.get("at") or ""), reverse=True):
            identity = str(row.get("id") or row.get("workflowId") or _fingerprint(row))
            if identity in seen:
                continue
            seen.add(identity)
            unique.append(row)
        out[key] = unique[:200 if key == "runs" else 50]
    for key in ("usage", "assetUsage"):
        counts = dict(out.get(key) or {})
        for item_id, count in dict(local.get(key) or {}).items():
            counts[str(item_id)] = max(int(counts.get(str(item_id)) or 0), int(count or 0))
        out[key] = counts
    out["events"] = list(out.get("events") or [])[-1000:]
    return out


def bootstrap_user_data(local_sections: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """幂等导入浏览器旧数据，并返回 workspace 权威数据。"""
    local = local_sections if isinstance(local_sections, dict) else {}
    digest = _fingerprint(local)
    with _LOCK:
        store = _normalize_store(_read_json_strict(_data_path()))
        receipts = list(store.get("migration_receipts") or [])
        if local and not any(item.get("fingerprint") == digest for item in receipts):
            backup = create_backup_locked(store, reason="browser_migration")
            sections = store["sections"]
            summary: Dict[str, Any] = {}
            local_snippets = local.get("snippets") if isinstance(local.get("snippets"), list) else []
            local_asset_folders = local.get("asset_folders") if isinstance(local.get("asset_folders"), dict) else {}
            local_workflow_groups = local.get("workflow_groups") if isinstance(local.get("workflow_groups"), dict) else {}
            local_drafts = local.get("drafts") if isinstance(local.get("drafts"), dict) else {}
            sections["snippets"], summary["snippets"] = _merge_object_list(
                sections.get("snippets") or [], local_snippets, "snippet"
            )
            sections["asset_folders"], summary["asset_folders"] = _merge_organizer(
                sections.get("asset_folders") or {}, local_asset_folders, "folders"
            )
            sections["workflow_groups"], summary["workflow_groups"] = _merge_organizer(
                sections.get("workflow_groups") or {}, local_workflow_groups, "groups"
            )
            local_activity = local.get("activity") if isinstance(local.get("activity"), dict) else {}
            sections["activity"] = _merge_activity(sections.get("activity") or {}, local_activity)
            summary["activity"] = {
                "found": sum(len(local_activity.get(key) or []) for key in ("recent", "runs", "assetRecent", "nodeTypeRecent", "snippetRecent")),
                "imported": "merged",
            }
            drafts = dict(sections.get("drafts") or {})
            draft_imported = []
            draft_skipped = []
            for workflow_id, draft in local_drafts.items():
                current = drafts.get(workflow_id) or {}
                if _saved_at_ms((draft or {}).get("savedAt")) > _saved_at_ms(current.get("savedAt")):
                    normalized_draft = dict(draft or {})
                    normalized_draft["savedAt"] = _saved_at_ms(normalized_draft.get("savedAt"))
                    drafts[str(workflow_id)] = normalized_draft
                    draft_imported.append(str(workflow_id))
                else:
                    draft_skipped.append(str(workflow_id))
            sections["drafts"] = drafts
            summary["drafts"] = {
                "found": len(local_drafts),
                "imported": len(draft_imported),
                "skipped": len(draft_skipped),
                "object_ids": {"imported": draft_imported, "skipped": draft_skipped},
            }
            preferences = dict(sections.get("preferences") or {})
            local_preferences = local.get("preferences") if isinstance(local.get("preferences"), dict) else {}
            hidden = dict(preferences.get("hidden_official") or {})
            local_hidden = local_preferences.get("hidden_official") if isinstance(local_preferences.get("hidden_official"), dict) else {}
            for key in ("presets", "assets", "nodes"):
                hidden[key] = sorted(set(hidden.get(key) or []) | set(local_hidden.get(key) or []))
            preferences["hidden_official"] = hidden
            preferences["deleted_catalog_templates"] = sorted(
                set(preferences.get("deleted_catalog_templates") or [])
                | set(local_preferences.get("deleted_catalog_templates") or [])
            )
            chapter_modes = dict(preferences.get("chapter_write_modes") or {})
            for novel_name, mode in dict(local_preferences.get("chapter_write_modes") or {}).items():
                chapter_modes.setdefault(
                    str(novel_name),
                    "workflow" if str(mode) == "workflow" else "traditional",
                )
            preferences["chapter_write_modes"] = chapter_modes
            sections["preferences"] = preferences
            summary["preferences"] = {
                "found": sum(len(value or {}) if isinstance(value, dict) else len(value or []) for value in local_preferences.values()),
                "imported": "merged",
            }
            store["revision"] += 1
            for key in _SECTION_NAMES:
                store["section_revisions"][key] = int(store["section_revisions"].get(key) or 1) + 1
            receipt = {
                "fingerprint": digest,
                "at": _now_iso(),
                "backup": backup,
                "summary": summary,
            }
            store["migration_receipts"] = (receipts + [receipt])[-100:]
            store = _save_store(store, last_backup=backup)
            return {**store, "migration": receipt}
        if not os.path.isfile(_data_path()):
            store = _save_store(store)
        return deepcopy(store)


def update_section(section: str, value: Any, *, base_revision: Optional[int] = None) -> Dict[str, Any]:
    name = str(section or "").strip()
    if name not in _SECTION_NAMES:
        raise ValueError("未知工作流数据分区")
    with _LOCK:
        store = _normalize_store(_read_json_strict(_data_path()))
        server_revision = int(store["section_revisions"].get(name) or 1)
        if base_revision is not None and int(base_revision) != server_revision:
            raise WorkflowDataRevisionConflict(name, server_revision, int(base_revision))
        expected_type = type(_default_sections()[name])
        if not isinstance(value, expected_type):
            raise ValueError(f"{name} 数据格式错误")
        normalized_value = deepcopy(value)
        if name == "drafts":
            now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
            ttl_ms = 7 * 24 * 60 * 60 * 1000
            normalized_value = {
                str(workflow_id): {
                    **draft,
                    "savedAt": _saved_at_ms(draft.get("savedAt")),
                }
                for workflow_id, draft in normalized_value.items()
                if isinstance(draft, dict)
                and 0 <= now_ms - _saved_at_ms(draft.get("savedAt")) <= ttl_ms
                and str(draft.get("snapshot") or "")
            }
        if name == "activity":
            # 浏览器只缓存展示所需的最近记录；服务端事件是售后审计账本，
            # 不能被一次旧缓存回写清空。
            server_events = list((store["sections"].get("activity") or {}).get("events") or [])
            incoming_events = list(normalized_value.get("events") or [])
            by_id = {
                str(item.get("event_id") or _fingerprint(item)): item
                for item in server_events + incoming_events
                if isinstance(item, dict)
            }
            normalized_value["events"] = list(by_id.values())[-1000:]
        store["sections"][name] = normalized_value
        store["section_revisions"][name] = server_revision + 1
        store["revision"] += 1
        saved = _save_store(store)
        return {
            "section": name,
            "value": deepcopy(saved["sections"][name]),
            "section_revision": saved["section_revisions"][name],
            "revision": saved["revision"],
            "updated_at": saved["updated_at"],
        }


def record_operation_event(event: Dict[str, Any]) -> Dict[str, Any]:
    raw = dict(event or {})
    entry = {
        "event_id": str(raw.get("event_id") or f"evt_{uuid.uuid4().hex}"),
        "at": str(raw.get("at") or _now_iso()),
        "action": str(raw.get("action") or "unknown")[:64],
        "object_type": str(raw.get("object_type") or "")[:64],
        "object_id": str(raw.get("object_id") or "")[:128],
        "object_revision": raw.get("object_revision"),
        "run_id": str(raw.get("run_id") or "")[:128],
        "result": str(raw.get("result") or "ok")[:32],
        "error_code": str(raw.get("error_code") or "")[:96],
    }
    with _LOCK:
        store = _normalize_store(_read_json_strict(_data_path()))
        activity = dict(store["sections"].get("activity") or {})
        events = list(activity.get("events") or [])
        if not any(item.get("event_id") == entry["event_id"] for item in events):
            events.append(entry)
        activity["events"] = events[-1000:]
        store["sections"]["activity"] = activity
        store["section_revisions"]["activity"] += 1
        store["revision"] += 1
        _save_store(store)
    return entry


def create_backup_locked(store: Dict[str, Any], *, reason: str) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    filename = f"user_data_{stamp}_{re.sub(r'[^a-zA-Z0-9_-]', '_', reason)[:32]}.json"
    path = os.path.join(_backup_dir(), filename)
    atomic_write_json(path, deepcopy(store))
    _prune_user_data_backups()
    return os.path.relpath(path, WORKSPACE_ROOT)


def create_backup(reason: str = "manual") -> str:
    with _LOCK:
        store = _normalize_store(_read_json_strict(_data_path()))
        relative = create_backup_locked(store, reason=reason)
        atomic_write_json(_manifest_path(), _manifest_for(store, last_backup=relative))
        return relative


def export_workflow_data(*, include_runs: bool = False) -> Dict[str, Any]:
    store = load_user_data()
    package: Dict[str, Any] = {
        "format": "winknovel-workflow-data",
        "schema_version": SCHEMA_VERSION,
        "exported_at": _now_iso(),
        "manifest": _manifest_for(store),
        "user_data": store,
        "workflows": [],
        "assets": [],
    }
    for folder, key in (("workflows", "workflows"), ("workflow_assets", "assets")):
        root = os.path.join(WORKSPACE_ROOT, folder)
        for filename in sorted(os.listdir(root)) if os.path.isdir(root) else []:
            if not filename.endswith(".json"):
                continue
            # 备份包不能把损坏对象静默漏掉，否则会制造“导出成功”的错误安全感。
            package[key].append({"filename": filename, "data": _read_json_strict(os.path.join(root, filename))})
    if include_runs:
        package["runs"] = []
        root = os.path.join(WORKSPACE_ROOT, "workflow_runs")
        for filename in sorted(os.listdir(root)) if os.path.isdir(root) else []:
            if filename.endswith(".json"):
                package["runs"].append({"filename": filename, "data": _read_json_strict(os.path.join(root, filename))})
    package["checksum"] = _fingerprint({key: value for key, value in package.items() if key != "checksum"})
    return package


def import_workflow_data(package: Dict[str, Any], *, conflict_mode: str = "copy") -> Dict[str, Any]:
    """校验并导入迁移包；落盘前保存当前完整包，默认冲突保留副本。"""
    raw = deepcopy(package) if isinstance(package, dict) else {}
    if raw.get("format") != "winknovel-workflow-data":
        raise ValueError("不是 WinkNovel 工作流迁移包")
    supplied_checksum = str(raw.get("checksum") or "")
    actual_checksum = _fingerprint({key: value for key, value in raw.items() if key != "checksum"})
    if not supplied_checksum or supplied_checksum != actual_checksum:
        raise ValueError("迁移包校验失败，文件可能不完整或已被修改")
    mode = str(conflict_mode or "copy").strip().lower()
    if mode not in {"copy", "skip", "replace"}:
        raise ValueError("conflict_mode 仅支持 copy、skip、replace")
    package_bytes = len(json.dumps(raw, ensure_ascii=False).encode("utf-8"))
    if shutil.disk_usage(WORKSPACE_ROOT).free < max(1024 * 1024, package_bytes * 2):
        raise ValueError("workspace 可用磁盘空间不足，导入尚未开始")
    prepared: Dict[str, List[Dict[str, Any]]] = {"assets": [], "workflows": []}
    for key in prepared:
        for index, entry in enumerate(raw.get(key) or []):
            if not isinstance(entry, dict) or not isinstance(entry.get("data"), dict):
                raise ValueError(f"{key}[{index}] 数据格式错误")
            filename = str(entry.get("filename") or "").strip()
            if not _SAFE_JSON_FILENAME.fullmatch(filename):
                raise ValueError(f"{key}[{index}] 文件名非法")
            prepared[key].append({"filename": filename, "data": deepcopy(entry["data"])})

    with _LOCK:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
        backup_path = os.path.join(_backup_dir(), f"before_import_{stamp}.json")
        atomic_write_json(backup_path, export_workflow_data(include_runs=False))
        report: Dict[str, Any] = {
            "backup": os.path.relpath(backup_path, WORKSPACE_ROOT),
            "conflict_mode": mode,
            "workflows": {"imported": 0, "skipped": 0, "conflicted": 0, "replaced": 0},
            "assets": {"imported": 0, "skipped": 0, "conflicted": 0, "replaced": 0},
        }

        for key, folder in (("assets", "workflow_assets"), ("workflows", "workflows")):
            root = os.path.join(WORKSPACE_ROOT, folder)
            os.makedirs(root, exist_ok=True)
            for entry in prepared[key]:
                filename = entry["filename"]
                incoming = deepcopy(entry["data"])
                path = os.path.join(root, filename)
                if not os.path.isfile(path):
                    atomic_write_json(path, incoming)
                    report[key]["imported"] += 1
                    continue
                existing = _read_json_strict(path)
                if _fingerprint(existing) == _fingerprint(incoming) or mode == "skip":
                    report[key]["skipped"] += 1
                    continue
                if mode == "replace":
                    atomic_write_json(path, incoming)
                    report[key]["replaced"] += 1
                    continue
                stem = filename[:-5]
                copy_id = _safe_item_id(
                    f"{stem}_import_{_fingerprint(incoming)[:8]}",
                    f"import_{uuid.uuid4().hex[:12]}",
                )
                incoming["id"] = copy_id
                incoming["migration_conflict_of"] = str(existing.get("id") or stem)
                atomic_write_json(os.path.join(root, f"{copy_id}.json"), incoming)
                report[key]["conflicted"] += 1

        user_data = raw.get("user_data") if isinstance(raw.get("user_data"), dict) else {}
        imported_sections = user_data.get("sections") if isinstance(user_data.get("sections"), dict) else {}
        merged = bootstrap_user_data(imported_sections)
        report["workspace_id"] = merged.get("workspace_id") or ""
        report["revision"] = merged.get("revision") or 0
        report["user_data_migration"] = merged.get("migration") or {"skipped": True}
        record_operation_event({
            "action": "import",
            "object_type": "workflow_data",
            "object_id": str(raw.get("manifest", {}).get("workspace_id") or "package"),
            "result": "ok",
        })
        return report


def workflow_data_health() -> Dict[str, Any]:
    corrupt: List[str] = []
    counts: Dict[str, int] = {}
    files_to_check = [_data_path(), _manifest_path()]
    for folder in ("workflows", "workflow_assets", "workflow_runs"):
        root = os.path.join(WORKSPACE_ROOT, folder)
        names = [name for name in os.listdir(root) if name.endswith(".json")] if os.path.isdir(root) else []
        counts[folder] = len(names)
        files_to_check.extend(os.path.join(root, name) for name in names)
    for path in files_to_check:
        if not os.path.isfile(path):
            continue
        try:
            _read_json_strict(path)
        except WorkflowDataCorruption:
            corrupt.append(os.path.relpath(path, WORKSPACE_ROOT))
    failed_runs: List[Dict[str, Any]] = []
    runs_root = os.path.join(WORKSPACE_ROOT, "workflow_runs")
    if os.path.isdir(runs_root):
        for filename in sorted(os.listdir(runs_root)):
            if not filename.endswith(".json"):
                continue
            try:
                run = _read_json_strict(os.path.join(runs_root, filename))
            except WorkflowDataCorruption:
                continue
            if str(run.get("status") or "") in {"error", "interrupted"}:
                failed_runs.append({
                    "run_id": str(run.get("run_id") or filename[:-5]),
                    "workflow_id": str(run.get("workflow_id") or ""),
                    "status": str(run.get("status") or ""),
                    "error_code": str(run.get("error_code") or ""),
                    "resumable": bool(run.get("resumable")),
                })
    store: Dict[str, Any] = {}
    try:
        store = load_user_data()
    except WorkflowDataCorruption:
        pass
    sections = store.get("sections") or {}
    asset_ids = set()
    asset_root = os.path.join(WORKSPACE_ROOT, "workflow_assets")
    if os.path.isdir(asset_root):
        asset_ids = {name[:-5] for name in os.listdir(asset_root) if name.endswith(".json")}
    assignments = (sections.get("asset_folders") or {}).get("assignments") or {}
    orphan_assets = sorted(asset_id for asset_id in assignments if asset_id not in asset_ids)
    manifest = {}
    try:
        manifest = _read_json_strict(_manifest_path())
    except WorkflowDataCorruption:
        pass
    return {
        "ok": not corrupt and not orphan_assets,
        "workspace_path": WORKSPACE_ROOT,
        "workspace_id": store.get("workspace_id") or manifest.get("workspace_id") or "",
        "schema_version": store.get("schema_version") or manifest.get("schema_version") or 0,
        "revision": store.get("revision") or 0,
        "counts": {**counts, **(manifest.get("counts") or {})},
        "corrupt_files": corrupt,
        "orphan_asset_assignments": orphan_assets,
        "failed_runs": failed_runs[-50:],
        "last_backup": manifest.get("last_backup") or "",
        "updated_at": manifest.get("updated_at") or "",
    }
