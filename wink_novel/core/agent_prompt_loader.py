"""
按 Agent 名称加载 agent_prompt 下的 system 提示词（Markdown 原文）。
"""

from __future__ import annotations

import os
import json
from typing import Dict, List, Optional, Tuple

from utils.paths import get_agent_prompt_root, get_writable_config, get_writable_root
from utils.user_prompt import (
    ensure_user_prompt_migrated,
    get_refine_active_preset_path,
    get_user_refine_exec_guide_path,
    get_user_writer_hard_rules_path,
    get_writer_active_preset_path,
    read_refine_preset_content,
    read_writer_preset_content,
    resolve_refine_exec_guide_path,
    resolve_writer_hard_rules_path,
)

_CORE_DIR = os.path.dirname(os.path.abspath(__file__))  # 仅用于非路径场景的模块定位
_PACKAGE_ROOT = os.path.dirname(_CORE_DIR)  # 保留以兼容其他引用

# ⚠️ 不在模块级立即调用 get_agent_prompt_root()（避免打包后 import 时触发 shutil.copytree）
# 改用懒加载函数，在真正需要时才解析路径
def _get_prompt_root() -> str:
    return get_agent_prompt_root()

def _get_prompt_projects_root() -> str:
    return os.path.join(get_writable_root(), "prompt_projects")

def _get_mapping_path() -> str:
    return get_writable_config("config/prompt_project_mapping.json")

# Agent 注册名 -> 文件名（与 agent_prompt 目录一致）
AGENT_SYSTEM_PROMPT_FILES: Dict[str, str] = {
    "OutlineAgent": "outline_agent.md",
    "VolumeOutlineAgent": "volume_outline_agent.md",
    "BlockOutlineAgent": "block_outline_agent.md",
    # WriterAgent：L0 / L0.5 见 agent_prompt/writer/，运行时拼接
    "WriterAgent": "writer_agent.md",
    "LogicCheckAgent": "logic_check_agent.md",
    "StateUpdateAgent": "state_update_agent.md",
    "RefineAgent": "refine_agent.md",
}

# WriterAgent 分层 system 提示词（相对 prompt_root），按顺序拼接
_WRITER_LAYERED_REL_PATHS = (
    os.path.join("writer", "hard_rules.md"),
    os.path.join("writer", "exec_guide.md"),
)

_VOLUME_OUTLINE_LAYERED_REL_PATHS = (
    os.path.join("volume_outline", "hard_rules.md"),
    os.path.join("volume_outline", "exec_guide.md"),
)

_BLOCK_OUTLINE_LAYERED_REL_PATHS = (
    os.path.join("block_outline", "hard_rules.md"),
    os.path.join("block_outline", "exec_guide.md"),
)

_LOGIC_CHECK_LAYERED_REL_PATHS = (
    os.path.join("logic_check", "hard_rules.md"),
    os.path.join("logic_check", "exec_guide.md"),
)

_STATE_UPDATE_LAYERED_REL_PATHS = (
    os.path.join("state_update", "hard_rules.md"),
    os.path.join("state_update", "exec_guide.md"),
)

_TRACE_REVIEW_LAYERED_REL_PATHS = (
    os.path.join("trace_review", "hard_rules.md"),
    os.path.join("trace_review", "exec_guide.md"),
)

_ENTITY_ENRICH_LAYERED_REL_PATHS = (
    os.path.join("entity_enrich", "hard_rules.md"),
    os.path.join("entity_enrich", "exec_guide.md"),
)

_TRACE_PATCH_SUGGEST_LAYERED_REL_PATHS = (
    os.path.join("trace_patch_suggest", "hard_rules.md"),
    os.path.join("trace_patch_suggest", "exec_guide.md"),
)

_REFINE_LAYERED_REL_PATHS = (
    os.path.join("refine", "hard_rules.md"),
    os.path.join("refine", "exec_guide.md"),
)

_cache: Dict[str, str] = {}
_mapping_cache: Dict[str, str] | None = None


def get_prompt_root() -> str:
    """公开接口：返回当前 agent_prompt 根目录（懒加载）。"""
    return _get_prompt_root()


def _load_prompt_project_mapping() -> Dict[str, str]:
    global _mapping_cache
    if _mapping_cache is not None:
        return dict(_mapping_cache)
    fp = _get_mapping_path()
    if not os.path.exists(fp):
        _mapping_cache = {}
        return {}
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            _mapping_cache = {}
            return {}
        out: Dict[str, str] = {}
        for k, v in data.items():
            kk = str(k or "").strip()
            vv = str(v or "").strip()
            if kk:
                out[kk] = vv
        _mapping_cache = out
        return dict(out)
    except Exception:
        _mapping_cache = {}
        return {}


def _prompt_root_for_agent(agent_name: str) -> str:
    """
    根据全局映射决定该 Agent 的提示词根目录：
    - 映射存在且工程目录存在：prompt_projects/<project_id>/
    - 否则：回退内置 agent_prompt/
    """
    mapping = _load_prompt_project_mapping()
    pid = str(mapping.get(agent_name, "") or "").strip()
    if pid:
        pdir = os.path.join(_get_prompt_projects_root(), pid, "files")
        if os.path.isdir(pdir):
            return pdir
    return _get_prompt_root()


def _read_text(path: str, missing_msg: str) -> str:
    if not os.path.isfile(path):
        raise FileNotFoundError(missing_msg + f": {path}")
    with open(path, "r", encoding="utf-8") as f:
        return f.read().strip()


def _writer_active_preset_path() -> str:
    ensure_user_prompt_migrated()
    return get_writer_active_preset_path()


def load_global_active_writer_preset() -> str:
    """全局启用的写作提示词 preset 文件名（_active.json）。"""
    fp = _writer_active_preset_path()
    if not os.path.isfile(fp):
        return ""
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            return str(data.get("active", "") or "").strip()
    except Exception:
        pass
    return ""


def _parse_writer_preset_filenames(gen: dict) -> List[str]:
    presets = gen.get("writer_prompt_presets")
    if isinstance(presets, list):
        out: List[str] = []
        seen: set = set()
        for item in presets:
            fn = str(item or "").strip()
            if fn and fn not in seen:
                out.append(fn)
                seen.add(fn)
        if out:
            return out
    legacy = str(gen.get("writer_prompt_preset", "") or "").strip()
    return [legacy] if legacy else []


def load_novel_writer_presets(novel_dir: Optional[str]) -> List[str]:
    """小说专属启用的写作提示词 preset 文件名列表（generation.writer_prompt_presets）。"""
    if not novel_dir:
        return []
    fp = os.path.normpath(os.path.join(str(novel_dir), "_novelState", "novel_config.json"))
    if not os.path.isfile(fp):
        return []
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return []
        gen = data.get("generation") or {}
        if not isinstance(gen, dict):
            return []
        return _parse_writer_preset_filenames(gen)
    except Exception:
        return []


def load_novel_writer_preset(novel_dir: Optional[str]) -> str:
    """兼容旧调用：返回首个启用的 preset 文件名。"""
    presets = load_novel_writer_presets(novel_dir)
    return presets[0] if presets else ""


def resolve_effective_writer_presets(novel_dir: Optional[str] = None) -> Tuple[List[str], str]:
    """
    解析实际生效的 preset 文件名列表。
    返回 (filenames, source)，source 为 novel / global / 空字符串。
    """
    novel_presets = load_novel_writer_presets(novel_dir)
    if novel_presets:
        return novel_presets, "novel"
    global_preset = load_global_active_writer_preset()
    if global_preset:
        return [global_preset], "global"
    return [], ""


def resolve_effective_writer_preset(novel_dir: Optional[str] = None) -> Tuple[str, str]:
    """兼容旧调用：返回首个生效 preset。"""
    presets, source = resolve_effective_writer_presets(novel_dir)
    return (presets[0] if presets else ""), source


def _read_writer_preset_content(filename: str) -> str:
    try:
        return read_writer_preset_content(filename)
    except FileNotFoundError:
        return ""


def _refine_active_preset_path() -> str:
    ensure_user_prompt_migrated()
    return get_refine_active_preset_path()


def load_global_active_refine_preset() -> str:
    """全局启用的润色提示词 preset 文件名（_active.json）。"""
    fp = _refine_active_preset_path()
    if not os.path.isfile(fp):
        return ""
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            return str(data.get("active", "") or "").strip()
    except Exception:
        pass
    return ""


def load_novel_refine_preset(novel_dir: Optional[str]) -> str:
    """小说专属启用的润色提示词 preset 文件名（novel_config.generation.refine_prompt_preset）。"""
    if not novel_dir:
        return ""
    fp = os.path.normpath(os.path.join(str(novel_dir), "_novelState", "novel_config.json"))
    if not os.path.isfile(fp):
        return ""
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return ""
        gen = data.get("generation") or {}
        if not isinstance(gen, dict):
            return ""
        return str(gen.get("refine_prompt_preset", "") or "").strip()
    except Exception:
        return ""


def resolve_effective_refine_preset(novel_dir: Optional[str] = None) -> Tuple[str, str]:
    """
    解析实际生效的润色 preset 文件名。
    返回 (filename, source)，source 为 novel / global / 空字符串。
    """
    novel_preset = load_novel_refine_preset(novel_dir)
    if novel_preset:
        return novel_preset, "novel"
    global_preset = load_global_active_refine_preset()
    if global_preset:
        return global_preset, "global"
    return "", ""


def _read_refine_preset_content(filename: str) -> str:
    try:
        return read_refine_preset_content(filename)
    except FileNotFoundError:
        return ""


def _load_writer_layered_system_prompt(novel_dir: Optional[str] = None) -> str:
    """
    兼容旧调用：返回 WriterAgent 的 system 提示词。
    注意：WriterAgent 已采用多 message 注入时，该函数只应包含 system 层内容。
    """
    hard, exec_guide = load_writer_prompts(novel_dir=novel_dir)
    parts = [hard, exec_guide]
    return "\n\n---\n\n".join([p for p in parts if (p or "").strip()])


def load_writer_prompts(novel_dir: Optional[str] = None) -> tuple[str, str]:
    """
    读取 WriterAgent 的分层提示词：(L0 hard_rules, L0.5 execution_guide)。
    若小说配置了 writer_prompt_presets 则合并注入；否则回退全局启用 preset；再回退 hard_rules.md。
    """
    root = _prompt_root_for_agent("WriterAgent")
    exec_path = os.path.join(root, _WRITER_LAYERED_REL_PATHS[1])
    exec_guide = _read_text(exec_path, "WriterAgent 分层提示词缺失")

    preset_fns, _ = resolve_effective_writer_presets(novel_dir)
    preset_parts = [_read_writer_preset_content(fn) for fn in preset_fns]
    preset_content = "\n\n---\n\n".join(p for p in preset_parts if (p or "").strip())
    if preset_content:
        return preset_content, exec_guide

    hard_path = resolve_writer_hard_rules_path()
    hard = _read_text(hard_path, "WriterAgent 分层提示词缺失")
    return hard, exec_guide


def _load_layered_prompts(agent_name: str, rel_paths: tuple[str, str]) -> tuple[str, str]:
    root = _prompt_root_for_agent(agent_name)
    p0 = os.path.join(root, rel_paths[0])
    p1 = os.path.join(root, rel_paths[1])
    a = _read_text(p0, "分层提示词缺失")
    b = _read_text(p1, "分层提示词缺失")
    return a, b


def load_volume_outline_prompts() -> tuple[str, ...]:
    return _load_layered_prompts("VolumeOutlineAgent", _VOLUME_OUTLINE_LAYERED_REL_PATHS)


def load_block_outline_prompts() -> tuple[str, ...]:
    return _load_layered_prompts("BlockOutlineAgent", _BLOCK_OUTLINE_LAYERED_REL_PATHS)


def load_logic_check_prompts() -> tuple[str, ...]:
    return _load_layered_prompts("LogicCheckAgent", _LOGIC_CHECK_LAYERED_REL_PATHS)


def load_state_update_prompts() -> tuple[str, ...]:
    return _load_layered_prompts("StateUpdateAgent", _STATE_UPDATE_LAYERED_REL_PATHS)


def load_trace_review_prompts() -> tuple[str, ...]:
    return _load_layered_prompts("TraceReviewAgent", _TRACE_REVIEW_LAYERED_REL_PATHS)


def load_entity_enrich_prompts() -> tuple[str, ...]:
    return _load_layered_prompts("EntityEnrichAgent", _ENTITY_ENRICH_LAYERED_REL_PATHS)


def load_trace_patch_suggest_prompts() -> tuple[str, ...]:
    return _load_layered_prompts("TracePatchSuggestAgent", _TRACE_PATCH_SUGGEST_LAYERED_REL_PATHS)


_TRACE_PATCH_WORKBENCH_GUIDE = os.path.join("trace_patch", "workbench_guide.md")
_ENTITY_PATCH_WORKBENCH_GUIDE = os.path.join("entity_patch", "workbench_guide.md")


def load_trace_patch_workbench_guide() -> str:
    """状态追踪补录工作台指南（与 state_update 提示词隔离）。"""
    path = os.path.join(_get_prompt_root(), _TRACE_PATCH_WORKBENCH_GUIDE)
    return _read_text(path, "trace_patch 工作台指南缺失")


def load_entity_patch_workbench_guide() -> str:
    """实体维护工作台指南（与 state_update 提示词隔离）。"""
    path = os.path.join(_get_prompt_root(), _ENTITY_PATCH_WORKBENCH_GUIDE)
    return _read_text(path, "entity_patch 工作台指南缺失")


def load_refine_prompts(novel_dir: Optional[str] = None) -> tuple[str, str]:
    """
    读取 RefineAgent 的分层提示词：(hard_rules, exec_guide)。
    exec_guide 若小说配置了 refine_prompt_preset 则优先使用 preset；否则回退全局启用 preset；再回退 exec_guide.md。
    """
    root = _prompt_root_for_agent("RefineAgent")
    hard_path = os.path.join(root, _REFINE_LAYERED_REL_PATHS[0])
    hard = _read_text(hard_path, "RefineAgent 分层提示词缺失")

    preset_fn, _ = resolve_effective_refine_preset(novel_dir)
    preset_content = _read_refine_preset_content(preset_fn)
    if preset_content:
        return hard, preset_content

    exec_path = resolve_refine_exec_guide_path()
    exec_guide = _read_text(exec_path, "RefineAgent 分层提示词缺失")
    return hard, exec_guide


def load_system_prompt(agent_name: str) -> str:
    """读取对应 .md 全文；带进程内缓存。"""
    if agent_name in _cache:
        return _cache[agent_name]
    if agent_name == "WriterAgent":
        text = _load_writer_layered_system_prompt()
        _cache[agent_name] = text
        return text
    fname = AGENT_SYSTEM_PROMPT_FILES.get(agent_name)
    if not fname:
        raise ValueError(f"未配置 system 提示词文件: {agent_name}")
    root = _prompt_root_for_agent(agent_name)
    path = os.path.join(root, fname)
    if not os.path.isfile(path):
        # 非分层 Agent 若工程未提供该文件，则回退内置
        path2 = os.path.join(_get_prompt_root(), fname)
        if not os.path.isfile(path2):
            raise FileNotFoundError(f"找不到 system 提示词: {path}")
        path = path2
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    _cache[agent_name] = text
    return text


def clear_system_prompt_cache() -> None:
    _cache.clear()
    global _mapping_cache
    _mapping_cache = None
