"""Read-only workspace usage reporting and explicitly confirmed cache cleanup."""

from __future__ import annotations

import json
import os
import shutil
import threading
import time
from copy import deepcopy
from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Sequence


DEFAULT_POLICY: Dict[str, int] = {
    "rollback_snapshots_per_novel": 10,
    "rollback_max_mb_per_novel": 500,
    "trace_keep_days": 30,
    "workflow_runs_keep": 50,
    "workflow_data_backups_keep": 5,
    "pet_temp_keep_days": 7,
}

SUPPORTED_CATEGORIES = {
    "rollback_snapshots",
    "trace",
    "workflow_runs",
    "workflow_data_backups",
    "pet_temp",
}

_REPORT_CACHE_TTL_SECONDS = 5.0
_report_cache_lock = threading.Lock()
_report_cache: Dict[str, tuple[float, Dict[str, Any]]] = {}


@dataclass(frozen=True)
class CleanupCandidate:
    category: str
    path: str
    size_bytes: int
    reason: str


def _inside_workspace(path: str, workspace_root: str) -> bool:
    root = os.path.realpath(os.path.abspath(workspace_root))
    target = os.path.realpath(os.path.abspath(path))
    try:
        return os.path.commonpath((root, target)) == root and target != root
    except ValueError:
        return False


def _path_stats(path: str) -> tuple[int, int]:
    """Return bytes/files without following directory symlinks."""
    if not os.path.lexists(path):
        return 0, 0
    if os.path.islink(path):
        return 0, 0
    if os.path.isfile(path):
        try:
            return os.path.getsize(path), 1
        except OSError:
            return 0, 0
    total_bytes = 0
    total_files = 0
    for root, dirs, files in os.walk(path, followlinks=False):
        dirs[:] = [
            item
            for item in dirs
            if not os.path.islink(os.path.join(root, item))
        ]
        for filename in files:
            full = os.path.join(root, filename)
            if os.path.islink(full):
                continue
            try:
                total_bytes += os.path.getsize(full)
                total_files += 1
            except OSError:
                continue
    return total_bytes, total_files


def _entry_mtime(path: str) -> float:
    try:
        return os.path.getmtime(path)
    except OSError:
        return 0.0


def _entries(path: str) -> List[str]:
    if not os.path.isdir(path):
        return []
    try:
        return [
            os.path.join(path, item)
            for item in os.listdir(path)
            if not item.startswith(".")
        ]
    except OSError:
        return []


def _candidate(category: str, path: str, reason: str) -> CleanupCandidate:
    size_bytes, _files = _path_stats(path)
    return CleanupCandidate(category, path, size_bytes, reason)


def _rollback_candidates(workspace_root: str, policy: Dict[str, int]) -> List[CleanupCandidate]:
    novels_root = os.path.join(workspace_root, "novels")
    keep = max(1, int(policy["rollback_snapshots_per_novel"]))
    max_bytes = max(1, int(policy["rollback_max_mb_per_novel"])) * 1024 * 1024
    candidates: List[CleanupCandidate] = []
    for novel_dir in _entries(novels_root):
        root = os.path.join(novel_dir, "data", "backups", "rollback_snapshots")
        snapshots = sorted(_entries(root), key=_entry_mtime, reverse=True)
        if not snapshots:
            continue
        selected: set[str] = set(snapshots[keep:])
        retained_bytes = 0
        for index, path in enumerate(snapshots):
            size, _ = _path_stats(path)
            if index >= keep:
                continue
            if index > 0 and retained_bytes + size > max_bytes:
                selected.add(path)
            else:
                retained_bytes += size
        for path in snapshots:
            if path in selected:
                candidates.append(
                    _candidate(
                        "rollback_snapshots",
                        path,
                        f"每本保留最新 {keep} 份，且不超过 {policy['rollback_max_mb_per_novel']} MB",
                    )
                )
    return candidates


def _trace_references(trace_root: str) -> set[str]:
    referenced: set[str] = set()
    for path in _entries(trace_root):
        name = os.path.basename(path)
        if not (name.startswith("trace_") and name.endswith(".jsonl")):
            continue
        try:
            with open(path, "r", encoding="utf-8") as stream:
                for line in stream:
                    try:
                        payload = json.loads(line)
                    except (json.JSONDecodeError, ValueError):
                        continue
                    meta = ((payload.get("trace") or {}).get("meta") or {})
                    for key in ("request_blob", "response_blob"):
                        rel = str(meta.get(key) or "").replace("\\", "/")
                        if rel.startswith("blobs/"):
                            referenced.add(rel)
        except OSError:
            continue
    return referenced


def _trace_candidates(workspace_root: str, policy: Dict[str, int], now: float) -> List[CleanupCandidate]:
    root = os.path.join(workspace_root, "Trace")
    cutoff = now - max(1, int(policy["trace_keep_days"])) * 86400
    candidates: List[CleanupCandidate] = []
    for path in _entries(root):
        name = os.path.basename(path)
        if name.startswith("trace_") and name.endswith(".jsonl") and _entry_mtime(path) < cutoff:
            candidates.append(
                _candidate("trace", path, f"追踪索引超过 {policy['trace_keep_days']} 天")
            )
    referenced = _trace_references(root)
    blobs = os.path.join(root, "blobs")
    for path in _entries(blobs):
        rel = f"blobs/{os.path.basename(path)}"
        if rel not in referenced and _entry_mtime(path) < cutoff:
            candidates.append(
                _candidate("trace", path, f"无索引引用且超过 {policy['trace_keep_days']} 天")
            )
    return candidates


def _keep_newest_candidates(
    root: str,
    *,
    category: str,
    keep: int,
    reason: str,
) -> List[CleanupCandidate]:
    entries = sorted(_entries(root), key=_entry_mtime, reverse=True)
    return [_candidate(category, path, reason) for path in entries[max(0, keep):]]


def _pet_temp_candidates(
    workspace_root: str,
    policy: Dict[str, int],
    now: float,
) -> List[CleanupCandidate]:
    root = os.path.join(workspace_root, "workflow_pet", "temp")
    cutoff = now - max(1, int(policy["pet_temp_keep_days"])) * 86400
    return [
        _candidate(
            "pet_temp",
            path,
            f"工作流宠物临时数据超过 {policy['pet_temp_keep_days']} 天",
        )
        for path in _entries(root)
        if _entry_mtime(path) < cutoff
    ]


def build_cleanup_plan(
    workspace_root: str,
    *,
    categories: Sequence[str] | None = None,
    policy: Dict[str, int] | None = None,
    now: float | None = None,
) -> List[CleanupCandidate]:
    selected = set(categories or SUPPORTED_CATEGORIES)
    unknown = selected - SUPPORTED_CATEGORIES
    if unknown:
        raise ValueError(f"不支持的清理类别：{', '.join(sorted(unknown))}")
    cfg = dict(DEFAULT_POLICY)
    if policy:
        for key in cfg:
            if key in policy:
                cfg[key] = max(1, int(policy[key]))
    current_time = float(now if now is not None else time.time())
    result: List[CleanupCandidate] = []
    if "rollback_snapshots" in selected:
        result.extend(_rollback_candidates(workspace_root, cfg))
    if "trace" in selected:
        result.extend(_trace_candidates(workspace_root, cfg, current_time))
    if "workflow_runs" in selected:
        keep = cfg["workflow_runs_keep"]
        result.extend(
            _keep_newest_candidates(
                os.path.join(workspace_root, "workflow_runs"),
                category="workflow_runs",
                keep=keep,
                reason=f"工作流运行记录仅保留最新 {keep} 份",
            )
        )
    if "workflow_data_backups" in selected:
        keep = cfg["workflow_data_backups_keep"]
        result.extend(
            _keep_newest_candidates(
                os.path.join(workspace_root, "workflow_data", "backups"),
                category="workflow_data_backups",
                keep=keep,
                reason=f"工作流数据备份仅保留最新 {keep} 份",
            )
        )
    if "pet_temp" in selected:
        result.extend(_pet_temp_candidates(workspace_root, cfg, current_time))
    deduped: Dict[str, CleanupCandidate] = {}
    for item in result:
        if _inside_workspace(item.path, workspace_root):
            deduped[os.path.realpath(item.path)] = item
    return sorted(deduped.values(), key=lambda item: (item.category, item.path))


def workspace_usage(workspace_root: str) -> Dict[str, Any]:
    category_paths: Dict[str, Iterable[str]] = {
        "novels": [os.path.join(workspace_root, "novels")],
        "trace": [os.path.join(workspace_root, "Trace")],
        "workflow_runs": [os.path.join(workspace_root, "workflow_runs")],
        "workflow_data": [os.path.join(workspace_root, "workflow_data")],
        "workflow_pet": [os.path.join(workspace_root, "workflow_pet")],
        "brainstorm": [
            os.path.join(workspace_root, "brainstorm_sessions"),
            os.path.join(workspace_root, "outline_draft_sessions"),
        ],
    }
    categories: Dict[str, Dict[str, int]] = {}
    categorized_bytes = 0
    categorized_files = 0
    categorized_top_names: set[str] = set()
    for name, paths in category_paths.items():
        size = 0
        files = 0
        for path in paths:
            categorized_top_names.add(os.path.basename(path))
            path_size, path_files = _path_stats(path)
            size += path_size
            files += path_files
        categories[name] = {"bytes": size, "files": files}
        categorized_bytes += size
        categorized_files += files
    # 分类目录已经完整扫描过；只统计剩余顶层项，避免再递归扫描整个 workspace。
    other_bytes = 0
    other_files = 0
    try:
        root_entries = os.listdir(workspace_root)
    except OSError:
        root_entries = []
    for entry in root_entries:
        if entry in categorized_top_names:
            continue
        path_bytes, path_files = _path_stats(os.path.join(workspace_root, entry))
        other_bytes += path_bytes
        other_files += path_files
    total_bytes = categorized_bytes + other_bytes
    total_files = categorized_files + other_files
    categories["other"] = {
        "bytes": other_bytes,
        "files": other_files,
    }
    return {
        "workspace_root": os.path.abspath(workspace_root),
        "total_bytes": total_bytes,
        "total_files": total_files,
        "categories": categories,
        "policy": dict(DEFAULT_POLICY),
    }


def invalidate_workspace_report_cache(workspace_root: str | None = None) -> None:
    """在实际清理后丢弃短时统计缓存。"""
    with _report_cache_lock:
        if workspace_root is None:
            _report_cache.clear()
        else:
            _report_cache.pop(os.path.realpath(os.path.abspath(workspace_root)), None)


def workspace_maintenance_report(
    workspace_root: str,
    *,
    max_age_seconds: float = _REPORT_CACHE_TTL_SECONDS,
) -> Dict[str, Any]:
    """合并空间占用与清理预览，并对页面重复请求做短时单航班缓存。"""
    cache_key = os.path.realpath(os.path.abspath(workspace_root))
    max_age = max(0.0, float(max_age_seconds))
    with _report_cache_lock:
        now = time.monotonic()
        cached = _report_cache.get(cache_key)
        if cached and now - cached[0] <= max_age:
            return deepcopy(cached[1])
        report = {
            **workspace_usage(workspace_root),
            "cleanup_preview": cleanup_workspace(workspace_root, dry_run=True),
        }
        _report_cache[cache_key] = (time.monotonic(), report)
        return deepcopy(report)


def cleanup_workspace(
    workspace_root: str,
    *,
    categories: Sequence[str] | None = None,
    dry_run: bool = True,
    confirm: bool = False,
    policy: Dict[str, int] | None = None,
) -> Dict[str, Any]:
    if not dry_run and not confirm:
        raise ValueError("实际清理必须显式设置 confirm=true")
    plan = build_cleanup_plan(
        workspace_root,
        categories=categories,
        policy=policy,
    )
    removed: List[Dict[str, Any]] = []
    failed: List[Dict[str, str]] = []
    for item in plan:
        row = {
            "category": item.category,
            "path": os.path.relpath(item.path, workspace_root).replace("\\", "/"),
            "bytes": item.size_bytes,
            "reason": item.reason,
        }
        if dry_run:
            removed.append(row)
            continue
        if not _inside_workspace(item.path, workspace_root):
            failed.append({"path": row["path"], "error": "路径超出 workspace"})
            continue
        try:
            if os.path.isdir(item.path) and not os.path.islink(item.path):
                shutil.rmtree(item.path)
            else:
                os.remove(item.path)
            removed.append(row)
        except OSError as exc:
            failed.append({"path": row["path"], "error": str(exc)})
    result = {
        "dry_run": bool(dry_run),
        "candidate_count": len(plan),
        "candidate_bytes": sum(item.size_bytes for item in plan),
        "items": removed,
        "failed": failed,
    }
    if not dry_run:
        invalidate_workspace_report_cache(workspace_root)
    return result
