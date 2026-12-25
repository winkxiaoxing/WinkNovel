"""工作流桌宠：多形象包管理与素材存盘（work_space/workflow_pet/）。"""

from __future__ import annotations

import base64
import binascii
import json
import os
import re
import shutil
import threading
import time
import uuid
from functools import wraps
from typing import Any, Dict, List, Optional, Tuple

from backend.novel_manager import WORKSPACE_ROOT

PET_STATES = ("idle", "busy", "done", "error")
PET_ACTIONS = ("walk", "rise", "fall")
PET_ANIMATION_STATES = PET_STATES + PET_ACTIONS
# 旧包文件名仍可读，导出时归并到新键。
_STATE_FILE_ALIASES = {
    "idle": ("idle",),
    "busy": ("busy", "thinking", "writing", "checking"),
    "done": ("done", "success"),
    "error": ("error",),
}
_ACTION_FILE_ALIASES = {
    "walk": ("walk",),
    "rise": ("rise", "climb"),
    "fall": ("fall", "climb"),
}
_LEGACY_ANIMATION_STATES = PET_ANIMATION_STATES + (
    "thinking", "writing", "checking", "success", "look", "sit", "poke", "react", "climb",
)
_MIME_EXT = {"image/png": "png", "image/webp": "webp", "image/gif": "gif"}
_PACK_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,40}$")
_STORE_LOCK = threading.RLock()
_CLOCK_LOCK = threading.Lock()
_LAST_UPDATED_AT_MS = 0
_DEFAULT_INTERACTION = {
    "enable_gestures": True,
    "enable_context_chatter": True,
    "redact_context_chatter": False,
    "click_opens_canvas": True,
    "drag_reply": True,
    "announce_walk": True,
    "announce_arrive": True,
    "chatter_interval_sec": 15,
    "click_line": "",
    "drag_line": "",
    "drop_line": "",
    "walk_line": "",
    "arrive_line": "",
    "idle_lines": "",
    "busy_lines": "",
    "done_lines": "",
    "error_lines": "",
    "walk_lines": "",
    "arrive_lines": "",
    "click_lines": "",
    "drag_lines": "",
    "drop_lines": "",
}
_DEFAULT_ACTIVITY_PREFERENCES = {
    # 项目内网页悬浮宠的页面活动偏好。
    "allow_walk": True,
    "position_locked": False,
    "speed": 1.0,
    "reduced_motion": False,
    "wander_interval_sec": 12,
    "walk_probability": 70,
    "walk_bout_sec": 5,
    "wander_axis": "both",
}
# 兼容旧配置键
_DEFAULT_DESKTOP_PREFERENCES = _DEFAULT_ACTIVITY_PREFERENCES


def _with_store_lock(func):
    """串行化进程内所有存储读写；RLock 允许导出函数安全嵌套。"""

    @wraps(func)
    def wrapped(*args, **kwargs):
        with _STORE_LOCK:
            return func(*args, **kwargs)

    return wrapped


def _root() -> str:
    path = os.path.join(WORKSPACE_ROOT, "workflow_pet")
    os.makedirs(path, exist_ok=True)
    return path


def _packs_root() -> str:
    """旧素材目录：仅保留读取/迁移兼容，新写入不再使用。"""
    path = os.path.join(_root(), "packs")
    os.makedirs(path, exist_ok=True)
    return path


def _prototypes_root() -> str:
    path = os.path.join(_root(), "pets", "prototype")
    os.makedirs(path, exist_ok=True)
    return path


def _actionframes_root() -> str:
    path = os.path.join(_root(), "pets", "actionframes")
    os.makedirs(path, exist_ok=True)
    return path


def _config_path() -> str:
    return os.path.join(_root(), "config.json")


def _now() -> int:
    """返回进程内严格递增的毫秒版本号，防止同秒缓存键碰撞。"""
    global _LAST_UPDATED_AT_MS
    wall_clock_ms = time.time_ns() // 1_000_000
    with _CLOCK_LOCK:
        _LAST_UPDATED_AT_MS = max(wall_clock_ms, _LAST_UPDATED_AT_MS + 1)
        return _LAST_UPDATED_AT_MS


def _touch(meta: Dict[str, Any]) -> int:
    """推进形象包版本，即使旧配置时间在未来也保证严格递增。"""
    try:
        previous = int(meta.get("updated_at") or 0)
    except (TypeError, ValueError):
        previous = 0
    value = max(_now(), previous + 1)
    meta["updated_at"] = value
    return value


def _as_bool(value: Any, fallback: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"1", "true", "yes", "on"}:
            return True
        if normalized in {"0", "false", "no", "off", ""}:
            return False
    return fallback


def _bounded_float(value: Any, fallback: float, low: float, high: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return fallback
    if parsed != parsed or parsed in (float("inf"), float("-inf")):
        return fallback
    return round(max(low, min(high, parsed)), 2)


def _bounded_int(value: Any, fallback: int, low: int, high: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return fallback
    return max(low, min(high, parsed))


def _normalize_activity_preferences(raw: Any) -> Dict[str, Any]:
    result = dict(_DEFAULT_ACTIVITY_PREFERENCES)
    if not isinstance(raw, dict):
        return result
    for key in (
        "allow_walk",
        "position_locked",
        "reduced_motion",
    ):
        if key in raw:
            result[key] = _as_bool(raw[key], bool(result[key]))
    result["speed"] = _bounded_float(raw.get("speed"), 1.0, 0.25, 2.5)
    result["wander_interval_sec"] = _bounded_int(raw.get("wander_interval_sec"), 12, 5, 180)
    result["walk_bout_sec"] = _bounded_int(raw.get("walk_bout_sec"), 5, 2, 20)
    walk_prob = raw.get("walk_probability", 70)
    try:
        parsed = float(walk_prob)
    except (TypeError, ValueError):
        parsed = 70.0
    # 兼容旧小数 0.7
    if 0 < parsed <= 1:
        parsed = parsed * 100
    result["walk_probability"] = max(0, min(100, int(round(parsed))))
    axis = str(raw.get("wander_axis") or "both").strip().lower()
    result["wander_axis"] = axis if axis in {"horizontal", "vertical", "both"} else "both"
    return result


def _normalize_desktop_preferences(raw: Any) -> Dict[str, Any]:
    """ Backward-compatible alias for older clients. """
    return _normalize_activity_preferences(raw)


def _normalize_line_pool(value: Any, *, max_lines: int = 40, max_len: int = 40) -> str:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n")
    lines = []
    for part in text.split("\n"):
        cleaned = part.strip()[:max_len]
        if cleaned:
            lines.append(cleaned)
        if len(lines) >= max_lines:
            break
    return "\n".join(lines)


def _normalize_interaction(raw: Any) -> Dict[str, Any]:
    result = dict(_DEFAULT_INTERACTION)
    if isinstance(raw, dict):
        for key in result:
            if key not in raw:
                continue
            if key.endswith("_sec"):
                try:
                    result[key] = max(5, min(60, int(raw[key])))
                except (TypeError, ValueError):
                    pass
            elif key.endswith("_lines"):
                result[key] = _normalize_line_pool(raw[key])
            elif key.endswith("_line"):
                result[key] = str(raw[key] or "").strip()[:40]
            else:
                result[key] = _as_bool(raw[key], bool(result[key]))
    return result


def _safe_pack_id(pack_id: str) -> str:
    value = str(pack_id or "").strip()
    if not _PACK_ID_RE.fullmatch(value):
        raise ValueError("形象包 ID 不合法")
    return value


def _pack_dir(pack_id: str) -> str:
    safe = _safe_pack_id(pack_id)
    path = os.path.join(_actionframes_root(), safe)
    os.makedirs(path, exist_ok=True)
    return path


def _prototype_file(pack_id: str) -> Optional[str]:
    safe = _safe_pack_id(pack_id)
    for ext in ("png", "webp", "gif"):
        path = os.path.join(_prototypes_root(), f"{safe}.{ext}")
        if os.path.isfile(path):
            return path
    return None


def _find_state_file(pack_id: str, state: str) -> Optional[str]:
    if state == "idle":
        prototype = _prototype_file(pack_id)
        if prototype:
            return prototype
    aliases = _STATE_FILE_ALIASES.get(state) or ((state,) if state in PET_STATES else ())
    if not aliases:
        return None
    folder = _pack_dir(pack_id)
    for name in aliases:
        for ext in ("png", "webp", "gif"):
            path = os.path.join(folder, f"{name}.{ext}")
            if os.path.isfile(path):
                return path
    # 开发期旧目录兼容：新写入不再使用 packs/，但已有资产仍能读取。
    legacy_folder = os.path.join(_packs_root(), pack_id)
    for name in aliases:
        for ext in ("png", "webp", "gif"):
            path = os.path.join(legacy_folder, f"{name}.{ext}")
            if os.path.isfile(path):
                return path
    return None


def _scan_pack_images(pack_id: str) -> Dict[str, str]:
    images: Dict[str, str] = {}
    for state in PET_STATES:
        filename = _find_state_file(pack_id, state)
        if filename:
            prototype_root = os.path.abspath(_prototypes_root())
            absolute = os.path.abspath(filename)
            if absolute.startswith(prototype_root + os.sep):
                images[state] = f"pets/prototype/{os.path.basename(filename)}"
            elif absolute.startswith(os.path.abspath(_actionframes_root()) + os.sep):
                images[state] = f"pets/actionframes/{pack_id}/{os.path.basename(filename)}"
            else:
                images[state] = f"packs/{pack_id}/{os.path.basename(filename)}"
    return images


def _animation_alias_names(state: str) -> Tuple[str, ...]:
    alias_map = {**_STATE_FILE_ALIASES, **_ACTION_FILE_ALIASES}
    names = alias_map.get(state)
    if names:
        return names
    return (state,)


def _animation_storage_key(animations: Dict[str, Any], state: str) -> Optional[str]:
    """配置里真实落盘的动作键（例如 UI 的 rise/fall 可能仍存为旧 climb）。"""
    if not isinstance(animations, dict):
        return None
    for name in _animation_alias_names(state):
        if isinstance(animations.get(name), dict):
            return name
    return None


def _find_animation_asset_file(pack_id: str, filename: str) -> Optional[str]:
    name = os.path.basename(str(filename or ""))
    if not name:
        return None
    for folder in (
        os.path.join(_actionframes_root(), pack_id),
        os.path.join(_packs_root(), pack_id),
    ):
        path = os.path.join(folder, name)
        if os.path.isfile(path):
            return path
    return None


def _materialize_animation_for_state(
    pack_id: str,
    animations: Dict[str, Any],
    state: str,
    storage_key: str,
    item: Dict[str, Any],
) -> Tuple[str, Dict[str, Any]]:
    """
    当 rise/fall 仍共用旧 climb 条目时，复制出独立动作文件与配置，
    避免改一侧播放参数时另一侧跟着变。
    """
    if storage_key == state:
        return state, dict(item)
    source_name = os.path.basename(str(item.get("file") or ""))
    match = re.fullmatch(r".+_animation\.(png|webp|gif)", source_name)
    if not match:
        raise ValueError("该状态还没有动作帧")
    ext = match.group(1)
    dest_name = f"{state}_animation.{ext}"
    source_path = _find_animation_asset_file(pack_id, source_name)
    if not source_path:
        raise ValueError("该状态还没有动作帧")
    dest_dir = _pack_dir(pack_id)
    dest_path = os.path.join(dest_dir, dest_name)
    if os.path.abspath(source_path) != os.path.abspath(dest_path):
        if not os.path.isfile(dest_path):
            shutil.copy2(source_path, dest_path)
        for old_ext in set(_MIME_EXT.values()):
            if old_ext == ext:
                continue
            stale = os.path.join(dest_dir, f"{state}_animation.{old_ext}")
            if os.path.isfile(stale):
                os.remove(stale)
    materialized = dict(item)
    materialized["file"] = dest_name
    animations[state] = materialized
    return state, materialized


def _scan_pack_animations(pack_id: str, meta: Optional[Dict[str, Any]] = None) -> Dict[str, Dict[str, Any]]:
    """读取形象包的序列帧配置，并过滤不存在的素材。"""
    raw = (meta or {}).get("animations") if isinstance(meta, dict) else {}
    result: Dict[str, Dict[str, Any]] = {}
    if not isinstance(raw, dict):
        return result
    folder = _pack_dir(pack_id)
    legacy_folder = os.path.join(_packs_root(), pack_id)
    alias_map = {**_STATE_FILE_ALIASES, **_ACTION_FILE_ALIASES}
    for state, aliases in alias_map.items():
        item = None
        chosen = None
        for name in aliases:
            candidate = raw.get(name)
            if isinstance(candidate, dict):
                item = candidate
                chosen = name
                break
        if not item or not chosen:
            continue
        filename = os.path.basename(str(item.get("file") or ""))
        if not re.fullmatch(rf"{chosen}_animation\.(?:png|webp|gif)", filename):
            continue
        asset_folder = folder if os.path.isfile(os.path.join(folder, filename)) else legacy_folder
        if not os.path.isfile(os.path.join(asset_folder, filename)):
            continue
        columns = _bounded_int(item.get("columns"), 1, 1, 24)
        frames = _bounded_int(item.get("frames"), columns, 1, columns)
        fps = _bounded_int(item.get("fps"), 6, 1, 10)
        result[state] = {
            "file": (f"pets/actionframes/{pack_id}/{filename}"
                     if asset_folder == folder else f"packs/{pack_id}/{filename}"),
            "columns": columns,
            "frames": frames,
            "fps": fps,
            "loop": _as_bool(item.get("loop"), True),
            "direction": "left" if item.get("direction") == "left" else "right",
        }
        source_name = os.path.basename(str(item.get("source_file") or ""))
        if re.fullmatch(rf"{chosen}_animation_source\.(?:png|webp|gif)", source_name) and os.path.isfile(os.path.join(asset_folder, source_name)):
            result[state]["source_file"] = (f"pets/actionframes/{pack_id}/{source_name}"
                                             if asset_folder == folder else f"packs/{pack_id}/{source_name}")
        if isinstance(item.get("crops"), list):
            result[state]["crops"] = item["crops"][:24]
        # 分隔后的单帧：packs/<id>/<state>_frame_01.png …
        frame_dir = os.path.join(_packs_root(), pack_id)
        frame_files: List[str] = []
        if os.path.isdir(frame_dir):
            for index in range(1, frames + 1):
                found = ""
                for ext in ("png", "webp", "gif"):
                    name = f"{state}_frame_{index:02d}.{ext}"
                    if os.path.isfile(os.path.join(frame_dir, name)):
                        found = f"packs/{pack_id}/{name}"
                        break
                if not found:
                    break
                frame_files.append(found)
            if len(frame_files) == frames:
                result[state]["frame_files"] = frame_files
    return result


def _cover_rel(pack_id: str, images: Dict[str, str]) -> str:
    for state in ("idle", "busy", "done", "error", "thinking", "writing", "success", "checking"):
        if images.get(state):
            return images[state]
    return ""


def _default() -> Dict[str, Any]:
    return {
        "name": "小墨",
        "images": {},
        "show_task": True,
        "size": "normal",
        "interaction": dict(_DEFAULT_INTERACTION),
        "activity_preferences": dict(_DEFAULT_ACTIVITY_PREFERENCES),
        "active_pack_id": "default",
        "packs": {
            "default": {
                "id": "default",
                "name": "默认形象",
                "updated_at": _now(),
            }
        },
    }


def _read_activity_preferences(data: Any) -> Dict[str, Any]:
    if not isinstance(data, dict):
        return _normalize_activity_preferences(None)
    raw = data.get("activity_preferences")
    if not isinstance(raw, dict):
        raw = data.get("desktop_preferences")
    return _normalize_activity_preferences(raw)


def _fsync_directory(path: str) -> None:
    """尽力把目录项同步到磁盘；不支持目录 fsync 的平台安全降级。"""
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
    try:
        fd = os.open(path, flags)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def _atomic_write_bytes(path: str, payload: bytes) -> None:
    """同目录落临时文件并原子替换，避免崩溃留下半张图或半份配置。"""
    folder = os.path.dirname(path)
    os.makedirs(folder, exist_ok=True)
    temp_path = os.path.join(folder, f".{os.path.basename(path)}.{uuid.uuid4().hex}.tmp")
    try:
        with open(temp_path, "xb") as file:
            file.write(payload)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temp_path, path)
        _fsync_directory(folder)
    finally:
        try:
            if os.path.exists(temp_path):
                os.remove(temp_path)
        except OSError:
            pass


def _write_config(data: Dict[str, Any]) -> bool:
    """原子保存配置；内容没有变化时不触碰磁盘和 mtime。"""
    payload = (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    path = _config_path()
    try:
        with open(path, "rb") as file:
            if file.read() == payload:
                return False
    except OSError:
        pass
    _atomic_write_bytes(path, payload)
    return True


def _recover_interrupted_pack_transactions() -> None:
    """Restore or clean directory-swap artifacts left by a process crash."""
    root = _packs_root()
    handled: set[Tuple[str, str]] = set()

    # A journal is durable before the directory swap. The config write is the
    # commit point: its pack version tells recovery whether to keep the new
    # directory or restore the known-good backup.
    for entry in list(os.listdir(root)):
        match = re.fullmatch(r"\.journal-([a-zA-Z0-9_-]{1,40})-([0-9a-f]{32})\.json", entry)
        if not match:
            continue
        pack_id, transaction_id = match.groups()
        handled.add((pack_id, transaction_id))
        journal_path = os.path.join(root, entry)
        target = os.path.join(root, pack_id)
        backup = os.path.join(root, f".backup-{pack_id}-{transaction_id}")
        staging = os.path.join(root, f".txn-{pack_id}-{transaction_id}")
        failed = os.path.join(root, f".failed-{pack_id}-{transaction_id}")
        try:
            with open(journal_path, "r", encoding="utf-8") as file:
                journal = json.load(file)
            expected_version = max(1, int(journal.get("updated_at") or 0))
            target_existed = bool(journal.get("target_existed"))
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            expected_version = 0
            target_existed = True

        persisted_version = 0
        try:
            with open(_config_path(), "r", encoding="utf-8") as file:
                persisted = json.load(file)
            persisted_version = int((((persisted.get("packs") or {}).get(pack_id) or {}).get("updated_at")) or 0)
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            persisted_version = 0

        committed = expected_version > 0 and persisted_version >= expected_version
        if committed:
            shutil.rmtree(backup, ignore_errors=True)
        else:
            if os.path.isdir(backup):
                if os.path.isdir(target):
                    os.replace(target, failed)
                os.replace(backup, target)
                shutil.rmtree(failed, ignore_errors=True)
            elif not target_existed:
                shutil.rmtree(target, ignore_errors=True)
        shutil.rmtree(staging, ignore_errors=True)
        try:
            os.remove(journal_path)
        except OSError:
            pass
        _fsync_directory(root)

    for entry in list(os.listdir(root)):
        backup_match = re.fullmatch(r"\.backup-([a-zA-Z0-9_-]{1,40})-([0-9a-f]{32})", entry)
        transaction_match = re.fullmatch(r"\.(?:txn|failed)-([a-zA-Z0-9_-]{1,40})-([0-9a-f]{32})", entry)
        path = os.path.join(root, entry)
        if os.path.islink(path) or not os.path.isdir(path):
            continue
        if backup_match:
            pack_id, transaction_id = backup_match.groups()
            if (pack_id, transaction_id) in handled:
                continue
            target = os.path.join(root, pack_id)
            # Legacy transactions had no journal. The backup is the only copy
            # known to have been committed, so prefer it even when a swapped-in
            # target also exists.
            if os.path.isdir(target):
                failed = os.path.join(root, f".failed-{pack_id}-{transaction_id}")
                os.replace(target, failed)
                os.replace(path, target)
                shutil.rmtree(failed, ignore_errors=True)
            elif not os.path.lexists(target):
                os.replace(path, target)
            _fsync_directory(root)
        elif transaction_match:
            # A staging/failed directory is never authoritative; the target or
            # backup contains the last committed pack.
            shutil.rmtree(path, ignore_errors=True)


def _migrate_legacy_root_images(cfg: Dict[str, Any]) -> Tuple[Dict[str, Any], bool]:
    """把根目录旧六态迁入 packs/default，并登记已有 packs 子目录。返回 (config, changed)。"""
    changed = False
    raw_packs = cfg.get("packs")
    packs_meta: Dict[str, Dict[str, Any]] = {}
    if not isinstance(raw_packs, dict):
        changed = True
        raw_packs = {}
    for raw_pack_id, raw_meta in raw_packs.items():
        pack_id = str(raw_pack_id or "").strip()
        if not _PACK_ID_RE.fullmatch(pack_id):
            changed = True
            continue
        meta = dict(raw_meta) if isinstance(raw_meta, dict) else {}
        normalized = dict(meta)
        normalized["id"] = pack_id
        normalized["name"] = str(meta.get("name") or pack_id).strip()[:24] or pack_id
        try:
            normalized["updated_at"] = max(0, int(meta.get("updated_at") or 0))
        except (TypeError, ValueError):
            normalized["updated_at"] = 0
        if 0 < normalized["updated_at"] < 1_000_000_000_000:
            normalized["updated_at"] *= 1000
        if normalized["updated_at"] <= 0:
            normalized["updated_at"] = _now()
        packs_meta[pack_id] = normalized
        if normalized != raw_meta:
            changed = True
    root = _root()
    packs_root = _packs_root()

    # 目录重构：旧 packs/<id>/ 下的素材一次性迁到 pets/actionframes/<id>/。
    for pack_id in list(packs_meta):
        old_dir = os.path.join(packs_root, pack_id)
        new_dir = os.path.join(_actionframes_root(), pack_id)
        if os.path.isdir(old_dir) and not os.path.exists(new_dir):
            try:
                os.replace(old_dir, new_dir)
                changed = True
            except OSError:
                pass

    for entry in os.listdir(packs_root):
        path = os.path.join(packs_root, entry)
        if not os.path.isdir(path) or entry.startswith("."):
            continue
        if not _PACK_ID_RE.fullmatch(entry):
            continue
        # 空目录不自动登记，避免删除后幽灵卡片（内容被清但名还在）
        if entry not in packs_meta and _scan_pack_images(entry):
            packs_meta[entry] = {
                "id": entry,
                "name": "猫耳助手" if entry == "concept-desk" else entry,
                "updated_at": int(os.path.getmtime(path) * 1000) if os.path.exists(path) else _now(),
            }
            changed = True

    # 读取路径不清理磁盘目录；异常退出遗留的空目录由显式维护任务处理。
    default_dir = _pack_dir("default")
    moved = False
    for state in PET_STATES:
        for ext in ("png", "webp", "gif"):
            src = os.path.join(root, f"{state}.{ext}")
            if not os.path.isfile(src):
                continue
            if not _find_state_file("default", state):
                os.makedirs(default_dir, exist_ok=True)
                target_dir = _prototypes_root() if state == "idle" else default_dir
                dst_name = f"default.{ext}" if state == "idle" else f"{state}.{ext}"
                dst = os.path.join(target_dir, dst_name)
                try:
                    shutil.move(src, dst)
                    moved = True
                except OSError:
                    try:
                        shutil.copy2(src, dst)
                        moved = True
                    except OSError:
                        pass
            break

    if "default" not in packs_meta:
        packs_meta["default"] = {
            "id": "default",
            "name": "默认形象",
            "updated_at": _now(),
        }
        changed = True
    elif moved:
        _touch(packs_meta["default"])
        changed = True

    cfg["packs"] = packs_meta
    active = str(cfg.get("active_pack_id") or "default")
    if active not in packs_meta:
        active = "default" if "default" in packs_meta else next(iter(packs_meta), "default")
        cfg["active_pack_id"] = active
        changed = True
    else:
        cfg["active_pack_id"] = active
    cfg["images"] = _scan_pack_images(active)
    return cfg, changed or moved


@_with_store_lock
def load_workflow_pet() -> Dict[str, Any]:
    _recover_interrupted_pack_transactions()
    config_path = _config_path()
    needs_repair = False
    try:
        with open(config_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            needs_repair = True
            data = {}
    except json.JSONDecodeError:
        needs_repair = True
        data = {}
    except OSError:
        data = {}
    result = _default()
    if isinstance(data, dict):
        for key in ("name", "show_task", "size", "images", "active_pack_id", "packs"):
            if key in data:
                result[key] = data[key]
        result["interaction"] = _normalize_interaction(data.get("interaction"))
        result["activity_preferences"] = _read_activity_preferences(data)
        result.pop("desktop_preferences", None)
    normalized_changed = False
    normalized_name = str(result.get("name") or "小墨").strip()[:24] or "小墨"
    normalized_show_task = _as_bool(result.get("show_task"), True)
    raw_size = str(result.get("size") or "normal")
    normalized_size = raw_size if raw_size in {"small", "normal", "large"} else "normal"
    if result.get("name") != normalized_name or result.get("show_task") is not normalized_show_task or result.get("size") != normalized_size:
        normalized_changed = True
    result["name"] = normalized_name
    result["show_task"] = normalized_show_task
    result["size"] = normalized_size
    result["interaction"] = _normalize_interaction(result.get("interaction"))
    result["activity_preferences"] = _read_activity_preferences(result)
    result.pop("desktop_preferences", None)
    result, migrated = _migrate_legacy_root_images(result)
    active = str(result.get("active_pack_id") or "default")
    result["images"] = _scan_pack_images(active)
    if migrated or normalized_changed or needs_repair or not os.path.isfile(config_path):
        _write_config(result)
    return result


def _public_image_url(rel: str, version: int = 0) -> str:
    safe = str(rel or "").lstrip("/")
    if version:
        return f"/api/workflow-pet/images/{safe}?v={version}"
    return f"/api/workflow-pet/images/{safe}"


@_with_store_lock
def list_pack_summaries(cfg: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
    current = cfg or load_workflow_pet()
    active = str(current.get("active_pack_id") or "default")
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    items: List[Dict[str, Any]] = []
    for pack_id, meta in packs.items():
        images = _scan_pack_images(pack_id)
        animations = _scan_pack_animations(pack_id, meta)
        updated = int((meta or {}).get("updated_at") or 0)
        cover = _cover_rel(pack_id, images)
        items.append({
            "id": pack_id,
            "name": str((meta or {}).get("name") or pack_id)[:24],
            "updated_at": updated,
            "ready_count": len(images),
            "total": len(PET_STATES),
            "is_active": pack_id == active,
            "cover": _public_image_url(cover, updated) if cover else "",
            "images": {
                state: _public_image_url(rel, updated)
                for state, rel in images.items()
            },
            "animations": {
                state: _export_animation_item(item, updated)
                for state, item in animations.items()
            },
        })
    items.sort(key=lambda row: (0 if row["is_active"] else 1, -(row["updated_at"] or 0), row["name"]))
    return items


def _export_animation_item(item: Dict[str, Any], version: int) -> Dict[str, Any]:
    exported = {
        **item,
        "file": _public_image_url(item["file"], version),
    }
    if item.get("source_file"):
        exported["source_file"] = _public_image_url(item["source_file"], version)
    frame_files = item.get("frame_files")
    if isinstance(frame_files, list) and frame_files:
        exported["frame_files"] = [_public_image_url(rel, version) for rel in frame_files]
    return exported


@_with_store_lock
def export_workflow_pet() -> Dict[str, Any]:
    cfg = load_workflow_pet()
    active = str(cfg.get("active_pack_id") or "default")
    active_images = _scan_pack_images(active)
    active_meta = (cfg.get("packs") or {}).get(active) or {}
    active_animations = _scan_pack_animations(active, active_meta)
    version = int(active_meta.get("updated_at") or _now())
    return {
        "name": cfg.get("name") or "小墨",
        "show_task": bool(cfg.get("show_task", True)),
        "size": cfg.get("size") or "normal",
        "interaction": _normalize_interaction(cfg.get("interaction")),
        "activity_preferences": _read_activity_preferences(cfg),
        "active_pack_id": active,
        "images": {
            state: _public_image_url(rel, version)
            for state, rel in active_images.items()
        },
        "animations": {
            state: _export_animation_item(item, version)
            for state, item in active_animations.items()
        },
        "packs": list_pack_summaries(cfg),
    }


@_with_store_lock
def save_workflow_pet_config(data: Dict[str, Any]) -> Dict[str, Any]:
    current = load_workflow_pet()
    name = str(data.get("name", current["name"]) or "小墨").strip()[:24]
    size = str(data.get("size", current["size"]) or "normal")
    current.update({
        "name": name or "小墨",
        "show_task": _as_bool(data.get("show_task"), bool(current["show_task"])),
        "size": size if size in {"small", "normal", "large"} else "normal",
    })
    if "interaction" in data and data.get("interaction") is not None:
        current["interaction"] = _normalize_interaction(data.get("interaction"))
    if "activity_preferences" in data and data.get("activity_preferences") is not None:
        current["activity_preferences"] = _normalize_activity_preferences(data.get("activity_preferences"))
    elif "desktop_preferences" in data and data.get("desktop_preferences") is not None:
        current["activity_preferences"] = _normalize_activity_preferences(data.get("desktop_preferences"))
    current.pop("desktop_preferences", None)
    _write_config(current)
    return export_workflow_pet()


@_with_store_lock
def create_pet_pack(name: str = "") -> Dict[str, Any]:
    current = load_workflow_pet()
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    label = str(name or "").strip()[:24] or f"形象{len(packs) + 1}"
    pack_id = f"pack-{uuid.uuid4().hex[:8]}"
    _pack_dir(pack_id)
    packs[pack_id] = {"id": pack_id, "name": label, "updated_at": _now()}
    current["packs"] = packs
    _write_config(current)
    return export_workflow_pet()


@_with_store_lock
def duplicate_pet_pack(pack_id: str, name: str = "") -> Dict[str, Any]:
    """复制素材和播放参数，方便以现有形象为起点改版。"""
    current = load_workflow_pet()
    source = _safe_pack_id(pack_id)
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    if source not in packs:
        raise ValueError("形象包不存在")
    target = f"pack-{uuid.uuid4().hex[:8]}"
    source_dir = _pack_dir(source)
    target_dir = os.path.join(_actionframes_root(), target)
    if os.path.isdir(source_dir):
        shutil.copytree(source_dir, target_dir)
    else:
        os.makedirs(target_dir, exist_ok=False)
    source_frames_dir = os.path.join(_packs_root(), source)
    target_frames_dir = os.path.join(_packs_root(), target)
    if os.path.isdir(source_frames_dir):
        shutil.copytree(source_frames_dir, target_frames_dir)
    source_prototype = _prototype_file(source)
    if source_prototype:
        ext = os.path.splitext(source_prototype)[1]
        shutil.copy2(source_prototype, os.path.join(_prototypes_root(), f"{target}{ext}"))
    source_meta = packs[source] if isinstance(packs[source], dict) else {}
    label = str(name or "").strip()[:24] or f"{source_meta.get('name') or source} 副本"
    packs[target] = {
        "id": target,
        "name": label,
        "updated_at": _now(),
        "animations": dict(source_meta.get("animations") or {}),
    }
    current["packs"] = packs
    _write_config(current)
    return export_workflow_pet()


@_with_store_lock
def rename_pet_pack(pack_id: str, name: str) -> Dict[str, Any]:
    current = load_workflow_pet()
    safe = _safe_pack_id(pack_id)
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    if safe not in packs:
        raise ValueError("形象包不存在")
    label = str(name or "").strip()[:24] or packs[safe].get("name") or safe
    packs[safe]["name"] = label
    _touch(packs[safe])
    current["packs"] = packs
    _write_config(current)
    return export_workflow_pet()


@_with_store_lock
def activate_pet_pack(pack_id: str) -> Dict[str, Any]:
    current = load_workflow_pet()
    safe = _safe_pack_id(pack_id)
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    if safe not in packs:
        raise ValueError("形象包不存在")
    current["active_pack_id"] = safe
    current["images"] = _scan_pack_images(safe)
    _write_config(current)
    return export_workflow_pet()


@_with_store_lock
def delete_pet_pack(pack_id: str) -> Dict[str, Any]:
    current = load_workflow_pet()
    safe = _safe_pack_id(pack_id)
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    if safe not in packs:
        raise ValueError("形象包不存在")
    if len(packs) <= 1:
        raise ValueError("至少保留一个形象包")
    if safe == current.get("active_pack_id"):
        raise ValueError("不能删除当前使用中的形象包，请先切换到其他形象")
    folder = os.path.join(_actionframes_root(), safe)
    tombstone = os.path.join(_actionframes_root(), f".deleted-{safe}-{uuid.uuid4().hex}")
    moved = False
    if os.path.isdir(folder):
        os.replace(folder, tombstone)
        moved = True
        _fsync_directory(_actionframes_root())
    try:
        packs.pop(safe, None)
        current["packs"] = packs
        _write_config(current)
    except Exception:
        if moved and os.path.isdir(tombstone) and not os.path.lexists(folder):
            os.replace(tombstone, folder)
            _fsync_directory(_actionframes_root())
        raise
    if moved:
        shutil.rmtree(tombstone, ignore_errors=True)
    frames_dir = os.path.join(_packs_root(), safe)
    if os.path.isdir(frames_dir):
        shutil.rmtree(frames_dir, ignore_errors=True)
    for ext in set(_MIME_EXT.values()):
        try:
            os.remove(os.path.join(_prototypes_root(), f"{safe}.{ext}"))
        except OSError:
            pass
    return export_workflow_pet()


@_with_store_lock
def clear_pack_state_image(pack_id: str, state: str) -> Dict[str, Any]:
    """清空某一态素材（不删除形象包）。"""
    if state not in PET_STATES:
        raise ValueError("不支持的桌宠状态")
    current = load_workflow_pet()
    safe = _safe_pack_id(pack_id)
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    if safe not in packs:
        raise ValueError("形象包不存在")
    folder = os.path.join(_prototypes_root() if state == "idle" else _actionframes_root(), safe if state != "idle" else "")
    for ext in set(_MIME_EXT.values()):
        filename = f"{safe}.{ext}" if state == "idle" else f"{state}.{ext}"
        path = os.path.join(folder, filename)
        if os.path.isfile(path):
            os.remove(path)
    _touch(packs[safe])
    current["packs"] = packs
    if safe == current.get("active_pack_id"):
        current["images"] = _scan_pack_images(safe)
    _write_config(current)
    return export_workflow_pet()


def _decode_data_url(data_url: str) -> Tuple[str, bytes]:
    match = re.fullmatch(r"data:(image/(?:png|webp|gif));base64,([A-Za-z0-9+/=\s]+)", str(data_url or ""))
    if not match:
        raise ValueError("请上传 PNG、WebP 或 GIF 图片")
    mime, encoded = match.groups()
    compact = "".join(encoded.split())
    try:
        raw = base64.b64decode(compact, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("图片数据已损坏，请重新上传") from exc
    if not raw:
        raise ValueError("图片不能为空")
    return mime, raw


@_with_store_lock
def save_workflow_pet_image(state: str, data_url: str, pack_id: Optional[str] = None) -> Dict[str, Any]:
    if state not in PET_STATES:
        raise ValueError("不支持的桌宠状态")
    current = load_workflow_pet()
    target_pack = str(pack_id or current.get("active_pack_id") or "default")
    safe = _safe_pack_id(target_pack)
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    if safe not in packs:
        packs[safe] = {"id": safe, "name": safe, "updated_at": _now()}
        current["packs"] = packs
    mime, raw = _decode_data_url(data_url)
    ext = _MIME_EXT[mime]
    folder = _prototypes_root() if state == "idle" else _pack_dir(safe)
    filename = f"{safe}.{ext}" if state == "idle" else f"{state}.{ext}"
    _atomic_write_bytes(os.path.join(folder, filename), raw)
    for old_ext in set(_MIME_EXT.values()):
        if old_ext == ext:
            continue
        old_name = f"{safe}.{old_ext}" if state == "idle" else f"{state}.{old_ext}"
        old = os.path.join(folder, old_name)
        if os.path.exists(old):
            os.remove(old)
    _touch(packs[safe])
    current["packs"] = packs
    if safe == current.get("active_pack_id"):
        current["images"] = _scan_pack_images(safe)
    _write_config(current)
    return export_workflow_pet()


@_with_store_lock
def save_workflow_pet_images_batch(
    images: Dict[str, str],
    *,
    pack_id: Optional[str] = None,
    require_all_states: bool = False,
) -> Dict[str, Any]:
    """事务化保存一组状态图。

    所有 data URL 会先完成校验，再通过整包目录交换一次提交。任一状态失败时，
    原形象包保持不变。该函数暂不绑定 HTTP 端点，供六态裁切流程后续直接复用。
    """
    if not isinstance(images, dict) or not images:
        raise ValueError("请至少提供一张状态图")
    unknown = set(images) - set(PET_STATES)
    if unknown:
        raise ValueError(f"包含不支持的桌宠状态：{', '.join(sorted(unknown))}")
    if require_all_states and set(images) != set(PET_STATES):
        raise ValueError(f"批量上传必须同时包含全部 {len(PET_STATES)} 个状态")

    decoded: Dict[str, Tuple[str, bytes]] = {}
    for state, data_url in images.items():
        decoded[state] = _decode_data_url(data_url)

    current = load_workflow_pet()
    safe = _safe_pack_id(str(pack_id or current.get("active_pack_id") or "default"))
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    new_pack = safe not in packs
    if new_pack:
        packs[safe] = {"id": safe, "name": safe, "updated_at": _now()}

    packs_root = _packs_root()
    target = os.path.join(packs_root, safe)
    transaction_id = uuid.uuid4().hex
    staging = os.path.join(packs_root, f".txn-{safe}-{transaction_id}")
    backup = os.path.join(packs_root, f".backup-{safe}-{transaction_id}")
    journal = os.path.join(packs_root, f".journal-{safe}-{transaction_id}.json")
    target_existed = os.path.isdir(target)
    committed = False
    if os.path.lexists(target) and not target_existed:
        raise ValueError("形象包目录异常")

    try:
        if target_existed:
            shutil.copytree(target, staging)
        else:
            os.makedirs(staging, exist_ok=False)
        for state, (mime, raw) in decoded.items():
            ext = _MIME_EXT[mime]
            for old_ext in set(_MIME_EXT.values()):
                old = os.path.join(staging, f"{state}.{old_ext}")
                if os.path.isfile(old):
                    os.remove(old)
            _atomic_write_bytes(os.path.join(staging, f"{state}.{ext}"), raw)

        # Allocate the immutable asset version before swapping directories and
        # durably record it. Atomic config replacement below is the commit point.
        updated_at = _touch(packs[safe])
        _atomic_write_bytes(journal, (json.dumps({
            "pack_id": safe,
            "transaction_id": transaction_id,
            "updated_at": updated_at,
            "target_existed": target_existed,
        }, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))

        if target_existed:
            os.replace(target, backup)
        os.replace(staging, target)
        _fsync_directory(packs_root)
        try:
            current["packs"] = packs
            if safe == current.get("active_pack_id"):
                current["images"] = _scan_pack_images(safe)
            _write_config(current)
            committed = True
        except Exception:
            failed = os.path.join(packs_root, f".failed-{safe}-{transaction_id}")
            if os.path.isdir(target):
                os.replace(target, failed)
            if target_existed and os.path.isdir(backup):
                os.replace(backup, target)
            shutil.rmtree(failed, ignore_errors=True)
            try:
                os.remove(journal)
            except OSError:
                pass
            _fsync_directory(packs_root)
            raise
    finally:
        if os.path.isdir(backup) and not os.path.isdir(target):
            try:
                os.replace(backup, target)
                _fsync_directory(packs_root)
            except OSError:
                # 保留 backup 供人工恢复，绝不主动删除唯一旧副本。
                pass
        shutil.rmtree(staging, ignore_errors=True)
        if committed and os.path.isdir(target):
            shutil.rmtree(backup, ignore_errors=True)
            try:
                os.remove(journal)
            except OSError:
                pass
            _fsync_directory(packs_root)

    return export_workflow_pet()


# 更短的兼容别名，便于后续 API 层按“批量图片”语义导入。
save_workflow_pet_images = save_workflow_pet_images_batch


def _decode_image_data_url(data_url: str) -> Tuple[bytes, str]:
    match = re.fullmatch(r"data:(image/(?:png|webp|gif));base64,([A-Za-z0-9+/=\s]+)", str(data_url or ""))
    if not match:
        raise ValueError("动作帧图仅支持 PNG、WebP 或 GIF")
    mime, encoded = match.groups()
    try:
        raw = base64.b64decode("".join(encoded.split()), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("动作帧图数据已损坏，请重新上传") from exc
    if not raw:
        raise ValueError("动作帧图不能为空")
    return raw, mime


def _clear_pack_frame_files(pack_id: str, state: str) -> None:
    frame_dir = os.path.join(_packs_root(), pack_id)
    if not os.path.isdir(frame_dir):
        return
    prefix = f"{state}_frame_"
    for name in os.listdir(frame_dir):
        if name.startswith(prefix) and re.fullmatch(rf"{re.escape(state)}_frame_\d{{2}}\.(?:png|webp|gif)", name):
            try:
                os.remove(os.path.join(frame_dir, name))
            except OSError:
                pass


def _save_pack_frame_files(pack_id: str, state: str, frame_data_urls: Optional[List[str]], frame_count: int) -> List[str]:
    """把分隔后的单帧写入 packs/<id>/，供预览与后续调整复用。"""
    _clear_pack_frame_files(pack_id, state)
    if not isinstance(frame_data_urls, list) or not frame_data_urls:
        return []
    urls = frame_data_urls[:frame_count]
    if len(urls) != frame_count:
        return []
    frame_dir = os.path.join(_packs_root(), pack_id)
    os.makedirs(frame_dir, exist_ok=True)
    saved: List[str] = []
    for index, data_url in enumerate(urls, start=1):
        raw, mime = _decode_image_data_url(data_url)
        ext = _MIME_EXT[mime]
        name = f"{state}_frame_{index:02d}.{ext}"
        _atomic_write_bytes(os.path.join(frame_dir, name), raw)
        saved.append(f"packs/{pack_id}/{name}")
    return saved


@_with_store_lock
def save_workflow_pet_animation(
    state: str,
    data_url: str,
    *,
    source_data_url: str = "",
    frame_data_urls: Optional[List[str]] = None,
    crops: Optional[List[Dict[str, Any]]] = None,
    columns: int,
    frames: int,
    fps: int,
    loop: bool,
    pack_id: Optional[str] = None,
) -> Dict[str, Any]:
    if state not in _LEGACY_ANIMATION_STATES:
        raise ValueError("不支持的桌宠状态或自主动作")
    current = load_workflow_pet()
    safe = _safe_pack_id(str(pack_id or current.get("active_pack_id") or "default"))
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    if safe not in packs:
        raise ValueError("形象包不存在")
    raw, mime = _decode_image_data_url(data_url)
    col = _bounded_int(columns, 1, 1, 24)
    frame_count = _bounded_int(frames, col, 1, col)
    frame_rate = _bounded_int(fps, 6, 1, 10)
    ext = _MIME_EXT[mime]
    folder = _pack_dir(safe)
    filename = f"{state}_animation.{ext}"
    _atomic_write_bytes(os.path.join(folder, filename), raw)
    source_filename = ""
    source_ext = ""
    if source_data_url:
        try:
            source_raw, source_mime = _decode_image_data_url(source_data_url)
        except ValueError:
            source_raw, source_mime = b"", ""
        if source_raw:
            source_ext = _MIME_EXT[source_mime]
            source_filename = f"{state}_animation_source.{source_ext}"
            _atomic_write_bytes(os.path.join(folder, source_filename), source_raw)
    for old_ext in set(_MIME_EXT.values()):
        if old_ext != ext:
            old = os.path.join(folder, f"{state}_animation.{old_ext}")
            if os.path.isfile(old):
                os.remove(old)
        if source_filename and old_ext != source_ext:
            old_source = os.path.join(folder, f"{state}_animation_source.{old_ext}")
            if os.path.isfile(old_source):
                os.remove(old_source)
    frame_files = _save_pack_frame_files(safe, state, frame_data_urls, frame_count)
    animations = packs[safe].get("animations") if isinstance(packs[safe].get("animations"), dict) else {}
    prev_item = animations.get(state) if isinstance(animations.get(state), dict) else {}
    item = {
        "file": filename,
        "columns": col,
        "frames": frame_count,
        "fps": frame_rate,
        "loop": _as_bool(loop, True),
    }
    if source_filename:
        item["source_file"] = source_filename
    else:
        # 删帧等场景可不重传源图：保留磁盘上的 *_animation_source
        prev_source = os.path.basename(str(prev_item.get("source_file") or ""))
        if prev_source and os.path.isfile(os.path.join(folder, prev_source)):
            item["source_file"] = prev_source
    if prev_item.get("direction") in {"left", "right"}:
        item["direction"] = prev_item["direction"]
    if isinstance(crops, list):
        item["crops"] = crops[:24]
    if frame_files:
        item["frame_files"] = [os.path.basename(path) for path in frame_files]
    animations[state] = item
    packs[safe]["animations"] = animations
    _touch(packs[safe])
    current["packs"] = packs
    _write_config(current)
    return export_workflow_pet()


@_with_store_lock
def update_workflow_pet_animation_settings(
    pack_id: str,
    state: str,
    *,
    fps: Optional[int] = None,
    loop: Optional[bool] = None,
    direction: Optional[str] = None,
) -> Dict[str, Any]:
    """只更新播放参数，不重新编码或覆盖动作帧文件。"""
    if state not in _LEGACY_ANIMATION_STATES:
        raise ValueError("不支持的桌宠状态或自主动作")
    current = load_workflow_pet()
    safe = _safe_pack_id(pack_id)
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    if safe not in packs:
        raise ValueError("形象包不存在")
    animations = packs[safe].get("animations") if isinstance(packs[safe].get("animations"), dict) else {}
    storage_key = _animation_storage_key(animations, state)
    item = animations.get(storage_key) if storage_key else None
    if not storage_key or not isinstance(item, dict) or not _scan_pack_animations(safe, packs[safe]).get(state):
        raise ValueError("该状态还没有动作帧")
    # rise/fall 若仍共用 climb，先拆成独立条目再改参数，互不影响。
    write_key = storage_key
    working = dict(item)
    if storage_key != state and state in {"rise", "fall"}:
        write_key, working = _materialize_animation_for_state(
            safe, animations, state, storage_key, item,
        )
    updated = dict(working)
    if fps is not None:
        updated["fps"] = _bounded_int(fps, int(working.get("fps") or 6), 1, 10)
    if loop is not None:
        updated["loop"] = _as_bool(loop, bool(working.get("loop", True)))
    if direction is not None:
        updated["direction"] = "left" if str(direction).lower() == "left" else "right"
    if updated == working and write_key in animations and animations.get(write_key) == updated:
        return export_workflow_pet()
    animations[write_key] = updated
    packs[safe]["animations"] = animations
    _touch(packs[safe])
    current["packs"] = packs
    _write_config(current)
    return export_workflow_pet()


@_with_store_lock
def clear_pack_state_animation(pack_id: str, state: str) -> Dict[str, Any]:
    if state not in _LEGACY_ANIMATION_STATES:
        raise ValueError("不支持的桌宠状态或自主动作")
    current = load_workflow_pet()
    safe = _safe_pack_id(pack_id)
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    if safe not in packs:
        raise ValueError("形象包不存在")
    animations = packs[safe].get("animations") if isinstance(packs[safe].get("animations"), dict) else {}
    storage_key = _animation_storage_key(animations, state) or state
    # 同时清请求态与真实落盘键（例如清 rise 时落到旧 climb）。
    keys_to_clear = {state, storage_key}
    # 新目录 pets/actionframes/；旧 packs/ 仅作兼容清理；同时清源图与分隔单帧。
    for folder in (
        os.path.join(_actionframes_root(), safe),
        os.path.join(_packs_root(), safe),
    ):
        for key in keys_to_clear:
            for ext in set(_MIME_EXT.values()):
                for name in (f"{key}_animation.{ext}", f"{key}_animation_source.{ext}"):
                    path = os.path.join(folder, name)
                    if os.path.isfile(path):
                        os.remove(path)
    for key in keys_to_clear:
        _clear_pack_frame_files(safe, key)
        animations.pop(key, None)
    packs[safe]["animations"] = animations
    _touch(packs[safe])
    current["packs"] = packs
    _write_config(current)
    return export_workflow_pet()


@_with_store_lock
def image_path(filename: str) -> Optional[str]:
    """读取新 pets 目录，同时兼容旧 packs 路径。"""
    raw = str(filename or "").replace("\\", "/").lstrip("/")
    if ".." in raw:
        return None
    # 新：pets/prototype/<id>.ext（原型图）
    prototype_match = re.fullmatch(r"pets/prototype/([a-zA-Z0-9_-]{1,40})\.(png|webp|gif)", raw)
    if prototype_match:
        return _prototype_file(prototype_match.group(1))
    state_names = (
        "idle|busy|done|error|thinking|writing|checking|success|"
        "walk|rise|fall|climb|react|look|sit|poke"
    )
    # 新：pets/actionframes/<id>/<state>.ext / <state>_animation.ext / <state>_animation_source.ext
    action_match = re.fullmatch(
        rf"pets/actionframes/([a-zA-Z0-9_-]{{1,40}})/"
        rf"({state_names})(_animation(?:_source)?)?\.(png|webp|gif)",
        raw,
    )
    if action_match:
        pack_id, state, suffix, ext = action_match.groups()
        path = os.path.join(_actionframes_root(), pack_id, f"{state}{suffix or ''}.{ext}")
        return path if os.path.isfile(path) else None
    # 分隔单帧：packs/<id>/<state>_frame_01.ext
    frame_match = re.fullmatch(
        rf"packs/([a-zA-Z0-9_-]{{1,40}})/({state_names})_frame_(\d{{2}})\.(png|webp|gif)",
        raw,
    )
    if frame_match:
        pack_id, state, index, ext = frame_match.groups()
        path = os.path.join(_packs_root(), pack_id, f"{state}_frame_{index}.{ext}")
        return path if os.path.isfile(path) else None
    # 旧：packs/<id>/<state>.ext 或 <state>_animation.ext / <state>_animation_source.ext
    # 含四态 busy/done，以及旧六态别名与动作帧。
    m = re.fullmatch(
        rf"packs/([a-zA-Z0-9_-]{{1,40}})/"
        rf"({state_names})(_animation(?:_source)?)?\.(png|webp|gif)",
        raw,
    )
    if m:
        state = m.group(2)
        suffix = m.group(3) or ""
        path = os.path.join(_root(), "packs", m.group(1), f"{state}{suffix}.{m.group(4)}")
        return path if os.path.isfile(path) else None
    # legacy root
    if re.fullmatch(
        rf"(?:{state_names})(?:_animation(?:_source)?)?\.(?:png|webp|gif)",
        raw,
    ):
        path = os.path.join(_root(), raw)
        if os.path.isfile(path):
            return path
        # 回退到 default 包
        name, ext = raw.rsplit(".", 1)
        fallback = os.path.join(_packs_root(), "default", f"{name}.{ext}")
        return fallback if os.path.isfile(fallback) else None
    return None


@_with_store_lock
def read_image_asset(filename: str) -> Optional[Tuple[bytes, str]]:
    """Read an asset while the pack lock is held so directory swaps cannot race FileResponse."""
    path = image_path(filename)
    if not path:
        return None
    media_types = {"png": "image/png", "webp": "image/webp", "gif": "image/gif"}
    extension = path.rsplit(".", 1)[-1].lower()
    try:
        with open(path, "rb") as file:
            payload = file.read()
    except OSError:
        return None
    if not payload:
        return None
    return payload, media_types.get(extension, "application/octet-stream")


# ---------------------------------------------------------------------------
# 形象包一键导入 / 导出（.winkpet.json / format=wink-desktop-pet-packs）
# ---------------------------------------------------------------------------

PET_PACK_BUNDLE_FORMAT = "wink-desktop-pet-packs"
PET_PACK_BUNDLE_VERSION = 1
PET_PACK_BUNDLE_NOTE = "含形象名称、动作参数与图片素材。导入后会出现在对方的形象库中。"
PET_PACK_BUNDLE_APP_VERSION = "1.0.0"
_PET_PACK_BUNDLE_ASSET_RE = re.compile(
    r"^(?:[a-zA-Z0-9_-]{1,40})(?:_animation(?:_source)?|_frame_\d{2})?\.(?:png|webp|gif)$"
)
_PET_PACK_BUNDLE_MAX_PACKS = 40
_PET_PACK_BUNDLE_MAX_FILE_BYTES = 16 * 1024 * 1024
_PET_PACK_BUNDLE_MAX_TOTAL_BYTES = 96 * 1024 * 1024


def _file_ref(name: str) -> str:
    return f"file:{name}"


def _parse_file_ref(value: Any) -> str:
    text = str(value or "").strip()
    if text.startswith("file:"):
        return text[5:].strip()
    return ""


def _safe_bundle_asset_name(name: str) -> str:
    value = os.path.basename(str(name or "").strip())
    if not value or not _PET_PACK_BUNDLE_ASSET_RE.fullmatch(value):
        raise ValueError(f"素材文件名不合法：{name}")
    return value


def _b64_encode_bytes(payload: bytes) -> str:
    return base64.b64encode(payload).decode("ascii")


def _b64_decode_bundle_file(encoded: Any, *, label: str) -> bytes:
    text = str(encoded or "").strip()
    if not text:
        raise ValueError(f"素材为空：{label}")
    # 兼容误写成 data URL 的导出文件。
    if text.startswith("data:"):
        match = re.fullmatch(r"data:[^;]+;base64,([A-Za-z0-9+/=\s]+)", text, flags=re.IGNORECASE)
        if not match:
            raise ValueError(f"素材数据已损坏：{label}")
        text = match.group(1)
    try:
        raw = base64.b64decode("".join(text.split()), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(f"素材数据已损坏：{label}") from exc
    if not raw:
        raise ValueError(f"素材为空：{label}")
    if len(raw) > _PET_PACK_BUNDLE_MAX_FILE_BYTES:
        raise ValueError(f"素材过大：{label}")
    return raw

def _iso_now() -> str:
    # 与样例 wink-pet-packs-*.winkpet.json 一致：UTC ISO，毫秒三位 + Z。
    return (
        time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime())
        + f".{(time.time_ns() // 1_000_000) % 1000:03d}Z"
    )


def _normalize_content_box(raw: Any) -> Optional[Dict[str, float]]:
    if not isinstance(raw, dict):
        return None
    try:
        box = {
            "x": float(raw.get("x")),
            "y": float(raw.get("y")),
            "w": float(raw.get("w")),
            "h": float(raw.get("h")),
        }
    except (TypeError, ValueError):
        return None
    if any(value != value or value in (float("inf"), float("-inf")) for value in box.values()):
        return None
    return box


def _normalize_crop_list(raw: Any) -> List[Dict[str, float]]:
    if not isinstance(raw, list):
        return []
    crops: List[Dict[str, float]] = []
    for item in raw[:24]:
        box = _normalize_content_box(item)
        if box:
            crops.append(box)
    return crops


def _read_bytes_for_bundle(path: str) -> bytes:
    if not path or not os.path.isfile(path):
        raise ValueError("素材文件不存在")
    size = os.path.getsize(path)
    if size <= 0:
        raise ValueError("素材文件为空")
    if size > _PET_PACK_BUNDLE_MAX_FILE_BYTES:
        raise ValueError("素材文件过大")
    with open(path, "rb") as file:
        payload = file.read()
    if not payload:
        raise ValueError("素材文件为空")
    return payload


def _export_one_pet_pack(pack_id: str, meta: Dict[str, Any]) -> Dict[str, Any]:
    """把单个形象包打成 winkpet 条目（含 base64 素材）。"""
    safe = _safe_pack_id(pack_id)
    files: Dict[str, str] = {}
    total_bytes = 0

    def put_file(name: str, path: str) -> str:
        nonlocal total_bytes
        asset_name = _safe_bundle_asset_name(name)
        payload = _read_bytes_for_bundle(path)
        total_bytes += len(payload)
        if total_bytes > _PET_PACK_BUNDLE_MAX_TOTAL_BYTES:
            raise ValueError("形象包素材总体积过大")
        files[asset_name] = _b64_encode_bytes(payload)
        return _file_ref(asset_name)

    images: Dict[str, str] = {}
    for state in PET_STATES:
        path = _find_state_file(safe, state)
        if not path:
            continue
        ext = os.path.splitext(path)[1].lstrip(".").lower() or "png"
        if ext not in _MIME_EXT.values():
            continue
        images[state] = put_file(f"{state}.{ext}", path)

    cover = ""
    for state in ("idle", "busy", "done", "error"):
        if images.get(state):
            cover = images[state]
            break

    raw_anims = meta.get("animations") if isinstance(meta.get("animations"), dict) else {}
    scanned = _scan_pack_animations(safe, meta)
    animations: Dict[str, Any] = {}
    for state, scanned_item in scanned.items():
        storage_key = _animation_storage_key(raw_anims, state) or state
        raw_item = raw_anims.get(storage_key) if isinstance(raw_anims.get(storage_key), dict) else {}
        file_rel = str(scanned_item.get("file") or "")
        anim_path = image_path(file_rel) if file_rel else None
        if not anim_path:
            raise ValueError(f"{state} 动作帧文件缺失")
        ext = os.path.splitext(anim_path)[1].lstrip(".").lower() or "png"
        exported: Dict[str, Any] = {
            "file": put_file(f"{state}_animation.{ext}", anim_path),
            "columns": int(scanned_item.get("columns") or 1),
            "frames": int(scanned_item.get("frames") or 1),
            "fps": int(scanned_item.get("fps") or 6),
            "loop": bool(scanned_item.get("loop", True)),
        }
        source_rel = str(scanned_item.get("source_file") or "")
        source_path = image_path(source_rel) if source_rel else None
        if source_path:
            source_ext = os.path.splitext(source_path)[1].lstrip(".").lower() or "png"
            exported["source_file"] = put_file(f"{state}_animation_source.{source_ext}", source_path)
        crops = _normalize_crop_list(raw_item.get("crops") if raw_item else scanned_item.get("crops"))
        if crops:
            exported["crops"] = crops
        content_box = _normalize_content_box(raw_item.get("content_box") if raw_item else None)
        if content_box:
            exported["content_box"] = content_box
        raw_direction = str((raw_item or {}).get("direction") or "").strip().lower()
        if raw_direction in {"left", "right"}:
            exported["direction"] = raw_direction
        frame_rels = scanned_item.get("frame_files")
        if isinstance(frame_rels, list) and frame_rels:
            frame_refs: List[str] = []
            for index, rel in enumerate(frame_rels, start=1):
                frame_path = image_path(str(rel or ""))
                if not frame_path:
                    frame_refs = []
                    break
                frame_ext = os.path.splitext(frame_path)[1].lstrip(".").lower() or "png"
                frame_refs.append(put_file(f"{state}_frame_{index:02d}.{frame_ext}", frame_path))
            if len(frame_refs) == len(frame_rels):
                exported["frame_files"] = frame_refs
        animations[state] = exported

        if not images and not animations:
            raise ValueError("形象包没有可导出的素材")

    return {
        "source_id": safe,
        "name": str(meta.get("name") or safe)[:24],
        "updated_at": int(meta.get("updated_at") or 0),
        "images": images,
        "cover": cover,
        "animations": animations,
        "files": files,
    }


@_with_store_lock
def export_pet_packs_bundle(pack_ids: Optional[List[str]] = None) -> Dict[str, Any]:
    """导出一个或多个形象包为 .winkpet.json 结构。"""
    cfg = load_workflow_pet()
    packs = cfg.get("packs") if isinstance(cfg.get("packs"), dict) else {}
    if pack_ids:
        wanted: List[str] = []
        for item in pack_ids:
            value = str(item or "").strip()
            if value:
                wanted.append(_safe_pack_id(value))
        # 保序去重
        seen = set()
        targets = []
        for pack_id in wanted:
            if pack_id in seen:
                continue
            seen.add(pack_id)
            targets.append(pack_id)
    else:
        targets = [str(pack_id) for pack_id in packs.keys()]

    exported_packs: List[Dict[str, Any]] = []
    skipped: List[Dict[str, str]] = []
    for pack_id in targets:
        meta = packs.get(pack_id)
        if not isinstance(meta, dict):
            skipped.append({"id": pack_id, "reason": "形象包不存在"})
            continue
        try:
            exported_packs.append(_export_one_pet_pack(pack_id, meta))
        except ValueError as exc:
            skipped.append({"id": pack_id, "name": str(meta.get("name") or pack_id), "reason": str(exc)})
        except OSError as exc:
            skipped.append({"id": pack_id, "name": str(meta.get("name") or pack_id), "reason": f"读取失败：{exc}"})

    return {
        "format": PET_PACK_BUNDLE_FORMAT,
        "version": PET_PACK_BUNDLE_VERSION,
        "exportedAt": _iso_now(),
        "packCount": len(exported_packs),
        "packs": exported_packs,
        "skipped": skipped,
        "appVersion": PET_PACK_BUNDLE_APP_VERSION,
        "note": PET_PACK_BUNDLE_NOTE,
    }


def _resolve_bundle_file_map(files: Any) -> Dict[str, bytes]:
    if not isinstance(files, dict) or not files:
        raise ValueError("缺少素材 files")
    decoded: Dict[str, bytes] = {}
    total = 0
    for raw_name, encoded in files.items():
        name = _safe_bundle_asset_name(str(raw_name))
        payload = _b64_decode_bundle_file(encoded, label=name)
        total += len(payload)
        if total > _PET_PACK_BUNDLE_MAX_TOTAL_BYTES:
            raise ValueError("导入包素材总体积过大")
        decoded[name] = payload
    return decoded


def _lookup_bundle_bytes(files: Dict[str, bytes], ref: Any, *, required: bool = True) -> Optional[Tuple[str, bytes]]:
    name = _parse_file_ref(ref)
    if not name:
        if required:
            raise ValueError("素材引用无效")
        return None
    asset_name = _safe_bundle_asset_name(name)
    payload = files.get(asset_name)
    if payload is None:
        if required:
            raise ValueError(f"缺少素材：{asset_name}")
        return None
    return asset_name, payload


def _ext_from_asset_name(name: str, default: str = "png") -> str:
    ext = os.path.splitext(name)[1].lstrip(".").lower()
    return ext if ext in _MIME_EXT.values() else default


def _import_one_pet_pack(entry: Dict[str, Any]) -> Dict[str, str]:
    """从 winkpet 条目写入新形象包，返回 {id, name}。"""
    if not isinstance(entry, dict):
        raise ValueError("形象条目无效")
    files = _resolve_bundle_file_map(entry.get("files"))
    label = str(entry.get("name") or "").strip()[:24] or "导入形象"
    images_raw = entry.get("images") if isinstance(entry.get("images"), dict) else {}
    animations_raw = entry.get("animations") if isinstance(entry.get("animations"), dict) else {}

    current = load_workflow_pet()
    packs = current.get("packs") if isinstance(current.get("packs"), dict) else {}
    pack_id = f"pack-{uuid.uuid4().hex[:8]}"
    while pack_id in packs:
        pack_id = f"pack-{uuid.uuid4().hex[:8]}"

    action_dir = os.path.join(_actionframes_root(), pack_id)
    frame_dir = os.path.join(_packs_root(), pack_id)
    os.makedirs(action_dir, exist_ok=False)
    created_paths: List[str] = [action_dir]
    try:
        os.makedirs(frame_dir, exist_ok=True)
        created_paths.append(frame_dir)

        written_images = False
        for state in PET_STATES:
            ref = images_raw.get(state)
            if not ref:
                continue
            looked = _lookup_bundle_bytes(files, ref, required=True)
            assert looked is not None
            asset_name, payload = looked
            ext = _ext_from_asset_name(asset_name)
            if state == "idle":
                dest = os.path.join(_prototypes_root(), f"{pack_id}.{ext}")
            else:
                dest = os.path.join(action_dir, f"{state}.{ext}")
            _atomic_write_bytes(dest, payload)
            created_paths.append(dest)
            written_images = True
        if not written_images and not animations_raw:
            raise ValueError("形象条目没有可导入的图片")

        animations_meta: Dict[str, Any] = {}
        for state, item in animations_raw.items():
            state_key = str(state or "").strip()
            if state_key not in _LEGACY_ANIMATION_STATES:
                continue
            if not isinstance(item, dict):
                continue
            looked = _lookup_bundle_bytes(files, item.get("file"), required=True)
            assert looked is not None
            asset_name, payload = looked
            ext = _ext_from_asset_name(asset_name)
            filename = f"{state_key}_animation.{ext}"
            _atomic_write_bytes(os.path.join(action_dir, filename), payload)
            columns = _bounded_int(item.get("columns"), 1, 1, 24)
            frames = _bounded_int(item.get("frames"), columns, 1, columns)
            fps = _bounded_int(item.get("fps"), 6, 1, 10)
            meta_item: Dict[str, Any] = {
                "file": filename,
                "columns": columns,
                "frames": frames,
                "fps": fps,
                "loop": _as_bool(item.get("loop"), True),
            }
            source_looked = _lookup_bundle_bytes(files, item.get("source_file"), required=False)
            if source_looked:
                source_name, source_payload = source_looked
                source_ext = _ext_from_asset_name(source_name)
                source_filename = f"{state_key}_animation_source.{source_ext}"
                _atomic_write_bytes(os.path.join(action_dir, source_filename), source_payload)
                meta_item["source_file"] = source_filename
            crops = _normalize_crop_list(item.get("crops"))
            if crops:
                meta_item["crops"] = crops
            content_box = _normalize_content_box(item.get("content_box"))
            if content_box:
                meta_item["content_box"] = content_box
            direction = str(item.get("direction") or "").strip().lower()
            if direction in {"left", "right"}:
                meta_item["direction"] = direction
            frame_refs = item.get("frame_files")
            if isinstance(frame_refs, list) and frame_refs:
                saved_frames: List[str] = []
                for index, frame_ref in enumerate(frame_refs[:frames], start=1):
                    frame_looked = _lookup_bundle_bytes(files, frame_ref, required=False)
                    if not frame_looked:
                        saved_frames = []
                        break
                    frame_name, frame_payload = frame_looked
                    frame_ext = _ext_from_asset_name(frame_name)
                    frame_filename = f"{state_key}_frame_{index:02d}.{frame_ext}"
                    _atomic_write_bytes(os.path.join(frame_dir, frame_filename), frame_payload)
                    saved_frames.append(frame_filename)
                if len(saved_frames) == min(len(frame_refs), frames):
                    meta_item["frame_files"] = saved_frames
            animations_meta[state_key] = meta_item

        packs[pack_id] = {
            "id": pack_id,
            "name": label,
            "updated_at": _now(),
            "animations": animations_meta,
        }
        current["packs"] = packs
        _write_config(current)
        return {"id": pack_id, "name": label}
    except Exception:
        # 回滚本次写入的新目录/文件，避免半成品残留。
        for path in reversed(created_paths):
            try:
                if os.path.isdir(path):
                    shutil.rmtree(path, ignore_errors=True)
                elif os.path.isfile(path):
                    os.remove(path)
            except OSError:
                pass
        prototype = _prototype_file(pack_id)
        if prototype:
            try:
                os.remove(prototype)
            except OSError:
                pass
        raise


@_with_store_lock
def import_pet_packs_bundle(payload: Dict[str, Any]) -> Dict[str, Any]:
    """导入 .winkpet.json；每个条目生成新 pack id，不覆盖现有形象。"""
    if not isinstance(payload, dict):
        raise ValueError("导入内容无效")
    fmt = str(payload.get("format") or "").strip()
    if fmt != PET_PACK_BUNDLE_FORMAT:
        raise ValueError("不是有效的宠物形象包文件（format 不匹配）")
    try:
        version = int(payload.get("version") or 0)
    except (TypeError, ValueError) as exc:
        raise ValueError("形象包版本无效") from exc
    if version != PET_PACK_BUNDLE_VERSION:
        raise ValueError(f"暂不支持的形象包版本：{version}")
    entries = payload.get("packs")
    if not isinstance(entries, list) or not entries:
        raise ValueError("导入文件中没有形象包")
    if len(entries) > _PET_PACK_BUNDLE_MAX_PACKS:
        raise ValueError(f"单次最多导入 {_PET_PACK_BUNDLE_MAX_PACKS} 个形象包")

    imported: List[Dict[str, str]] = []
    skipped: List[Dict[str, str]] = []
    for index, entry in enumerate(entries):
        name_hint = ""
        if isinstance(entry, dict):
            name_hint = str(entry.get("name") or entry.get("source_id") or "")[:24]
        try:
            imported.append(_import_one_pet_pack(entry if isinstance(entry, dict) else {}))
        except ValueError as exc:
            skipped.append({
                "index": str(index),
                "name": name_hint or f"第{index + 1}项",
                "reason": str(exc),
            })
        except OSError as exc:
            skipped.append({
                "index": str(index),
                "name": name_hint or f"第{index + 1}项",
                "reason": f"写入失败：{exc}",
            })

    if not imported and skipped:
        raise ValueError(skipped[0].get("reason") or "导入失败")

    result = export_workflow_pet()
    result["import_summary"] = {
        "imported": imported,
        "imported_count": len(imported),
        "skipped": skipped,
    }
    return result
