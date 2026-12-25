"""工作流元数据：模板统计、安装记录、运行历史（本地 JSON 落盘）。"""

from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend.novel_manager import WORKSPACE_ROOT

_SCHEMA_VERSION = 1


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _meta_dir() -> str:
    path = os.path.join(WORKSPACE_ROOT, "workflow_meta")
    os.makedirs(path, exist_ok=True)
    return path


def _stats_path() -> str:
    return os.path.join(_meta_dir(), "template_stats.json")


def _runs_path() -> str:
    return os.path.join(_meta_dir(), "workflow_runs.json")


def atomic_write_json(path: str, data: Dict[str, Any]) -> None:
    """临时文件 + rename，避免半截 JSON。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(
        dir=os.path.dirname(path),
        prefix=".tmp_",
        suffix=".json",
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _read_json(path: str) -> Dict[str, Any]:
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _load_stats_store() -> Dict[str, Any]:
    data = _read_json(_stats_path())
    if not data:
        return {"schema_version": _SCHEMA_VERSION, "templates": {}}
    data.setdefault("schema_version", _SCHEMA_VERSION)
    data.setdefault("templates", {})
    return data


def _save_stats_store(data: Dict[str, Any]) -> None:
    data["schema_version"] = _SCHEMA_VERSION
    atomic_write_json(_stats_path(), data)


def _load_runs_store() -> Dict[str, Any]:
    data = _read_json(_runs_path())
    if not data:
        return {"schema_version": _SCHEMA_VERSION, "runs": []}
    data.setdefault("schema_version", _SCHEMA_VERSION)
    data.setdefault("runs", [])
    return data


def _save_runs_store(data: Dict[str, Any]) -> None:
    data["schema_version"] = _SCHEMA_VERSION
    atomic_write_json(_runs_path(), data)


def get_template_stats(template_id: str) -> Dict[str, Any]:
    tid = str(template_id or "").strip()
    store = _load_stats_store()
    entry = store.get("templates", {}).get(tid) or {}
    return {
        "template_id": tid,
        "install_count": int(entry.get("install_count") or 0),
        "rating_avg": float(entry.get("rating_avg") or 4.5),
        "rating_count": int(entry.get("rating_count") or 0),
        "updated_at": entry.get("updated_at") or "",
    }


def list_all_template_stats() -> Dict[str, Dict[str, Any]]:
    store = _load_stats_store()
    out: Dict[str, Dict[str, Any]] = {}
    for tid in store.get("templates") or {}:
        out[tid] = get_template_stats(tid)
    return out


def record_template_install(template_id: str, *, novel_name: str = "") -> Dict[str, Any]:
    tid = str(template_id or "").strip()
    if not tid:
        raise ValueError("template_id 不能为空")
    store = _load_stats_store()
    templates = store.setdefault("templates", {})
    entry = dict(templates.get(tid) or {})
    entry["install_count"] = int(entry.get("install_count") or 0) + 1
    entry["updated_at"] = _now_iso()
    if novel_name:
        novels = list(entry.get("novels") or [])
        if novel_name not in novels:
            novels.append(novel_name)
        entry["novels"] = novels[-50:]
    entry.setdefault("rating_avg", 4.5)
    entry.setdefault("rating_count", 0)
    templates[tid] = entry
    _save_stats_store(store)
    return get_template_stats(tid)


def record_workflow_run(
    *,
    workflow_id: str,
    novel_id: str = "",
    status: str = "done",
    started_at: str = "",
    ended_at: str = "",
    run_id: str = "",
) -> Dict[str, Any]:
    store = _load_runs_store()
    runs: List[Dict[str, Any]] = list(store.get("runs") or [])
    now = _now_iso()
    record = {
        "run_id": str(run_id or f"run_{int(datetime.now(timezone.utc).timestamp() * 1000)}"),
        "workflow_id": str(workflow_id or "").strip(),
        "novel_id": str(novel_id or "").strip(),
        "status": str(status or "done"),
        "started_at": started_at or now,
        "ended_at": ended_at or now,
    }
    runs.insert(0, record)
    store["runs"] = runs[:200]
    _save_runs_store(store)
    return record


def get_workflow_last_run(workflow_id: str) -> Optional[str]:
    wid = str(workflow_id or "").strip()
    if not wid:
        return None
    store = _load_runs_store()
    for r in store.get("runs") or []:
        if str(r.get("workflow_id") or "") == wid:
            return r.get("ended_at") or r.get("started_at") or None
    return None


def get_novel_last_run(novel_id: str) -> Optional[str]:
    nid = str(novel_id or "").strip()
    if not nid:
        return None
    store = _load_runs_store()
    for r in store.get("runs") or []:
        if str(r.get("novel_id") or "") == nid:
            return r.get("ended_at") or r.get("started_at") or None
    return None
