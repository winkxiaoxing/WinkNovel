"""
用户自定义提示词路径与解析。

官方 preset 位于 agent_prompt（只读、随版本更新）；
用户新建/修改的 preset 与状态文件位于 user_prompt（可写、升级保留）。
"""

from __future__ import annotations

import hashlib
import os
import shutil
from typing import Any, Dict, List, Literal, Optional, Tuple

from utils.paths import get_agent_prompt_root, get_writable_root

PresetSource = Literal["user", "builtin"]

_REFINE_BUILTIN_PRESET_NAMES = frozenset({
    "行文表达润色(建议先使用).md",
    "去除AIGC(建议最后使用).md",
})

_MIGRATION_MARKER = ".migration_v1.done"
_STATE_FILES = frozenset({"_active.json", "_groups.json"})

# 与 preset 列表隔离的层级 override 文件（存放在 user_prompt 同目录，但不是可选 preset）
_WRITER_LAYER_OVERRIDE_FILES = frozenset({"hard_rules.md"})
_REFINE_LAYER_OVERRIDE_FILES = frozenset({"exec_guide.md"})

# 官方 Writer preset 文件名（与 backend/main.py 内置分组一致）
_WRITER_BUILTIN_PRESET_NAMES = frozenset({
    "文风控制提示词.md",
    "第一人称代入.md",
    "文风-短句网感.md",
    "人设提示词-老周.md",
    "人设-毒舌编辑.md",
    "人设-热血爽文写手.md",
    "人设-女频情感写手.md",
    "人设-悬疑信息写手.md",
    "快节奏爽文.md",
    "章末钩子.md",
    "爽感控制提示词.md",
    "情节-双线并进.md",
    "世界观释出.md",
    "设定-规则可视化.md",
    "设定-势力伏笔.md",
    "设定-金手指边界.md",
    "对话与动作.md",
    "环境描写提示词.md",
    "场景-五感切入.md",
    "对话-潜台词交锋.md",
    "去除AI味道.md",
    "去AI-句式替换表.md",
    "去AI-节奏人工化.md",
    "规则提示词.md",
    "禁忌-视角信息.md",
    "禁忌-情感桥段.md",
})


def get_user_prompt_root() -> str:
    root = os.path.join(get_writable_root(), "user_prompt")
    os.makedirs(root, exist_ok=True)
    return root


def get_user_writer_dir() -> str:
    path = os.path.join(get_user_prompt_root(), "writer")
    os.makedirs(path, exist_ok=True)
    return path


def get_user_refine_dir() -> str:
    path = os.path.join(get_user_prompt_root(), "refine")
    os.makedirs(path, exist_ok=True)
    return path


def _bundled_writer_presets_dir() -> str:
    return os.path.normpath(os.path.join(get_agent_prompt_root(), "writer", "prompts"))


def _bundled_refine_presets_dir() -> str:
    return os.path.normpath(os.path.join(get_agent_prompt_root(), "refine", "prompts"))


def _bundled_writer_hard_rules_path() -> str:
    return os.path.normpath(os.path.join(get_agent_prompt_root(), "writer", "hard_rules.md"))


def _bundled_refine_exec_guide_path() -> str:
    return os.path.normpath(os.path.join(get_agent_prompt_root(), "refine", "exec_guide.md"))


def get_user_writer_hard_rules_path() -> str:
    return os.path.join(get_user_writer_dir(), "hard_rules.md")


def get_user_refine_exec_guide_path() -> str:
    return os.path.join(get_user_refine_dir(), "exec_guide.md")


def get_writer_active_preset_path() -> str:
    return os.path.join(get_user_writer_dir(), "_active.json")


def get_writer_groups_path() -> str:
    return os.path.join(get_user_writer_dir(), "_groups.json")


def get_refine_active_preset_path() -> str:
    return os.path.join(get_user_refine_dir(), "_active.json")


def _is_preset_md(filename: str, *, kind: Literal["writer", "refine"]) -> bool:
    fn = str(filename or "").strip()
    if not fn.lower().endswith(".md"):
        return False
    if fn in _STATE_FILES:
        return False
    reserved = _WRITER_LAYER_OVERRIDE_FILES if kind == "writer" else _REFINE_LAYER_OVERRIDE_FILES
    return fn not in reserved


def is_writer_layer_override_file(filename: str) -> bool:
    return str(filename or "").strip() in _WRITER_LAYER_OVERRIDE_FILES


def is_refine_layer_override_file(filename: str) -> bool:
    return str(filename or "").strip() in _REFINE_LAYER_OVERRIDE_FILES


def _file_hash(path: str) -> str:
    if not os.path.isfile(path):
        return ""
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _copy_if_missing(src: str, dest: str) -> None:
    if not os.path.isfile(src) or os.path.isfile(dest):
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    shutil.copy2(src, dest)


def _legacy_writable_agent_prompt_root() -> str:
    return os.path.join(get_writable_root(), "agent_prompt")


def _migrate_presets_from_dir(
    old_presets_dir: str,
    user_dir: str,
    *,
    builtin_names: Optional[frozenset] = None,
) -> None:
    if not os.path.isdir(old_presets_dir):
        return
    os.makedirs(user_dir, exist_ok=True)
    for name in os.listdir(old_presets_dir):
        if name in _STATE_FILES or not name.lower().endswith(".md"):
            continue
        old_fp = os.path.join(old_presets_dir, name)
        if not os.path.isfile(old_fp):
            continue
        new_fp = os.path.join(user_dir, name)
        bundled_fp = ""
        if builtin_names is not None:
            bundled_dir = _bundled_writer_presets_dir() if user_dir.endswith("writer") else _bundled_refine_presets_dir()
            bundled_fp = os.path.join(bundled_dir, name)
        is_user_file = builtin_names is None or name not in builtin_names
        content_changed = (
            bool(bundled_fp)
            and os.path.isfile(bundled_fp)
            and _file_hash(old_fp) != _file_hash(bundled_fp)
        )
        if is_user_file or content_changed:
            _copy_if_missing(old_fp, new_fp)


def _migrate_state_file(old_dir: str, new_dir: str, filename: str) -> None:
    _copy_if_missing(os.path.join(old_dir, filename), os.path.join(new_dir, filename))


def _migrate_layer_override(old_path: str, bundled_path: str, user_path: str) -> None:
    if not os.path.isfile(old_path):
        return
    if os.path.isfile(bundled_path) and _file_hash(old_path) == _file_hash(bundled_path):
        return
    _copy_if_missing(old_path, user_path)


def ensure_user_prompt_migrated() -> None:
    """首次运行：将旧版 agent_prompt 中的用户数据迁移到 user_prompt。"""
    marker = os.path.join(get_user_prompt_root(), _MIGRATION_MARKER)
    if os.path.isfile(marker):
        return

    legacy_root = _legacy_writable_agent_prompt_root()
    user_writer = get_user_writer_dir()
    user_refine = get_user_refine_dir()

    # 旧版打包模式：整树复制到 writable_root/agent_prompt
    _migrate_presets_from_dir(
        os.path.join(legacy_root, "writer", "prompts"),
        user_writer,
        builtin_names=_WRITER_BUILTIN_PRESET_NAMES,
    )
    _migrate_presets_from_dir(
        os.path.join(legacy_root, "refine", "prompts"),
        user_refine,
        builtin_names=_REFINE_BUILTIN_PRESET_NAMES,
    )
    _migrate_state_file(os.path.join(legacy_root, "writer", "prompts"), user_writer, "_active.json")
    _migrate_state_file(os.path.join(legacy_root, "writer", "prompts"), user_writer, "_groups.json")
    _migrate_state_file(os.path.join(legacy_root, "refine", "prompts"), user_refine, "_active.json")
    _migrate_layer_override(
        os.path.join(legacy_root, "writer", "hard_rules.md"),
        _bundled_writer_hard_rules_path(),
        get_user_writer_hard_rules_path(),
    )
    _migrate_layer_override(
        os.path.join(legacy_root, "refine", "exec_guide.md"),
        _bundled_refine_exec_guide_path(),
        get_user_refine_exec_guide_path(),
    )

    # 开发模式：用户可能直接在仓库 agent_prompt 里改过 preset / 状态
    bundled_writer_presets = _bundled_writer_presets_dir()
    if os.path.isdir(bundled_writer_presets):
        _migrate_presets_from_dir(
            bundled_writer_presets,
            user_writer,
            builtin_names=_WRITER_BUILTIN_PRESET_NAMES,
        )
        _migrate_state_file(bundled_writer_presets, user_writer, "_active.json")
        _migrate_state_file(bundled_writer_presets, user_writer, "_groups.json")
    bundled_refine_presets = _bundled_refine_presets_dir()
    if os.path.isdir(bundled_refine_presets):
        _migrate_presets_from_dir(
            bundled_refine_presets,
            user_refine,
            builtin_names=_REFINE_BUILTIN_PRESET_NAMES,
        )
        _migrate_state_file(bundled_refine_presets, user_refine, "_active.json")

    try:
        with open(marker, "w", encoding="utf-8") as f:
            f.write("ok\n")
    except OSError:
        pass


def _resolve_preset_path(filename: str, *, kind: Literal["writer", "refine"]) -> Tuple[str, PresetSource]:
    ensure_user_prompt_migrated()
    fn = str(filename or "").strip()
    if not fn:
        raise FileNotFoundError("preset filename 为空")
    if not _is_preset_md(fn, kind=kind):
        raise FileNotFoundError(fn)
    user_dir = get_user_writer_dir() if kind == "writer" else get_user_refine_dir()
    bundled_dir = _bundled_writer_presets_dir() if kind == "writer" else _bundled_refine_presets_dir()
    user_fp = os.path.join(user_dir, fn)
    if os.path.isfile(user_fp):
        return user_fp, "user"
    bundled_fp = os.path.join(bundled_dir, fn)
    if os.path.isfile(bundled_fp):
        return bundled_fp, "builtin"
    raise FileNotFoundError(fn)


def resolve_writer_preset_path(filename: str) -> Tuple[str, PresetSource]:
    return _resolve_preset_path(filename, kind="writer")


def resolve_refine_preset_path(filename: str) -> Tuple[str, PresetSource]:
    return _resolve_preset_path(filename, kind="refine")


def read_writer_preset_content(filename: str) -> str:
    fp, _ = resolve_writer_preset_path(filename)
    with open(fp, "r", encoding="utf-8") as f:
        return f.read().strip()


def read_refine_preset_content(filename: str) -> str:
    fp, _ = resolve_refine_preset_path(filename)
    with open(fp, "r", encoding="utf-8") as f:
        return f.read().strip()


def writer_preset_write_path(filename: str, *, copy_from: Optional[str] = None) -> str:
    """返回用户目录下的写入路径；必要时从 copy_from 复制（copy-on-write）。"""
    ensure_user_prompt_migrated()
    fn = str(filename or "").strip()
    user_dir = get_user_writer_dir()
    os.makedirs(user_dir, exist_ok=True)
    dest = os.path.join(user_dir, fn)
    if copy_from and os.path.isfile(copy_from) and not os.path.isfile(dest):
        shutil.copy2(copy_from, dest)
    return dest


def refine_preset_write_path(filename: str, *, copy_from: Optional[str] = None) -> str:
    ensure_user_prompt_migrated()
    fn = str(filename or "").strip()
    user_dir = get_user_refine_dir()
    os.makedirs(user_dir, exist_ok=True)
    dest = os.path.join(user_dir, fn)
    if copy_from and os.path.isfile(copy_from) and not os.path.isfile(dest):
        shutil.copy2(copy_from, dest)
    return dest


def is_writer_preset_deletable(filename: str) -> bool:
    fn = str(filename or "").strip()
    if fn in _WRITER_LAYER_OVERRIDE_FILES:
        return False
    user_fp = os.path.join(get_user_writer_dir(), fn)
    if os.path.isfile(user_fp):
        return True
    return fn not in _WRITER_BUILTIN_PRESET_NAMES


def is_refine_preset_deletable(filename: str) -> bool:
    fn = str(filename or "").strip()
    if fn in _REFINE_LAYER_OVERRIDE_FILES:
        return False
    user_fp = os.path.join(get_user_refine_dir(), fn)
    if os.path.isfile(user_fp):
        return True
    return fn not in _REFINE_BUILTIN_PRESET_NAMES


def list_writer_preset_entries() -> List[Dict[str, Any]]:
    ensure_user_prompt_migrated()
    seen: Dict[str, PresetSource] = {}
    bundled_dir = _bundled_writer_presets_dir()
    if os.path.isdir(bundled_dir):
        for fn in os.listdir(bundled_dir):
            if not _is_preset_md(fn, kind="writer"):
                continue
            if os.path.isfile(os.path.join(bundled_dir, fn)):
                seen[fn] = "builtin"
    user_dir = get_user_writer_dir()
    if os.path.isdir(user_dir):
        for fn in os.listdir(user_dir):
            if not _is_preset_md(fn, kind="writer"):
                continue
            if os.path.isfile(os.path.join(user_dir, fn)):
                seen[fn] = "user"
    items: List[Dict[str, Any]] = []
    for fn in sorted(seen.keys()):
        fp, source = resolve_writer_preset_path(fn)
        items.append({"filename": fn, "path": fp, "source": source, "deletable": is_writer_preset_deletable(fn)})
    return items


def list_refine_preset_entries() -> List[Dict[str, Any]]:
    ensure_user_prompt_migrated()
    seen: Dict[str, PresetSource] = {}
    bundled_dir = _bundled_refine_presets_dir()
    if os.path.isdir(bundled_dir):
        for fn in os.listdir(bundled_dir):
            if not _is_preset_md(fn, kind="refine"):
                continue
            if os.path.isfile(os.path.join(bundled_dir, fn)):
                seen[fn] = "builtin"
    user_dir = get_user_refine_dir()
    if os.path.isdir(user_dir):
        for fn in os.listdir(user_dir):
            if not _is_preset_md(fn, kind="refine"):
                continue
            if os.path.isfile(os.path.join(user_dir, fn)):
                seen[fn] = "user"
    items: List[Dict[str, Any]] = []
    for fn in sorted(seen.keys()):
        fp, source = resolve_refine_preset_path(fn)
        items.append({"filename": fn, "path": fp, "source": source, "deletable": is_refine_preset_deletable(fn)})
    return items


def resolve_writer_hard_rules_path() -> str:
    ensure_user_prompt_migrated()
    user_fp = get_user_writer_hard_rules_path()
    if os.path.isfile(user_fp):
        return user_fp
    return _bundled_writer_hard_rules_path()


def resolve_refine_exec_guide_path() -> str:
    ensure_user_prompt_migrated()
    user_fp = get_user_refine_exec_guide_path()
    if os.path.isfile(user_fp):
        return user_fp
    return _bundled_refine_exec_guide_path()


def preset_exists(kind: Literal["writer", "refine"], filename: str) -> bool:
    fn = str(filename or "").strip()
    try:
        _resolve_preset_path(fn, kind=kind)
        return True
    except FileNotFoundError:
        return False
