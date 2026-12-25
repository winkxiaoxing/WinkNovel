"""状态追踪补录：将 trace_suggestions 合并进已有追踪记录（不重跑 state_update）。"""

from __future__ import annotations

import copy
from datetime import datetime
from typing import Any, Dict, List, Optional, Set, Tuple

# 合法顶层字段；其余（如误写的「林父」「赵震」）会在落盘前清理
_TRACE_ENTRY_SCHEMA_KEYS: Set[str] = {
    "chapter",
    "created_at",
    "patched_at",
    "chapter_title",
    "chapter_synopsis",
    "trace_summary",
    "character_updates",
    "resolved_entities",
    "foreshadow_changes",
    "current_plot",
    "opening_reference",
}


def _get_by_path(obj: Dict[str, Any], path: str) -> Tuple[Any, Optional[str]]:
    parts = [p for p in str(path or "").strip().split(".") if p]
    if not parts:
        return None, None
    cur: Any = obj
    for key in parts[:-1]:
        if not isinstance(cur, dict):
            return None, None
        cur = cur.get(key)
    if not isinstance(cur, dict):
        return None, None
    return cur, parts[-1]


def _set_by_path(obj: Dict[str, Any], path: str, value: Any) -> bool:
    parts = [p for p in str(path or "").strip().split(".") if p]
    if not parts:
        return False
    cur: Any = obj
    for key in parts[:-1]:
        if key not in cur or not isinstance(cur.get(key), dict):
            cur[key] = {}
        cur = cur[key]
    cur[parts[-1]] = value
    return True


def _normalize_character_row(value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    name = str(value.get("name") or "").strip()
    if not name:
        return None
    importance = str(value.get("importance") or "minor").strip().lower()
    if importance not in ("core", "major", "minor"):
        if "核心" in importance:
            importance = "core"
        elif "重要" in importance or importance == "major":
            importance = "major"
        else:
            importance = "minor"
    return {
        "name": name,
        "importance": importance,
        "event": str(value.get("event") or "")[:40],
        "location": str(value.get("location") or ""),
        "status": str(value.get("status") or ""),
        "power_level": str(value.get("power_level") or ""),
        "body_state": str(value.get("body_state") or ""),
        "relationships": [
            str(x).strip() for x in (value.get("relationships") or []) if str(x).strip()
        ][:4],
    }


def _sync_trace_summary_aliases(trace_entry: Dict[str, Any]) -> None:
    """新旧字段互相同步，便于前端与下游 Agent 读取。"""
    summary = trace_entry.get("trace_summary")
    if not isinstance(summary, dict):
        return
    mainline = str(summary.get("章末态势") or summary.get("主线") or "").strip()
    if mainline:
        summary["章末态势"] = mainline
        summary["主线"] = mainline
    synopsis = str(
        trace_entry.get("chapter_synopsis")
        or summary.get("本章情节")
        or ""
    ).strip()
    if synopsis:
        trace_entry["chapter_synopsis"] = synopsis
        summary["本章情节"] = synopsis


def _normalize_trace_entry_shape(trace_entry: Dict[str, Any]) -> None:
    """修复历史脏数据：character_updates 误写成对象、顶层野生 key 等。"""
    cu = trace_entry.get("character_updates")
    if isinstance(cu, dict):
        row = _normalize_character_row(cu)
        trace_entry["character_updates"] = [row] if row else []
    elif not isinstance(cu, list):
        trace_entry["character_updates"] = []

    for key in list(trace_entry.keys()):
        if key not in _TRACE_ENTRY_SCHEMA_KEYS:
            trace_entry.pop(key, None)

    _sync_trace_summary_aliases(trace_entry)


def _rebuild_trace_summary_stats(trace_entry: Dict[str, Any]) -> None:
    chars = trace_entry.get("character_updates")
    if not isinstance(chars, list):
        return
    counts = {"core": 0, "major": 0, "minor": 0}
    priority_names: List[str] = []
    for row in chars:
        if not isinstance(row, dict):
            continue
        imp = str(row.get("importance") or "minor")
        if imp in counts:
            counts[imp] += 1
        if imp in ("core", "major"):
            nm = str(row.get("name") or "").strip()
            if nm and nm not in priority_names:
                priority_names.append(nm)
    summary = trace_entry.setdefault("trace_summary", {})
    if not isinstance(summary, dict):
        summary = {}
        trace_entry["trace_summary"] = summary
    summary["角色变更数"] = counts
    summary["高优先角色"] = priority_names[:5]


_ALLOWED_TARGET_ROOTS = (
    "chapter_synopsis",
    "trace_summary",
    "character_updates",
    "resolved_entities",
    "foreshadow_changes",
    # 兼容旧字段（前端展示已隐藏，但仍允许写入旧数据；不允许 Agent 在新输出里使用）
    "current_plot",
    "opening_reference",
)


def _apply_one_patch(trace_entry: Dict[str, Any], patch: Dict[str, Any]) -> Optional[str]:
    target = str(patch.get("target") or "").strip()
    op = str(patch.get("op") or "set").strip().lower()
    value = patch.get("value")
    if not target:
        return "缺少 target"

    # 防御性校验：target 根字段必须在白名单内，避免 Agent 写出像 "林父" / "赵震" 这种顶层野生字段
    root = target.split(".", 1)[0]
    if root not in _ALLOWED_TARGET_ROOTS:
        return (
            f"非法 target 根字段：{root}（必须以 {'/'.join(_ALLOWED_TARGET_ROOTS[:5])} 等开头；"
            "禁止用实体名作为顶层 key）"
        )

    if target == "character_updates" and op == "append":
        row = _normalize_character_row(value)
        if not row:
            return "character_updates 需有效对象"
        chars = trace_entry.setdefault("character_updates", [])
        if not isinstance(chars, list):
            chars = []
            trace_entry["character_updates"] = chars
        if any(str(c.get("name") or "") == row["name"] for c in chars if isinstance(c, dict)):
            for c in chars:
                if isinstance(c, dict) and str(c.get("name") or "") == row["name"]:
                    c.update(row)
                    break
        else:
            chars.append(row)
        _rebuild_trace_summary_stats(trace_entry)
        return None

    parent, leaf = _get_by_path(trace_entry, target)
    if parent is None or leaf is None:
        return f"无效路径: {target}"

    if op == "append":
        if isinstance(parent.get(leaf), list):
            if isinstance(value, list):
                parent[leaf].extend(value)
            else:
                parent[leaf].append(value)
        elif isinstance(parent.get(leaf), str):
            parent[leaf] = str(parent.get(leaf) or "") + str(value or "")
        else:
            parent[leaf] = value
    elif op == "prepend" and isinstance(parent.get(leaf), str):
        parent[leaf] = str(value or "") + str(parent.get(leaf) or "")
    elif op == "set":
        parent[leaf] = value
    else:
        return f"不支持的操作: {op}"

    if target.startswith("trace_summary."):
        _sync_trace_summary_aliases(trace_entry)
    if target == "chapter_synopsis":
        summary = trace_entry.setdefault("trace_summary", {})
        if isinstance(summary, dict):
            summary["本章情节"] = str(value or "").strip()

    return None


def apply_trace_suggestions(
    trace_entry: Dict[str, Any],
    suggestions: List[Dict[str, Any]],
) -> Tuple[Dict[str, Any], List[str]]:
    """将补录项合并进追踪记录副本，返回 (新记录, 错误列表)。"""
    entry = copy.deepcopy(trace_entry)
    _normalize_trace_entry_shape(entry)
    errors: List[str] = []
    applied = 0
    for i, patch in enumerate(suggestions or []):
        if not isinstance(patch, dict):
            errors.append(f"第{i + 1}项：格式无效")
            continue
        err = _apply_one_patch(entry, patch)
        if err:
            errors.append(f"第{i + 1}项：{err}")
        else:
            applied += 1
    if applied == 0 and errors:
        return entry, errors
    _normalize_trace_entry_shape(entry)
    _sync_trace_summary_aliases(entry)
    entry["patched_at"] = datetime.now().isoformat()
    return entry, errors
