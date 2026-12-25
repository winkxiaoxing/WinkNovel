"""
小说管理器 - 多小说隔离，每个小说存储在 work_space/novels/<书名>/ 下
"""

import os
import json
import hashlib
import re
import shutil
import zipfile
import tempfile
import threading
from collections import defaultdict
from datetime import datetime
from io import BytesIO
from typing import Optional, List, Dict, Any

from utils.state_manager import StateManager
from utils.file_manager import FileManager
from utils.entity_manager import EntityManager
from utils.snapshot_manager import SnapshotManager
from utils.memory_retriever import MemoryRetriever
from utils.entity_timeline_processor import EntityTimelineProcessor
from utils.foreshadow_manager import ForeshadowLedger
from utils.config_loader import load_config
from utils.atomic_io import atomic_write_json, atomic_write_text, read_json_with_recovery
from utils.paths import get_work_space_root
from core.llm_registry import (
    continue_agents_fully_configured,
    normalize_continue_agent_models,
    validate_continue_agent_model_bindings,
    sanitize_novel_llm_section,
    novel_llm_for_response,
)

# workspace 由 paths 模块统一管理（兼容打包 & 开发，支持 WINKNOVEL_WORKSPACE_ROOT 覆盖）
WORKSPACE_ROOT = get_work_space_root()
NOVELS_ROOT = os.path.join(WORKSPACE_ROOT, "novels")
QUESTIONNAIRE_PATH = os.path.join(WORKSPACE_ROOT, "pre_creation_questionnaire.md")

# 书架/API 使用 meta["name"]，但磁盘目录名可能因跨平台复制出现乱码；缓存 folder 解析结果。
_novel_key_cache: dict[str, str] = {}
_INVALID_WORKSPACE_NAME = re.compile(r'[\x00-\x1f/\\:*?"<>|]')
_meta_locks: dict[str, threading.RLock] = defaultdict(threading.RLock)


def _text_file_has_content(path: str, *, chunk_size: int = 4096) -> bool:
    """Detect non-whitespace text without loading a normal chapter in full."""
    try:
        with open(path, "r", encoding="utf-8") as stream:
            for chunk in iter(lambda: stream.read(chunk_size), ""):
                if chunk.strip():
                    return True
    except (OSError, UnicodeError):
        return False
    return False


def _validate_workspace_name(name: str) -> str:
    value = str(name or "").strip()
    if not value:
        raise ValueError("名称不能为空")
    if value in (".", ".."):
        raise ValueError("名称不能包含路径跳转符")
    if _INVALID_WORKSPACE_NAME.search(value):
        raise ValueError("名称包含当前系统不支持的字符")
    if len(value) > 120:
        raise ValueError("名称不能超过120个字符")
    return value


def _invalidate_novel_key_cache() -> None:
    _novel_key_cache.clear()


def _resolve_novel_key(name: str) -> Optional[str]:
    """将书名（或目录名）解析为 work_space/novels 下的实际文件夹名。"""
    if not name:
        return None
    cached = _novel_key_cache.get(name)
    if cached is not None:
        if os.path.isfile(os.path.join(NOVELS_ROOT, cached, "meta.json")):
            return cached
        _novel_key_cache.pop(name, None)
    direct_meta = os.path.join(NOVELS_ROOT, name, "meta.json")
    if os.path.isfile(direct_meta):
        _novel_key_cache[name] = name
        return name
    if not os.path.isdir(NOVELS_ROOT):
        return None
    for folder in os.listdir(NOVELS_ROOT):
        meta_file = os.path.join(NOVELS_ROOT, folder, "meta.json")
        if not os.path.isfile(meta_file):
            continue
        try:
            with open(meta_file, "r", encoding="utf-8") as f:
                meta = json.load(f)
            display = meta.get("name")
            if display == name or folder == name:
                _novel_key_cache[name] = folder
                _novel_key_cache[folder] = folder
                if display and display != folder:
                    _novel_key_cache[display] = folder
                return folder
        except (OSError, json.JSONDecodeError, ValueError):
            continue
    return None


def _novel_dir(name):
    safe_name = _validate_workspace_name(name)
    key = _resolve_novel_key(safe_name)
    root = os.path.abspath(NOVELS_ROOT)
    path = os.path.abspath(os.path.join(root, key if key is not None else safe_name))
    root_real = os.path.realpath(root)
    path_real = os.path.realpath(path)
    try:
        inside_root = os.path.commonpath((root_real, path_real)) == root_real
    except ValueError:
        inside_root = False
    if not inside_root or path_real == root_real:
        raise ValueError("名称不能指向小说工作区之外")
    return path

def _meta_path(name):
    return os.path.join(_novel_dir(name), "meta.json")

def _state_path(name):
    return os.path.join(_novel_dir(name), "_novelState")

def _data_dir(name):
    return os.path.join(_novel_dir(name), "data")

def _answers_path(name):
    return os.path.join(_novel_dir(name), "confirmed-pre-creation-answers.md")

def _novel_config_path(name):
    return os.path.join(_state_path(name), "novel_config.json")


def _sanitize_novel_config_for_persist(cfg: Dict[str, Any]) -> Dict[str, Any]:
    """写入 novel_config.json 前统一去掉 llm 节中的全局专属字段（如 gateway_api_key）。"""
    out = dict(cfg)
    if isinstance(out.get("llm"), dict):
        out["llm"] = sanitize_novel_llm_section(out["llm"])
    return out


def _write_novel_config(name: str, cfg: Dict[str, Any]) -> Dict[str, Any]:
    """持久化小说配置，确保 llm 节不含 gateway_api_key。"""
    clean = _sanitize_novel_config_for_persist(cfg)
    os.makedirs(_state_path(name), exist_ok=True)
    atomic_write_json(_novel_config_path(name), clean)
    return clean


def _enforce_locked_agent_injection(agent_injection: Any) -> Dict[str, Any]:
    """强制锁定字段始终注入（用户不可在界面关闭）。"""
    inj = dict(agent_injection) if isinstance(agent_injection, dict) else {}
    writer = inj.get("writer")
    if not isinstance(writer, dict):
        writer = {}
    card = writer.get("本章章节卡")
    if isinstance(card, dict):
        card = dict(card)
    else:
        card = {}
    card["enabled"] = True
    writer = dict(writer)
    writer["本章章节卡"] = card
    inj["writer"] = writer
    return inj

def _volume_outlines_path(name):
    return os.path.join(_state_path(name), "volume_outlines.json")


def _chapter_plan_chat_path(name, vol_key: str, block_index: int) -> str:
    safe_vol = _safe_vol_key_fragment(vol_key)
    chat_dir = os.path.join(_data_dir(name), "chapter_plan_chats")
    return os.path.join(chat_dir, f"{safe_vol}_block{int(block_index)}.json")


def _legacy_chapter_plan_chat_path(name, vol_key: str, block_index: int) -> str:
    safe_vol = re.sub(r'[\\/:*?"<>|]', "_", str(vol_key or "").strip())[:80]
    chat_dir = os.path.join(_data_dir(name), "chapter_plan_chats")
    return os.path.join(chat_dir, f"{safe_vol}_block{int(block_index)}.json")


WORKBENCH_CHAT_SCOPES = ("chapter", "plan", "state", "memory")


def _workbench_chapter_chat_path(name: str, chapter_num: int, scope: str = "chapter") -> str:
    sc = str(scope or "chapter").strip().lower()
    if sc not in WORKBENCH_CHAT_SCOPES:
        sc = "chapter"
    chat_dir = os.path.join(_data_dir(name), "chapters", "workbench_chats")
    return os.path.join(chat_dir, f"chapter_{int(chapter_num):03d}_{sc}.json")


def _safe_vol_key_fragment(vol_key: str) -> str:
    raw = str(vol_key or "").strip()
    safe = re.sub(r'[\\/:*?"<>|]', "_", raw)[:68]
    if safe != raw or len(raw) > 68:
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:10]
        return f"{safe}__{digest}"
    return safe


def _legacy_safe_vol_key_fragment(vol_key: str) -> str:
    return re.sub(r'[\\/:*?"<>|]', "_", str(vol_key or "").strip())[:80]


def _normalize_plan_session_level(session_level: str) -> str:
    level = str(session_level or "volume").strip().lower()
    if level in ("volume", "blocks", "chapters"):
        return level
    return "volume"


def _workbench_state_chat_path(name: str, vol_key: str = "") -> str:
    """状态追踪工作台会话：按卷存储，与正文/规划/记忆会话隔离。"""
    chat_dir = os.path.join(_data_dir(name), "state_workbench_chats")
    safe_vol = _safe_vol_key_fragment(vol_key) or "default"
    return os.path.join(chat_dir, f"vol_{safe_vol}.json")


def _legacy_workbench_state_chat_path(name: str, vol_key: str = "") -> str:
    chat_dir = os.path.join(_data_dir(name), "state_workbench_chats")
    safe_vol = _legacy_safe_vol_key_fragment(vol_key) or "default"
    return os.path.join(chat_dir, f"vol_{safe_vol}.json")


def _workbench_memory_chat_path(name: str) -> str:
    """记忆系统工作台会话：全书共享，不按实体隔离。"""
    chat_dir = os.path.join(_data_dir(name), "memory_workbench_chats")
    return os.path.join(chat_dir, "global.json")


def _workbench_plan_chat_path(
    name: str,
    session_level: str = "volume",
    vol_key: str = "",
    block_index: Optional[int] = None,
) -> str:
    """规划工作台会话：volume.json / vol_{key}_blocks.json / vol_{key}_block{n}_chapters.json"""
    chat_dir = os.path.join(_data_dir(name), "plan_workbench_chats")
    level = _normalize_plan_session_level(session_level)
    if level == "volume":
        return os.path.join(chat_dir, "volume.json")
    safe_vol = _safe_vol_key_fragment(vol_key)
    if level == "blocks":
        return os.path.join(chat_dir, f"vol_{safe_vol}_blocks.json")
    return os.path.join(chat_dir, f"vol_{safe_vol}_block{int(block_index)}_chapters.json")


def _legacy_workbench_plan_chat_path(
    name: str,
    session_level: str,
    vol_key: str,
    block_index: Optional[int],
) -> str:
    chat_dir = os.path.join(_data_dir(name), "plan_workbench_chats")
    level = _normalize_plan_session_level(session_level)
    if level == "volume":
        return os.path.join(chat_dir, "volume.json")
    safe_vol = _legacy_safe_vol_key_fragment(vol_key)
    if level == "blocks":
        return os.path.join(chat_dir, f"vol_{safe_vol}_blocks.json")
    return os.path.join(chat_dir, f"vol_{safe_vol}_block{int(block_index)}_chapters.json")


def _legacy_per_block_plan_chat_path(name: str, vol_key: str, block_index: int) -> str:
    """旧版误用：按块序号拆分的块级会话文件（迁移用）。"""
    chat_dir = os.path.join(_data_dir(name), "plan_workbench_chats")
    safe_vol = _safe_vol_key_fragment(vol_key)
    return os.path.join(chat_dir, f"vol_{safe_vol}_block{int(block_index)}_blocks.json")


def _blocks_plan_chat_cleared_marker(name: str, vol_key: str) -> str:
    chat_dir = os.path.join(_data_dir(name), "plan_workbench_chats")
    return os.path.join(chat_dir, f".vol_{_safe_vol_key_fragment(vol_key)}_blocks.cleared")


def _legacy_blocks_plan_chat_cleared_marker(name: str, vol_key: str) -> str:
    chat_dir = os.path.join(_data_dir(name), "plan_workbench_chats")
    return os.path.join(
        chat_dir,
        f".vol_{_legacy_safe_vol_key_fragment(vol_key)}_blocks.cleared",
    )


def _continue_process_log_path(name):
    return os.path.join(_data_dir(name), "continue_process_log.json")


def _continue_process_log_legacy_path(name):
    return os.path.join(_state_path(name), "continue_process_log.json")


def _continue_outline_chat_path(name):
    return os.path.join(_data_dir(name), "continue_outline_chat.json")

CONTINUE_PROCESS_CHANNELS = ("outline", "plot", "state")
CONTINUE_CHAPTER_BATCH_SIZE = 3
CONTINUE_MAX_CHAPTER_NUMBER = 1_000_000


# 外书润色项目标记（仍存放在 work_space/novels/<书名>/）
SOURCE_EXTERNAL_REFINE = "external_refine"
SOURCE_DECONSTRUCT_CONTINUE = "deconstruct_continue"

_CHAPTER_HEADING_RE = re.compile(
    r"^\s*(?:第\s*([0-9０-９零〇一二三四五六七八九十百千万两]+)\s*[章节回]"
    r"|Chapter\s*([0-9０-９]+))\s*(.*)$",
    re.MULTILINE | re.IGNORECASE,
)

_CHINESE_DIGITS = {
    "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
}
_CHINESE_UNITS = {"十": 10, "百": 100, "千": 1000, "万": 10000}


def _parse_chapter_number_token(value: Any) -> Optional[int]:
    token = str(value or "").strip()
    if not token:
        return None
    normalized = token.translate(str.maketrans("０１２３４５６７８９", "0123456789"))
    if normalized.isdigit():
        number = int(normalized)
        return number if 0 < number <= CONTINUE_MAX_CHAPTER_NUMBER else None
    if not all(ch in _CHINESE_DIGITS or ch in _CHINESE_UNITS for ch in normalized):
        return None
    if all(ch in _CHINESE_DIGITS for ch in normalized):
        number = int("".join(str(_CHINESE_DIGITS[ch]) for ch in normalized))
        return number if 0 < number <= CONTINUE_MAX_CHAPTER_NUMBER else None
    total = 0
    section = 0
    digit = 0
    for ch in normalized:
        if ch in _CHINESE_DIGITS:
            digit = _CHINESE_DIGITS[ch]
            continue
        unit = _CHINESE_UNITS[ch]
        if unit == 10000:
            total += (section + digit) * unit
            section = 0
        else:
            section += (digit or 1) * unit
        digit = 0
    number = total + section + digit
    return number if 0 < number <= CONTINUE_MAX_CHAPTER_NUMBER else None


def _chapter_titles_path(name: str) -> str:
    return os.path.join(_data_dir(name), "chapters", "chapter_titles.json")


def _is_external_refine_meta(meta: Optional[dict]) -> bool:
    return isinstance(meta, dict) and meta.get("source") == SOURCE_EXTERNAL_REFINE


def _is_deconstruct_continue_meta(meta: Optional[dict]) -> bool:
    return isinstance(meta, dict) and meta.get("source") == SOURCE_DECONSTRUCT_CONTINUE


def _is_bookshelf_original_meta(meta: Optional[dict]) -> bool:
    if not isinstance(meta, dict):
        return False
    if _is_external_refine_meta(meta) or _is_deconstruct_continue_meta(meta):
        return False
    return True


class NovelManager:

    def __init__(self):
        os.makedirs(NOVELS_ROOT, exist_ok=True)

    def get_questionnaire(self):
        with open(QUESTIONNAIRE_PATH, "r", encoding="utf-8") as f:
            return f.read()

    def list_novels(self):
        novels = []
        if not os.path.exists(NOVELS_ROOT):
            return novels
        for name in sorted(os.listdir(NOVELS_ROOT)):
            try:
                meta_file = _meta_path(name)
            except ValueError:
                continue
            if os.path.isfile(meta_file):
                try:
                    meta = read_json_with_recovery(meta_file, {}, expected_type=dict)
                except Exception:
                    continue
                if not meta.get("world_background"):
                    try:
                        state = StateManager(_state_path(name)).load_world_state()
                        background = state.get("大纲", {}).get("世界背景", "")
                        meta["world_background"] = background
                        if background:
                            atomic_write_json(meta_file, meta)
                    except Exception:
                        meta["world_background"] = ""
                if not _is_bookshelf_original_meta(meta):
                    continue
                novels.append(meta)
        return novels

    def list_refine_projects(self) -> List[Dict[str, Any]]:
        """外书润色项目列表（仅 source=external_refine，位于 work_space/novels/）。"""
        projects: List[Dict[str, Any]] = []
        if not os.path.exists(NOVELS_ROOT):
            return projects
        for folder in sorted(os.listdir(NOVELS_ROOT)):
            try:
                meta_file = _meta_path(folder)
            except ValueError:
                continue
            if not os.path.isfile(meta_file):
                continue
            try:
                with open(meta_file, "r", encoding="utf-8") as f:
                    meta = json.load(f)
            except (OSError, json.JSONDecodeError, ValueError):
                continue
            if not _is_external_refine_meta(meta):
                continue
            name = str(meta.get("name") or folder)
            cfg = self.get_novel_config(name) or {}
            writing_style = (
                (cfg.get("generation") or {}).get("writing_style") or "默认"
            )
            chapters = self._list_external_chapters(name) or []
            projects.append({
                "name": name,
                "folder": folder,
                "source": SOURCE_EXTERNAL_REFINE,
                "created_at": meta.get("created_at"),
                "writing_style": writing_style,
                "chapter_count": len(chapters),
            })
        return projects

    def create_external_refine_project(self, name: str, writing_style: str = "默认") -> Dict[str, Any]:
        """创建外书润色工作区（轻量目录，无大纲/实体）。"""
        name = _validate_workspace_name(name)
        if os.path.exists(_novel_dir(name)):
            raise ValueError(f"项目 '{name}' 已存在")
        os.makedirs(os.path.join(_novel_dir(name), "_novelState"), exist_ok=True)
        for sub in ["chapters/finals", "chapters/refine"]:
            os.makedirs(os.path.join(_data_dir(name), sub), exist_ok=True)
        titles_path = _chapter_titles_path(name)
        atomic_write_json(titles_path, {})
        global_cfg = load_config()
        global_llm = global_cfg.get("llm", {}) if isinstance(global_cfg.get("llm"), dict) else {}
        # 外书项目不固化 agent_models 快照，运行时由全局配置 + 按需覆盖合并
        novel_cfg = {
            "generation": {
                "writing_style": str(writing_style or "默认").strip() or "默认",
            },
            "llm": {
                "provider": str(global_llm.get("provider") or "deepseek").strip() or "deepseek",
            },
        }
        atomic_write_json(_novel_config_path(name), novel_cfg)
        meta = {
            "name": name,
            "source": SOURCE_EXTERNAL_REFINE,
            "status": "refine_only",
            "created_at": datetime.now().isoformat(),
            "config": {"writing_style": novel_cfg["generation"]["writing_style"]},
        }
        atomic_write_json(_meta_path(name), meta)
        _invalidate_novel_key_cache()
        return meta

    def require_external_refine_project(self, name: str) -> Dict[str, Any]:
        meta = self.get_novel_info(name)
        if meta is None:
            raise ValueError("项目不存在")
        if not _is_external_refine_meta(meta):
            raise ValueError("不是外书润色项目")
        return meta

    def update_external_refine_writing_style(self, name: str, writing_style: str) -> None:
        self.require_external_refine_project(name)
        style = str(writing_style or "默认").strip() or "默认"
        cfg = self.get_novel_config(name)
        gen = dict(cfg.get("generation") or {})
        gen["writing_style"] = style
        cfg["generation"] = gen
        _write_novel_config(name, cfg)
        meta = self.get_novel_info(name) or {}
        conf = dict(meta.get("config") or {})
        conf["writing_style"] = style
        self.update_meta(name, {"config": conf})

    def load_chapter_titles(self, name: str) -> Dict[str, str]:
        path = _chapter_titles_path(name)
        if os.path.isfile(path) and os.path.getsize(path) == 0:
            return {}
        data = read_json_with_recovery(path, {}, expected_type=dict)
        out: Dict[str, str] = {}
        for k, v in data.items():
            try:
                num = int(k)
            except (TypeError, ValueError):
                continue
            title = str(v or "").strip()
            if title:
                out[str(num)] = title
        return out

    def save_chapter_titles(self, name: str, titles: Dict[str, str]) -> None:
        os.makedirs(os.path.dirname(_chapter_titles_path(name)), exist_ok=True)
        atomic_write_json(_chapter_titles_path(name), titles)
        self._invalidate_chapters_index(name)

    def get_chapter_display_title(self, name: str, chapter_number: int) -> str:
        titles = self.load_chapter_titles(name)
        return str(titles.get(str(int(chapter_number)), "") or "").strip()

    def upsert_chapter_display_title(self, name: str, chapter_number: int, title: str) -> None:
        """将规划中的章节名称同步到 chapter_titles.json（供章节列表展示）。"""
        t = str(title or "").strip()
        titles = self.load_chapter_titles(name)
        key = str(int(chapter_number))
        if t:
            titles[key] = t
        else:
            titles.pop(key, None)
        self.save_chapter_titles(name, titles)

    def register_external_chapter(self, name: str, chapter_number: int, title: str) -> Dict[str, Any]:
        self.require_external_refine_project(name)
        num = int(chapter_number)
        if num < 1:
            raise ValueError("章节号须为正整数")
        t = str(title or "").strip()
        if not t:
            raise ValueError("章节名称不能为空")
        titles = self.load_chapter_titles(name)
        key = str(num)
        if key in titles:
            raise ValueError(f"第{num}章已存在")
        titles[key] = t
        self.save_chapter_titles(name, titles)
        return {"chapter_number": num, "title": t}

    def update_external_chapter_title(self, name: str, chapter_number: int, title: str) -> Dict[str, Any]:
        self.require_external_refine_project(name)
        num = int(chapter_number)
        t = str(title or "").strip()
        if not t:
            raise ValueError("章节名称不能为空")
        titles = self.load_chapter_titles(name)
        key = str(num)
        if key not in titles:
            raise ValueError("章节不存在")
        titles[key] = t
        self.save_chapter_titles(name, titles)
        return {"chapter_number": num, "title": t}

    def delete_external_chapter(self, name: str, chapter_number: int) -> bool:
        self.require_external_refine_project(name)
        num = int(chapter_number)
        titles = self.load_chapter_titles(name)
        key = str(num)
        if key not in titles:
            raise ValueError("章节不存在")
        del titles[key]
        self.save_chapter_titles(name, titles)
        fm = FileManager(_data_dir(name))
        for path in (
            os.path.join(fm.finals_dir, f"第{num}章.txt"),
            os.path.join(fm.refine_dir, f"第{num}章.txt"),
            fm.legacy_draft_path(num),
        ):
            for target in (path, f"{path}.lastgood"):
                if os.path.isfile(target):
                    os.remove(target)
        return True

    def _list_external_chapters(self, name: str) -> List[Dict[str, Any]]:
        if not os.path.exists(_novel_dir(name)):
            return []
        titles = self.load_chapter_titles(name)
        fm = FileManager(_data_dir(name))
        nums: set[int] = set()
        for k in titles:
            try:
                nums.add(int(k))
            except (TypeError, ValueError):
                pass
        if os.path.isdir(fm.finals_dir):
            for fname in os.listdir(fm.finals_dir):
                if fname.endswith(".txt"):
                    try:
                        nums.add(int(fname.replace("第", "").replace("章.txt", "")))
                    except ValueError:
                        pass
        rows: List[Dict[str, Any]] = []
        for num in sorted(nums):
            title = titles.get(str(num), "")
            fp = os.path.join(fm.finals_dir, f"第{num}章.txt")
            has_file = os.path.isfile(fp)
            size = os.path.getsize(fp) if has_file else 0
            has_content = _text_file_has_content(fp) if has_file else False
            refine_fp = os.path.join(fm.refine_dir, f"第{num}章.txt")
            has_refine = os.path.isfile(refine_fp) and os.path.getsize(refine_fp) > 0
            rows.append({
                "chapter_number": num,
                "title": title,
                "display_title": title or f"第{num}章",
                "size": size,
                "has_final": has_content,
                "has_content": has_content,
                "has_refine": has_refine,
            })
        return rows

    def get_novel_info(self, name):
        try:
            meta_file = _meta_path(name)
        except ValueError:
            return None
        if not os.path.isfile(meta_file):
            return None
        try:
            return read_json_with_recovery(meta_file, {}, expected_type=dict) or None
        except Exception:
            return None

    def update_meta(self, name, updates):
        with _meta_locks[str(name or "")]:
            meta = self.get_novel_info(name)
            if meta is None:
                return
            meta.update(updates)
            atomic_write_json(_meta_path(name), meta)

    def create_novel_workspace(self, name, answers, outline, conversations: dict = None,
                               tmp_dir: str = "", initial_status: str = ""):
        name = _validate_workspace_name(name)
        if os.path.exists(_novel_dir(name)):
            raise ValueError(f"小说 '{name}' 已存在")
        os.makedirs(os.path.join(_novel_dir(name), "_novelState"), exist_ok=True)
        for sub in ["chapters/finals", "backups", "logs", "progress"]:
            os.makedirs(os.path.join(_data_dir(name), sub), exist_ok=True)

        # 初始化实体系统目录
        state_dir = _state_path(name)
        for sub in ["entity_cards/characters", "entity_cards/locations",
                    "entity_cards/items", "entity_cards/factions",
                    "entity_cards/archived", "snapshots"]:
            os.makedirs(os.path.join(state_dir, sub), exist_ok=True)

        # 初始化伏笔账本
        ForeshadowLedger(state_dir)

        sm = StateManager(_state_path(name))
        from utils.chapter_plan_helpers import (
            bootstrap_volume_outlines_from_outline,
            normalize_outline_volume_structure,
        )

        outline, _ = normalize_outline_volume_structure(outline)
        empty = sm.create_empty_state()
        empty["大纲"] = outline
        sm.save_world_state(empty)

        # 从全局配置复制 memory_system / generation / agent_injection；Agent 模型只存全局 generation_config
        global_cfg = load_config()
        global_llm = dict(global_cfg.get("llm", {}))
        novel_cfg = {
            "memory_system": dict(global_cfg.get("memory_system", {})),
            "generation": dict(global_cfg.get("generation", {})),
            "agent_injection": global_cfg.get("agent_injection", {}),
            "llm": {
                "provider": str(global_llm.get("provider") or "deepseek").strip() or "deepseek",
            },
        }
        self._apply_questionnaire_config_overrides(novel_cfg, answers)
        _write_novel_config(name, novel_cfg)

        # 初始化小说专属的 conversation_id 存储文件，写入大纲生成时产生的 conversation_id
        conv_file = os.path.join(_novel_dir(name), "conversations.json")
        atomic_write_json(conv_file, conversations or {})

        self._write_answers_md(name, answers)

        config = {            "theme": answers.get("一、核心定位", {}).get("一句话卖点", ""),
            "type": answers.get("二、类型与风格", {}).get("主类型", ""),
            "chapters": outline.get("小说信息", {}).get("总章节数", 0),
            "settings": answers,
        }
        meta = {
            "name": name,
            "config": config,
            "created_at": datetime.now().isoformat(),
            "status": self._resolve_initial_novel_status(outline, initial_status),
            "completed_chapters": 0,
        }
        atomic_write_json(_meta_path(name), meta)

        # 将大纲生成阶段落盘到临时目录的 Markdown 注入文档迁移到小说目录
        if tmp_dir:
            self._migrate_tmp_outline_inputs(tmp_dir, name)

        # 从大纲自动初始化实体卡片
        self.initialize_entities_from_outline(name)

        boot = bootstrap_volume_outlines_from_outline(outline)
        if boot:
            atomic_write_json(_volume_outlines_path(name), boot)

        _invalidate_novel_key_cache()

    def _migrate_tmp_outline_inputs(self, tmp_dir: str, name: str) -> None:
        """将 tempdir 下 data/input/<agent>/* 迁移到小说目录，保留大纲阶段的注入 Markdown。"""
        candidate = os.path.realpath(os.path.abspath(str(tmp_dir or "")))
        temp_root = os.path.realpath(tempfile.gettempdir())
        try:
            within_temp = os.path.commonpath((candidate, temp_root)) == temp_root
        except ValueError:
            within_temp = False
        if not within_temp or candidate == temp_root:
            raise ValueError("大纲临时目录不在系统临时目录内，已拒绝迁移")
        src_root = os.path.join(candidate, "data", "input")
        if not os.path.isdir(src_root):
            return
        dst_root = os.path.join(_data_dir(name), "input")
        os.makedirs(dst_root, exist_ok=True)
        for agent_key in os.listdir(src_root):
            src_agent_dir = os.path.join(src_root, agent_key)
            if not os.path.isdir(src_agent_dir):
                continue
            dst_agent_dir = os.path.join(dst_root, agent_key)
            os.makedirs(dst_agent_dir, exist_ok=True)
            for fname in os.listdir(src_agent_dir):
                src_f = os.path.join(src_agent_dir, fname)
                dst_f = os.path.join(dst_agent_dir, fname)
                if os.path.isfile(src_f):
                    try:
                        shutil.copyfile(src_f, dst_f)
                    except Exception:
                        pass
        # 清理临时目录（若无法删除不影响流程）
        try:
            shutil.rmtree(candidate, ignore_errors=True)
        except Exception:
            pass

    def _write_answers_md(self, name, answers):
        section_map = [
            ("一、核心定位", [("一句话卖点", "一句话卖点/核心钩子"), ("核心主题", "核心主题/想传递的感受")]),
            ("二、类型与风格", [("主类型", "主类型"), ("细分类型标签", "细分类型标签"), ("叙事风格", "整体叙事风格偏向"), ("目标读者", "目标读者群体"), ("频道定位", "频道定位")]),
            ("三、故事基础设定", [("世界观背景", "故事时代/世界观背景"), ("核心世界观规则", "核心世界观规则/特殊设定"), ("金手指与系统设定", "金手指与系统设定"), ("主角身份特质", "主角核心身份/特质"), ("角色命名风格", "角色命名风格"), ("禁用名字（可选）", "禁用名字"), ("核心冲突类型", "核心冲突类型")]),
            ("四、创作规模与节奏", [("总篇幅", "预计总篇幅"), ("分卷阶段", "预计分卷/故事阶段"), ("创作节奏", "希望的创作节奏")]),
            ("五、参考与偏好", [("参考作品", "参考作品及欣赏点"), ("不想出现的元素", "不想出现的元素/雷点"), ("最在意的部分", "最在意的创作部分")]),
            ("六、协作偏好", [("协作角色", "希望我承担的角色"), ("协作方式", "协作方式偏好")]),
            ("七、系统初始预设", [("生成策略预设", "生成策略预设"), ("一致性保护等级", "一致性保护等级"), ("角色管理策略", "角色管理策略"), ("伏笔策略", "伏笔策略")]),
        ]
        lines = []
        for section_title, fields in section_map:
            lines.append(f"## {section_title}\n")
            section_data = answers.get(section_title, {})
            for i, (key, label) in enumerate(fields, 1):
                value = section_data.get(key, "")
                lines.append(f"{i}. **{label}**：\n\n > {value or '（未填写）'}\n")
            lines.append("\n---\n")
        atomic_write_text(_answers_path(name), "\n".join(lines), keep_last_good=True)

    def _outline_writing_ready(self, outline: dict) -> bool:
        if not isinstance(outline, dict):
            return False
        info = outline.get("小说信息") if isinstance(outline.get("小说信息"), dict) else {}
        sk = outline.get("叙事骨架") if isinstance(outline.get("叙事骨架"), dict) else {}
        volumes = outline.get("卷结构") if isinstance(outline.get("卷结构"), dict) else {}
        def _has(v):
            if v is None:
                return False
            if isinstance(v, (list, dict)):
                return len(v) > 0
            return bool(str(v).strip())
        return (
            _has(info.get("书名"))
            and _has(outline.get("全书故事"))
            and _has(sk.get("结构模型"))
            and len(volumes) >= 1
        )

    def _resolve_initial_novel_status(self, outline: dict, initial_status: str = "") -> str:
        st = str(initial_status or "").strip()
        if st in ("created", "outline_done"):
            return st
        return "outline_done" if self._outline_writing_ready(outline) else "created"

    def _apply_questionnaire_config_overrides(self, cfg: dict, answers: dict):
        section = answers.get("七、系统初始预设", {}) if isinstance(answers, dict) else {}
        style_section = answers.get("二、类型与风格", {}) if isinstance(answers, dict) else {}
        ms = cfg.setdefault("memory_system", {})
        gen = cfg.setdefault("generation", {})
        mult = ms.setdefault("importance_cooling_multiplier", {"core": 0, "major": 2.0, "minor": 0.5})

        strategy = section.get("生成策略预设", "")
        if strategy in ("高连贯优先",):
            ms["recent_full_chapters"] = 2
            ms["recent_summary_chapters"] = 4
            ms["recent_key_info_chapters"] = 6
            ms["max_entity_timeline_entries"] = 8
            ms["cooling_window"] = 12
            ms["cold_window"] = 36
            ms["max_active_foreshadows"] = 30
            gen["max_retries"] = max(4, int(gen.get("max_retries", 3)))
            gen["logic_check_strict"] = False
            gen["enable_logic_check"] = False
        elif strategy in ("电影级连贯（最稳）",):
            ms["recent_full_chapters"] = 3
            ms["recent_summary_chapters"] = 5
            ms["recent_key_info_chapters"] = 8
            ms["max_entity_timeline_entries"] = 10
            ms["cooling_window"] = 16
            ms["cold_window"] = 45
            ms["max_active_foreshadows"] = 35
            gen["max_retries"] = max(5, int(gen.get("max_retries", 3)))
            gen["logic_check_strict"] = False
            gen["enable_logic_check"] = False
        elif strategy == "高速度优先":
            ms["recent_full_chapters"] = 1
            ms["recent_summary_chapters"] = 1
            ms["recent_key_info_chapters"] = 2
            ms["max_entity_timeline_entries"] = 3
            ms["cooling_window"] = 5
            ms["cold_window"] = 15
            ms["max_active_foreshadows"] = 15
            gen["max_retries"] = min(2, int(gen.get("max_retries", 3)))
            gen["logic_check_strict"] = False
            gen["enable_logic_check"] = False
        elif strategy in ("实验探索（高随机）",):
            ms["recent_full_chapters"] = 1
            ms["recent_summary_chapters"] = 1
            ms["recent_key_info_chapters"] = 2
            ms["max_entity_timeline_entries"] = 3
            ms["cooling_window"] = 4
            ms["cold_window"] = 12
            ms["max_active_foreshadows"] = 12
            gen["max_retries"] = min(2, int(gen.get("max_retries", 3)))
            gen["logic_check_strict"] = False
            gen["enable_logic_check"] = False
        else:
            ms["recent_full_chapters"] = ms.get("recent_full_chapters", 1)
            ms["recent_summary_chapters"] = ms.get("recent_summary_chapters", 2)
            ms["recent_key_info_chapters"] = ms.get("recent_key_info_chapters", 3)
            ms["max_entity_timeline_entries"] = ms.get("max_entity_timeline_entries", 5)
            gen["logic_check_strict"] = bool(gen.get("logic_check_strict", False))
            gen["enable_logic_check"] = bool(gen.get("enable_logic_check", gen.get("logic_check_strict", False)))

        strictness = section.get("一致性保护等级", "")
        if strictness == "严格":
            gen["logic_check_strict"] = False
            gen["enable_logic_check"] = False
            ms["recent_key_info_chapters"] = max(int(ms.get("recent_key_info_chapters", 3)), 4)
            ms["max_entity_timeline_entries"] = max(int(ms.get("max_entity_timeline_entries", 5)), 6)
        elif strictness == "宽松":
            gen["logic_check_strict"] = False
            gen["enable_logic_check"] = False

        role_policy = section.get("角色管理策略", "")
        if role_policy in ("核心角色永不冷却", "主角团绑定（防错位）"):
            mult["core"] = 0
            mult["major"] = max(float(mult.get("major", 2.0)), 2.0)
            mult["minor"] = max(float(mult.get("minor", 0.5)), 0.8)
            if role_policy == "主角团绑定（防错位）":
                ms["cooling_window"] = max(int(ms.get("cooling_window", 20)), 10)
                ms["cold_window"] = max(int(ms.get("cold_window", 50)), 30)
        elif role_policy == "激进压缩":
            mult["core"] = 0
            mult["major"] = 1.2
            mult["minor"] = 0.5
            ms["cooling_window"] = min(int(ms.get("cooling_window", 20)), 6)
            ms["cold_window"] = min(int(ms.get("cold_window", 50)), 16)
        elif role_policy == "平衡冷却":
            mult["core"] = 0
            mult["major"] = 2.0
            mult["minor"] = 0.8

        foreshadow = section.get("伏笔策略", "")
        if foreshadow == "密集（最多30条）":
            ms["max_active_foreshadows"] = 30
            ms["foreshadow_dormant_window"] = max(int(ms.get("foreshadow_dormant_window", 30)), 40)
        elif foreshadow == "剧情驱动（最多16条）":
            ms["max_active_foreshadows"] = 16
            ms["foreshadow_dormant_window"] = 28
        elif foreshadow == "精简（最多12条）":
            ms["max_active_foreshadows"] = 12
            ms["foreshadow_dormant_window"] = min(int(ms.get("foreshadow_dormant_window", 30)), 20)
        elif foreshadow == "稳健（最多20条）":
            ms["max_active_foreshadows"] = 20

        # 将问卷叙事风格映射为 writer 写作风格，便于长期稳定复现偏好的语气。
        narrative_style = str(style_section.get("叙事风格", "") or "").strip()
        if narrative_style in {"爽文快节奏", "轻松幽默", "甜宠治愈", "虐恋拉扯"}:
            gen["writing_style"] = "口语化强代入"
        elif narrative_style in {"高压悬疑", "现实质感", "暗黑生存"}:
            gen["writing_style"] = "克制纪实"
        elif narrative_style in {"稳扎稳打", "群像史诗"}:
            gen["writing_style"] = "稳健叙事"

    def delete_novel(self, name):
        name = _validate_workspace_name(name)
        novel_dir = _novel_dir(name)
        if not os.path.exists(novel_dir):
            raise ValueError(f"小说 '{name}' 不存在")
        shutil.rmtree(novel_dir)
        _invalidate_novel_key_cache()

    def get_world_state(self, name):
        if not os.path.exists(_novel_dir(name)):
            return None
        return StateManager(_state_path(name)).load_world_state()

    def list_chapters(self, name):
        if not os.path.exists(_novel_dir(name)):
            return None
        cached = self._load_chapters_index(name)
        if cached is not None:
            return self._decorate_continue_source_rows(name, cached)
        self._maybe_migrate_chapter_drafts(name)
        meta = self.get_novel_info(name)
        if _is_external_refine_meta(meta):
            return self._list_external_chapters(name)
        data_root = _data_dir(name)
        finals_dir = os.path.join(data_root, "chapters", "finals")
        by_num: Dict[int, Dict[str, Any]] = {}

        fm = FileManager(data_root)
        titles = self.load_chapter_titles(name)

        if os.path.exists(finals_dir):
            for fname in sorted(os.listdir(finals_dir)):
                if fname.endswith(".txt"):
                    num_str = fname.replace("第", "").replace("章.txt", "")
                    try:
                        num = int(num_str)
                        fp = os.path.join(finals_dir, fname)
                        has_content = _text_file_has_content(fp)
                        by_num[num] = {
                            "chapter_number": num,
                            "title": titles.get(str(num), "") or f"第{num}章",
                            "size": os.path.getsize(fp),
                            "has_final": True,
                            "has_content": has_content,
                        }
                    except ValueError:
                        pass
                elif fname.endswith("_metadata.json"):
                    num_str = fname.replace("第", "").replace("章_metadata.json", "")
                    try:
                        num = int(num_str)
                    except ValueError:
                        continue
                    if num in by_num:
                        continue
                    by_num[num] = {
                        "chapter_number": num,
                        "title": titles.get(str(num), "") or f"第{num}章",
                        "size": 0,
                        "has_final": False,
                    }

        for num, row in by_num.items():
            row["state_updated"] = self._chapter_state_updated_flag(name, num, fm)
            meta = fm.load_chapter_metadata(num)
            row["is_blank_chapter"] = bool(meta.get("blank")) if meta else False
            row["imported"] = bool(meta.get("imported")) if meta else False
            row["origin"] = str((meta or {}).get("origin") or "").strip()

        chapters = sorted(by_num.values(), key=lambda x: x["chapter_number"])
        chapters = self._decorate_continue_source_rows(name, chapters)
        self._save_chapters_index(name, chapters)
        return chapters

    def _decorate_continue_source_rows(
        self,
        name: str,
        chapters: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        """给续写项目章节附加来源标记，供 UI 区分导入基线与后来生成正文。"""
        meta = self.get_novel_info(name) or {}
        if not _is_deconstruct_continue_meta(meta):
            return chapters
        rows = [dict(row) for row in chapters]
        cm = meta.get("continue_meta") if isinstance(meta.get("continue_meta"), dict) else {}
        has_source_numbers = "source_chapter_numbers" in cm
        source_numbers = {
            int(number)
            for number in (cm.get("source_chapter_numbers") or [])
            if str(number).strip().isdigit() and 0 < int(number) <= CONTINUE_MAX_CHAPTER_NUMBER
        }
        explicit_imported = {
            int(row.get("chapter_number") or 0)
            for row in rows
            if row.get("origin") == "imported" or row.get("imported")
        }
        explicit_generated = {
            int(row.get("chapter_number") or 0)
            for row in rows
            if row.get("origin") == "generated"
        }
        baseline_max = int(cm.get("readiness_baseline_max_chapter") or 0)
        if not has_source_numbers:
            source_numbers = set(explicit_imported)
            if baseline_max > 0:
                source_numbers.update({
                    int(row.get("chapter_number") or 0)
                    for row in rows
                    if 0 < int(row.get("chapter_number") or 0) <= baseline_max
                })
            elif not explicit_imported:
                # 旧项目在首次明确来源前，只能将当前已有正文视为导入基线。
                source_numbers = {
                    int(row.get("chapter_number") or 0)
                    for row in rows
                    if int(row.get("size") or 0) > 0 or row.get("has_content")
                }
        source_numbers.update(explicit_imported)
        source_numbers.difference_update(explicit_generated)
        for row in rows:
            number = int(row.get("chapter_number") or 0)
            row["continue_source"] = number in source_numbers
        return rows

    def _chapters_index_path(self, name: str) -> str:
        return os.path.join(_data_dir(name), "chapters_index.json")

    def _chapters_source_fingerprint(self, name: str) -> str:
        """目录内容指纹，用于判断 chapters_index 是否仍有效。"""
        data_root = _data_dir(name)
        digest = hashlib.sha256()
        for sub in ("chapters/finals",):
            d = os.path.join(data_root, sub)
            if not os.path.isdir(d):
                digest.update(f"{sub}:missing\n".encode("utf-8"))
                continue
            try:
                with os.scandir(d) as scan:
                    entries = sorted(scan, key=lambda item: item.name)
            except OSError:
                digest.update(f"{sub}:unreadable\n".encode("utf-8"))
                continue
            digest.update(f"{sub}:{len(entries)}\n".encode("utf-8"))
            for entry in entries:
                try:
                    stat = entry.stat(follow_symlinks=False)
                    row = (
                        f"{entry.name}\0{stat.st_size}\0{stat.st_mtime_ns}"
                        f"\0{getattr(stat, 'st_ino', 0)}\n"
                    )
                except OSError:
                    row = f"{entry.name}\0unreadable\n"
                digest.update(row.encode("utf-8", errors="surrogatepass"))

        titles_path = _chapter_titles_path(name)
        try:
            stat = os.stat(titles_path, follow_symlinks=False)
            titles_row = (
                f"chapter_titles\0{stat.st_size}\0{stat.st_mtime_ns}"
                f"\0{getattr(stat, 'st_ino', 0)}\n"
            )
        except OSError:
            titles_row = "chapter_titles\0missing\n"
        digest.update(titles_row.encode("utf-8"))
        return digest.hexdigest()

    def _save_chapters_index(self, name: str, chapters: List[Dict[str, Any]]) -> None:
        try:
            payload = {
                "version": 2,
                "fingerprint": self._chapters_source_fingerprint(name),
                "chapters": chapters,
                "updated_at": datetime.now().isoformat(),
            }
            path = self._chapters_index_path(name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            atomic_write_json(path, payload, indent=None)
        except OSError:
            pass

    def _load_chapters_index(self, name: str) -> Optional[List[Dict[str, Any]]]:
        path = self._chapters_index_path(name)
        if not os.path.isfile(path):
            return None
        try:
            with open(path, "r", encoding="utf-8") as f:
                payload = json.load(f)
            if int(payload.get("version") or 0) != 2:
                return None
            if payload.get("fingerprint") != self._chapters_source_fingerprint(name):
                return None
            chapters = payload.get("chapters")
            return chapters if isinstance(chapters, list) else None
        except (OSError, json.JSONDecodeError, TypeError, ValueError):
            return None

    def list_chapters_bundle(self, name: str) -> Optional[Dict[str, Any]]:
        """单次扫描返回章节列表及 pending/next/latest 元数据。"""
        chapters = self.list_chapters(name)
        if chapters is None:
            return None
        pending: Optional[int] = None
        latest = 0
        for c in chapters:
            num = int(c["chapter_number"])
            if not c.get("state_updated", False):
                if pending is None or num < pending:
                    pending = num
            elif num > latest:
                latest = num
        next_ch = pending if pending is not None else latest + 1
        return {
            "chapters": chapters,
            "pending_chapter": pending,
            "next_chapter": next_ch,
            "latest_state_updated": latest,
        }

    def _maybe_migrate_chapter_drafts(self, name: str) -> None:
        if not os.path.exists(_novel_dir(name)):
            return
        fm = FileManager(_data_dir(name))
        if fm.migrate_legacy_drafts() > 0:
            self._invalidate_chapters_index(name)

    def get_chapter_content(self, name, chapter_number, version="final"):
        """
        读取章节正文（统一 finals 单文件；version 参数保留兼容）。
        文件存在即返回字符串（可为空）；不存在时返回 None（404）。
        """
        try:
            num = int(chapter_number)
        except (TypeError, ValueError):
            return None
        if num < 1 or not os.path.exists(_novel_dir(name)):
            return None
        self._maybe_migrate_chapter_drafts(name)
        meta = self.get_novel_info(name)
        fm = FileManager(_data_dir(name))
        fp = os.path.join(fm.finals_dir, f"第{num}章.txt")
        meta_fp = fm.chapter_metadata_path(num)

        if os.path.isfile(fp):
            return fm.load_final_chapter(num)
        if os.path.isfile(meta_fp):
            return ""
        if _is_external_refine_meta(meta):
            titles = self.load_chapter_titles(name)
            if str(num) in titles:
                return ""
        return None

    def _chapter_state_updated_flag(
            self, name: str, chapter_number: int, fm: Optional["FileManager"] = None) -> bool:
        """章节是否已完成状态更新。有 metadata 时以 metadata 为准；否则有非空终稿视为历史已完成章。"""
        if fm is None:
            fm = FileManager(_data_dir(name))
        meta = fm.load_chapter_metadata(chapter_number)
        if meta is not None and "state_updated" in meta:
            return bool(meta.get("state_updated"))
        final_fp = os.path.join(fm.finals_dir, f"第{chapter_number}章.txt")
        if os.path.isfile(final_fp):
            try:
                return os.path.getsize(final_fp) > 0
            except OSError:
                return False
        return False

    def is_chapter_state_updated(self, name: str, chapter_number: int) -> bool:
        if not os.path.exists(_novel_dir(name)):
            return False
        return self._chapter_state_updated_flag(name, int(chapter_number))

    def mark_chapter_state_updated(self, name: str, chapter_number: int, *, blank: bool = False) -> None:
        fm = FileManager(_data_dir(name))
        prev = fm.load_chapter_metadata(chapter_number) or {}
        prev.update({
            "state_updated": True,
            "state_updated_at": datetime.now().isoformat(),
        })
        prev.pop("state_pending_at", None)
        if blank:
            prev["blank"] = True
        fm.save_chapter_metadata(chapter_number, prev)
        self._invalidate_chapters_index(name)

    def mark_chapter_state_pending(
            self, name: str, chapter_number: int, *, blank: bool = False) -> None:
        """正文发生写入后立即失效旧状态，避免无 metadata 的终稿被兼容逻辑误判为已完成。"""
        fm = FileManager(_data_dir(name))
        prev = fm.load_chapter_metadata(chapter_number) or {}
        project_meta = self.get_novel_info(name) or {}
        if _is_deconstruct_continue_meta(project_meta) and not prev.get("origin"):
            cm = project_meta.get("continue_meta") if isinstance(
                project_meta.get("continue_meta"), dict
            ) else {}
            source_numbers = {
                int(number)
                for number in (cm.get("source_chapter_numbers") or [])
                if str(number).strip().isdigit()
            }
            prev["origin"] = (
                "imported"
                if prev.get("imported") or int(chapter_number) in source_numbers
                else "generated"
            )
        prev.update({
            "state_updated": False,
            "state_pending_at": datetime.now().isoformat(),
            "blank": bool(blank),
        })
        prev.pop("state_updated_at", None)
        fm.save_chapter_metadata(chapter_number, prev)
        self._invalidate_chapters_index(name)

    def get_pending_chapter_number(self, name: str) -> Optional[int]:
        """返回尚未完成状态更新的最小章号（含空白章与生成中的草稿）；无则 None。"""
        chapters = self.list_chapters(name) or []
        pending = [
            int(c["chapter_number"])
            for c in chapters
            if not c.get("state_updated", False)
        ]
        return min(pending) if pending else None

    def get_pending_blank_chapter_number(self, name: str) -> Optional[int]:
        """仅返回用户「添加空白章」创建、尚未后处理的章号。"""
        chapters = self.list_chapters(name) or []
        pending = [
            int(c["chapter_number"])
            for c in chapters
            if c.get("is_blank_chapter") and not c.get("state_updated", False)
        ]
        return min(pending) if pending else None

    def get_latest_state_updated_chapter(self, name: str) -> int:
        chapters = self.list_chapters(name) or []
        done = [
            int(c["chapter_number"])
            for c in chapters
            if c.get("state_updated", False)
        ]
        return max(done) if done else 0

    def get_workflow_test_context(self, name: str) -> Optional[Dict[str, Any]]:
        """返回试运行唯一允许使用的当前状态基线及模拟目标章。"""
        bundle = self.list_chapters_bundle(name)
        if bundle is None:
            return None
        baseline = max(0, int(bundle.get("latest_state_updated") or 0))
        pending = bundle.get("pending_chapter")
        return {
            "novel_name": name,
            "baseline_chapter": baseline,
            "target_chapter": baseline + 1,
            "pending_chapter": int(pending) if pending is not None else None,
            "has_completed_baseline": baseline > 0,
        }

    def get_next_writable_chapter_number(self, name: str) -> int:
        pending = self.get_pending_chapter_number(name)
        if pending is not None:
            return pending
        return self.get_latest_state_updated_chapter(name) + 1

    def assert_can_start_chapter(self, name: str, chapter_number: int) -> None:
        num = int(chapter_number)
        if num < 1:
            raise ValueError("章节号须为正整数")
        pending = self.get_pending_chapter_number(name)
        if pending is not None:
            if pending != num:
                raise ValueError(f"请先完成第{pending}章的检验与状态更新")
            return

        latest = self.get_latest_state_updated_chapter(name)
        if num == latest + 1:
            return
        # 允许安全重生成最后一章；真正执行前会先恢复到上一章结束状态。
        if latest > 0 and num == latest:
            return
        if num < latest:
            raise ValueError(
                f"第{num}章之后已有已完成章节；请先回退后续章节再重新生成"
            )
        raise ValueError(f"请先完成第{max(1, latest + 1)}章，再生成第{num}章")

    def prepare_chapter_for_generation(self, name: str, chapter_number: int) -> bool:
        """在生成锁内准备章节，避免重试/重生成把旧状态重复叠加。

        新章节且从未落过状态时不做磁盘变更；最后一章重生成或上次在状态
        更新后中断时，先恢复到上一章结束状态，再把本章标记为待处理。
        """
        num = int(chapter_number)
        self.assert_can_start_chapter(name, num)
        if not self._chapter_has_applied_state(name, num):
            return False
        restored = self.prepare_chapter_state_reprocessing(name, num, force=True)
        try:
            self.mark_chapter_state_pending(name, num)
        except Exception:
            # 状态已经回到 N-1、但 metadata 写入失败时，尽力恢复本章完成态，
            # 避免界面仍显示“已完成”而世界状态实际少一章。
            if self._state_backup_is_usable(name, num):
                self.restore_state_backup_for_chapter(name, num)
            raise
        return bool(restored)

    def chapter_exists(self, name: str, chapter_number: int) -> bool:
        chapters = self.list_chapters(name) or []
        return any(int(c["chapter_number"]) == int(chapter_number) for c in chapters)

    def _is_empty_placeholder_chapter(self, name: str, chapter_number: int) -> bool:
        """无正文、未完成状态更新的空草稿占位（如浏览规划章时遗留），可规范为空白章。"""
        num = int(chapter_number)
        if not self.chapter_exists(name, num):
            return False
        if self.is_chapter_state_updated(name, num):
            return False
        content = self.get_chapter_content(name, num)
        if content is None:
            return True
        return not str(content).strip()

    def assert_can_create_blank_chapter(self, name: str, chapter_number: int) -> None:
        """添加空白章：允许跳过仅含空占位的未完成章，便于在已规划范围之后追加新章。"""
        num = int(chapter_number)
        if num < 1:
            raise ValueError("章节号须为正整数")
        chapters = self.list_chapters(name) or []
        for c in chapters:
            cn = int(c["chapter_number"])
            if cn >= num:
                continue
            if c.get("state_updated"):
                continue
            if not self._is_empty_placeholder_chapter(name, cn):
                raise ValueError(f"请先完成第{cn}章的检验与状态更新")
        if num > 1:
            prev = num - 1
            if self._is_empty_placeholder_chapter(name, prev):
                return
            if not self.is_chapter_state_updated(name, prev):
                raise ValueError(f"请先完成第{prev}章的检验与状态更新")
            content = self.get_chapter_content(name, prev)
            if content is None or not str(content).strip():
                raise ValueError(f"缺少第{prev}章正文，无法添加第{num}章")

    def create_blank_chapter(
            self, name: str, chapter_number: Optional[int] = None, title: str = "") -> Dict[str, Any]:
        if not os.path.exists(_novel_dir(name)):
            raise ValueError(f"小说 '{name}' 不存在")
        num = int(chapter_number) if chapter_number is not None else self.get_next_writable_chapter_number(name)
        if num < 1 or num > CONTINUE_MAX_CHAPTER_NUMBER:
            raise ValueError("章节号须为正整数")
        self.assert_can_create_blank_chapter(name, num)
        fm = FileManager(_data_dir(name))
        if self.chapter_exists(name, num):
            if not self._is_empty_placeholder_chapter(name, num):
                raise ValueError(f"第{num}章已存在")
            prev_meta = fm.load_chapter_metadata(num) or {}
            prev_meta.update({
                "state_updated": False,
                "blank": True,
                "created_at": prev_meta.get("created_at") or datetime.now().isoformat(),
            })
            if _is_deconstruct_continue_meta(self.get_novel_info(name)) and not prev_meta.get("origin"):
                prev_meta["origin"] = "generated"
            fm.save_chapter_metadata(num, prev_meta)
            fm.save_chapter_file(num, "", "final")
        else:
            fm.save_chapter_file(num, "", "final")
            chapter_meta = {
                "state_updated": False,
                "blank": True,
                "created_at": datetime.now().isoformat(),
            }
            if _is_deconstruct_continue_meta(self.get_novel_info(name)):
                chapter_meta["origin"] = "generated"
            fm.save_chapter_metadata(num, chapter_meta)
        t = str(title or "").strip()
        if t:
            titles = self.load_chapter_titles(name)
            titles[str(num)] = t
            self.save_chapter_titles(name, titles)
        self._invalidate_chapters_index(name)
        return {
            "chapter_number": num,
            "title": t,
            "state_updated": False,
            "has_final": True,
        }

    def _invalidate_chapters_index(self, name: str) -> None:
        path = self._chapters_index_path(name)
        try:
            if os.path.isfile(path):
                os.remove(path)
        except OSError:
            pass

    def save_chapter_content(self, name: str, chapter_number: int, content: str, version: str = "final") -> bool:
        """保存章节正文（统一写入 finals；version 参数保留兼容）。

        非最后一章允许直接小修正文并保留已有状态（不强制回退、不标 pending）。
        最后一章改动后仍标 pending，便于再跑状态更新。
        """
        num = int(chapter_number)
        if num < 1 or num > CONTINUE_MAX_CHAPTER_NUMBER:
            raise ValueError("章节号须为正整数")
        if not os.path.exists(_novel_dir(name)):
            return False
        fm = FileManager(_data_dir(name))
        previous = fm.load_final_chapter(num) if os.path.isfile(
            os.path.join(fm.finals_dir, f"第{num}章.txt")
        ) else None
        text = str(content)
        meta = self.get_novel_info(name)
        changed = previous != text
        rows = self.list_chapters(name) or []
        current_row = next(
            (row for row in rows if int(row.get("chapter_number") or 0) == num),
            None,
        )
        later_rows = [
            row for row in rows
            if int(row.get("chapter_number") or 0) > num
        ]
        is_continue_source = (
            _is_deconstruct_continue_meta(meta)
            and bool((current_row or {}).get("continue_source"))
        )
        if changed and not _is_external_refine_meta(meta) and later_rows and is_continue_source:
            if any(not row.get("continue_source") for row in later_rows):
                raise ValueError(
                    "该来源章节之后已有创作正文。为避免状态错乱，请先回退后续创作章节再修改"
                )
        fm.save_chapter_file(num, text, "final")
        if changed and not _is_external_refine_meta(meta):
            if not later_rows:
                # 最后一章：写入后失效旧状态，提示用户再跑状态更新
                self.mark_chapter_state_pending(name, num)
            elif is_continue_source:
                # 解构续写：改来源章且后面仍是来源章时，级联标 pending
                self.mark_chapter_state_pending(name, num)
                for row in later_rows:
                    if row.get("continue_source"):
                        self.mark_chapter_state_pending(
                            name, int(row.get("chapter_number") or 0),
                        )
            # 其余「中间章节」小修：只改正文，保留 state_updated，不要求回退/重跑状态
        self._invalidate_chapters_index(name)
        return True

    def get_refine_chapter_content(self, name: str, chapter_number: int) -> Optional[str]:
        """读取润色稿；文件不存在时返回 None。"""
        if not os.path.exists(_novel_dir(name)):
            return None
        fm = FileManager(_data_dir(name))
        fp = os.path.join(fm.refine_dir, f"第{chapter_number}章.txt")
        if not os.path.isfile(fp):
            return None
        return fm.load_refine_chapter(chapter_number)

    def save_refine_chapter_content(self, name: str, chapter_number: int, content: str) -> bool:
        """保存润色稿至 data/chapters/refine/第N章.txt"""
        if not os.path.exists(_novel_dir(name)):
            return False
        fm = FileManager(_data_dir(name))
        fm.save_refine_chapter(chapter_number, content)
        return True

    def delete_refine_chapter_content(self, name: str, chapter_number: int) -> bool:
        """删除润色稿文件"""
        if not os.path.exists(_novel_dir(name)):
            return False
        fm = FileManager(_data_dir(name))
        return fm.delete_refine_chapter(chapter_number)

    def get_chapter_logic_review(self, name: str, chapter_number: int) -> Optional[Dict[str, Any]]:
        if not os.path.exists(_novel_dir(name)):
            return None
        return StateManager(_state_path(name)).get_chapter_logic_review(chapter_number)

    def patch_chapter_logic_issue(
            self, name: str, chapter_number: int, issue_index: int, status: str) -> bool:
        if not os.path.exists(_novel_dir(name)):
            return False
        return StateManager(_state_path(name)).patch_logic_issue_user_status(
            chapter_number, issue_index, status)

    def _reset_state_to_outline(self, name: str) -> None:
        """
        将 _novelState 重置为“只有大纲”的初始状态（用于回退到第1章之前）。
        会保留该小说的 novel_config.json / volume_outlines.json（若存在）。
        """
        state_dir = _state_path(name)
        outline = StateManager(state_dir).load_world_state().get("大纲", {})

        # 保留少量配置文件（其余状态文件重置）
        keep_files: Dict[str, Any] = {}
        for fn in ("novel_config.json", "volume_outlines.json"):
            p = os.path.join(state_dir, fn)
            if os.path.exists(p) and os.path.isfile(p):
                try:
                    with open(p, "r", encoding="utf-8") as f:
                        keep_files[fn] = json.load(f)
                except Exception:
                    # 若解析失败则不保留，避免写回坏文件
                    pass

        if os.path.exists(state_dir):
            shutil.rmtree(state_dir)
        os.makedirs(state_dir, exist_ok=True)

        # 重新创建实体系统目录（与 create_novel_workspace 保持一致）
        for sub in ["entity_cards/characters", "entity_cards/locations",
                    "entity_cards/items", "entity_cards/factions",
                    "entity_cards/archived", "snapshots"]:
            os.makedirs(os.path.join(state_dir, sub), exist_ok=True)

        # 重新初始化伏笔账本（确保结构存在）
        ForeshadowLedger(state_dir)

        sm = StateManager(state_dir)
        empty = sm.create_empty_state()
        empty["大纲"] = outline
        sm.save_world_state(empty)

        for fn, data in keep_files.items():
            try:
                payload = _sanitize_novel_config_for_persist(data) if fn == "novel_config.json" else data
                atomic_write_json(os.path.join(state_dir, fn), payload)
            except Exception:
                pass

    def _load_block_outlines_dict(self, name: str) -> Dict[str, Any]:
        path = os.path.join(_state_path(name), "block_outlines.json")
        if os.path.isfile(path) and os.path.getsize(path) == 0:
            return {}
        return read_json_with_recovery(path, {}, expected_type=dict)

    def _restore_preserved_chapter_plans(
        self,
        name: str,
        preserved_cards: Dict[int, Dict[str, Any]],
        fallback_block_outlines: Dict[str, Any],
    ) -> None:
        """回退恢复状态后，把回退前快照的章节剧情规划写回 block_outlines / chapter_outlines。"""
        if not preserved_cards:
            return
        from utils.chapter_plan_helpers import merge_preserved_planned_chapters_into_block_outlines

        state_dir = _state_path(name)
        path = os.path.join(state_dir, "block_outlines.json")
        restored = self._load_block_outlines_dict(name)
        merged = merge_preserved_planned_chapters_into_block_outlines(
            restored,
            preserved_cards,
            fallback_block_outlines,
        )
        try:
            atomic_write_json(path, merged)
        except Exception:
            return
        sm = StateManager(state_dir)
        for n, card in preserved_cards.items():
            sm.add_chapter_outline(n, dict(card))

    def rollback_before_chapter(self, name: str, chapter_number: int, window: int = 5) -> Dict[str, Any]:
        """
        删除指定章节及其后续章节，并将状态回退到“上一章结束时”。

        - chapter_number=N：删除 N..latest，并回退到 N-1 章结束时
        - N=1：删除 1..latest，并回到“只有大纲”的初始状态

        仅允许在最近 window 章范围内操作（例如当前16章，window=5，则允许删除12~16章）。
        """
        if not os.path.exists(_novel_dir(name)):
            raise ValueError(f"小说 '{name}' 不存在")

        chapters = self.list_chapters(name) or []
        if not chapters:
            raise ValueError("当前没有可删除的章节")

        existing = sorted([c["chapter_number"] for c in chapters])
        latest = existing[-1]
        min_allowed = max(1, latest - window + 1)
        if chapter_number < min_allowed or chapter_number > latest:
            raise ValueError(f"仅支持删除最近{window}章（第{min_allowed}章至第{latest}章）")

        rollback_to = chapter_number - 1
        if rollback_to > 0 and not self._state_backup_is_usable(name, rollback_to):
            raise ValueError(
                f"缺少或无法读取第{rollback_to}章状态备份，未删除任何章节。"
            )
        min_preserve = max(1, rollback_to) if rollback_to > 0 else 1
        pre_block_outlines = self._load_block_outlines_dict(name)
        from utils.chapter_plan_helpers import extract_planned_chapter_cards

        preserved_plans = extract_planned_chapter_cards(pre_block_outlines, min_preserve)

        # 删除第N章 => 删除 N..latest
        remove_from = chapter_number
        remove_to = latest
        removed = [number for number in existing if remove_from <= number <= remove_to]

        data_dir = _data_dir(name)
        finals_dir = os.path.join(data_dir, "chapters", "finals")
        drafts_dir = os.path.join(data_dir, "chapters", "drafts")
        logs_dir = os.path.join(data_dir, "logs")

        # 0) 回滚前备份关键状态
        self._create_rollback_backup(name, max(0, rollback_to))

        # 1) 删除章节正文/草稿/元数据/状态日志（从删除章到最新章）
        for n in removed:
            for p in [
                os.path.join(finals_dir, f"第{n}章.txt"),
                os.path.join(finals_dir, f"第{n}章_metadata.json"),
                os.path.join(drafts_dir, f"chapter_{n:03d}.txt"),
                os.path.join(logs_dir, f"state_changes_{n}.json"),
            ]:
                for target in (p, f"{p}.lastgood"):
                    if os.path.exists(target):
                        os.remove(target)

        # 2) 恢复状态
        if rollback_to <= 0:
            self._reset_state_to_outline(name)
        else:
            restored = self.restore_state_backup_for_chapter(name, rollback_to)
            if not restored:
                raise ValueError(
                    f"缺少第{rollback_to}章状态备份，无法执行回退到第{rollback_to}章之前。"
                    f"请确保第{rollback_to}章曾成功生成并创建过备份。"
                )

        self._restore_preserved_chapter_plans(name, preserved_plans, pre_block_outlines)

        titles = self.load_chapter_titles(name)
        if any(str(number) in titles for number in removed):
            for number in removed:
                titles.pop(str(number), None)
            self.save_chapter_titles(name, titles)

        left = self.list_chapters(name) or []
        meta_updates: Dict[str, Any] = {
            "status": "in_progress" if left else "outline_done",
            "completed_chapters": sum(
                1 for row in left if row.get("state_updated")
            ),
        }
        project_meta = self.get_novel_info(name) or {}
        if _is_deconstruct_continue_meta(project_meta):
            continue_meta = dict(project_meta.get("continue_meta") or {})
            if "source_chapter_numbers" in continue_meta:
                removed_set = set(removed)
                source_numbers = {
                    int(number)
                    for number in (continue_meta.get("source_chapter_numbers") or [])
                    if str(number).strip().isdigit()
                }
                continue_meta["source_chapter_numbers"] = sorted(
                    source_numbers - removed_set
                )
                continue_meta["imported_chapters"] = sum(
                    1 for row in left
                    if row.get("continue_source") and row.get("has_content")
                )
                meta_updates["continue_meta"] = continue_meta
        self.update_meta(name, meta_updates)
        return {
            "removed": removed,
            "remaining_count": len(left),
            "rolled_back_to": max(0, rollback_to),
        }

    def rollback_inprogress_chapter(self, name: str, chapter_number: int, window: int = 5) -> Dict[str, Any]:
        """
        取消生成时回退：删除当前章草稿/终稿，并恢复至上一章结束时的状态。
        适用于写作中途取消（草稿可能刚落盘或尚未落盘）。
        """
        chapters = self.list_chapters(name) or []
        existing = sorted([c["chapter_number"] for c in chapters])
        latest = existing[-1] if existing else 0

        if chapter_number in existing:
            return self.rollback_before_chapter(name, chapter_number, window=window)

        data_dir = _data_dir(name)
        drafts_dir = os.path.join(data_dir, "chapters", "drafts")
        finals_dir = os.path.join(data_dir, "chapters", "finals")
        logs_dir = os.path.join(data_dir, "logs")
        draft_path = os.path.join(drafts_dir, f"chapter_{chapter_number:03d}.txt")
        removed: List[int] = []
        artifact_paths = [
            draft_path,
            os.path.join(finals_dir, f"第{chapter_number}章.txt"),
            os.path.join(finals_dir, f"第{chapter_number}章_metadata.json"),
            os.path.join(logs_dir, f"state_changes_{chapter_number}.json"),
        ]
        has_artifact = any(os.path.isfile(path) for path in artifact_paths)
        rollback_to = chapter_number - 1
        if (
            rollback_to > 0
            and (chapter_number > latest or has_artifact)
            and not self._state_backup_is_usable(name, rollback_to)
        ):
            raise ValueError(
                f"缺少或无法读取第{rollback_to}章状态备份，未删除本章数据。"
            )

        for p in artifact_paths:
            existed = os.path.isfile(p)
            for target in (p, f"{p}.lastgood"):
                if os.path.isfile(target):
                    os.remove(target)
            if existed:
                if chapter_number not in removed:
                    removed.append(chapter_number)

        if chapter_number > latest or removed:
            min_preserve = max(1, rollback_to) if rollback_to > 0 else 1
            pre_block_outlines = self._load_block_outlines_dict(name)
            from utils.chapter_plan_helpers import extract_planned_chapter_cards

            preserved_plans = extract_planned_chapter_cards(pre_block_outlines, min_preserve)
            if rollback_to <= 0:
                self._reset_state_to_outline(name)
            else:
                if not self.restore_state_backup_for_chapter(name, rollback_to):
                    raise ValueError(
                        f"缺少第{rollback_to}章状态备份，无法回退。"
                        f"请确保第{rollback_to}章曾成功生成并创建过备份。"
                    )
            self._restore_preserved_chapter_plans(name, preserved_plans, pre_block_outlines)
            left = self.list_chapters(name) or []
            self.update_meta(
                name,
                {
                    "status": "in_progress" if left else "outline_done",
                    "completed_chapters": sum(
                        1 for row in left if row.get("state_updated")
                    ),
                },
            )
            return {
                "removed": removed,
                "remaining_count": len(left),
                "rolled_back_to": max(0, rollback_to),
                "in_progress": True,
            }

        raise ValueError(f"第{chapter_number}章没有可回退的正文或草稿")

    def create_state_backup_for_chapter(self, name: str, chapter_number: int) -> str:
        """为指定章节创建压缩状态快照，供删除章节/清空协作状态时恢复。"""
        src = _state_path(name)
        if not os.path.exists(src):
            raise FileNotFoundError("小说状态目录不存在，无法创建章节状态备份")
        backup_root = os.path.join(_data_dir(name), "backups", "state_by_chapter")
        os.makedirs(backup_root, exist_ok=True)
        dst = os.path.join(backup_root, f"chapter_{chapter_number:03d}.zip")
        fd, temp_path = tempfile.mkstemp(
            dir=backup_root,
            prefix=f".chapter_{chapter_number:03d}_",
            suffix=".zip.tmp",
        )
        os.close(fd)
        try:
            with zipfile.ZipFile(
                temp_path,
                "w",
                compression=zipfile.ZIP_DEFLATED,
                compresslevel=6,
            ) as archive:
                for root, dirs, files in os.walk(src):
                    dirs[:] = [
                        item for item in dirs
                        if not item.startswith(".restore_")
                    ]
                    for filename in files:
                        if ".corrupt_" in filename or filename.endswith(".lastgood"):
                            continue
                        full = os.path.join(root, filename)
                        relative = os.path.relpath(full, src).replace("\\", "/")
                        archive.write(full, relative)
            # 先校验临时归档，再替换上一份可用备份；损坏的新归档不能覆盖
            # 用户唯一可回退的状态快照。
            self._validate_state_archive(temp_path)
            os.replace(temp_path, dst)
        except Exception:
            try:
                os.remove(temp_path)
            except OSError:
                pass
            raise

        legacy = os.path.join(backup_root, f"chapter_{chapter_number:03d}")
        if os.path.isdir(legacy):
            shutil.rmtree(legacy, ignore_errors=True)
        self._prune_state_backups(name, keep=20)
        return dst

    def finalize_chapter_state(self, name: str, chapter_number: int) -> str:
        """先创建并校验可回退备份，再将章节标记为已完成状态更新。"""
        backup_path = self.create_state_backup_for_chapter(name, chapter_number)
        if not self._state_backup_is_usable(name, chapter_number):
            raise RuntimeError(f"第{chapter_number}章状态备份不可用，未标记章节完成")
        self.mark_chapter_state_updated(name, chapter_number)
        return backup_path

    def _prune_state_backups(self, name: str, *, keep: int = 20) -> None:
        backup_root = os.path.join(_data_dir(name), "backups", "state_by_chapter")
        if not os.path.isdir(backup_root):
            return
        entries: List[tuple[int, str]] = []
        for filename in os.listdir(backup_root):
            match = re.fullmatch(r"chapter_(\d+)(?:\.zip)?", filename)
            if not match:
                continue
            entries.append((int(match.group(1)), os.path.join(backup_root, filename)))
        entries.sort(key=lambda item: (item[0], item[1]))
        for _chapter, path in entries[:-max(1, int(keep))]:
            try:
                if os.path.isdir(path):
                    shutil.rmtree(path)
                else:
                    os.remove(path)
            except OSError:
                pass

    @staticmethod
    def _validate_state_archive(archive_path: str) -> None:
        with zipfile.ZipFile(archive_path, "r") as archive:
            members = archive.infolist()
            if not any(not info.is_dir() for info in members):
                raise ValueError("状态快照为空")
            for info in members:
                member = str(info.filename or "").replace("\\", "/")
                normalized = os.path.normpath(member)
                if (
                    not member
                    or os.path.isabs(member)
                    or normalized == ".."
                    or normalized.startswith(f"..{os.sep}")
                ):
                    raise ValueError("状态快照包含非法路径")
            if archive.testzip() is not None:
                raise ValueError("状态快照校验失败")

    @classmethod
    def _extract_state_snapshot(cls, archive_path: str, destination: str) -> None:
        cls._validate_state_archive(archive_path)
        with zipfile.ZipFile(archive_path, "r") as archive:
            archive.extractall(destination)

    def _state_backup_is_usable(self, name: str, chapter_number: int) -> bool:
        backup_dir = os.path.join(
            _data_dir(name),
            "backups",
            "state_by_chapter",
            f"chapter_{chapter_number:03d}",
        )
        backup_zip = f"{backup_dir}.zip"
        if os.path.isfile(backup_zip):
            try:
                self._validate_state_archive(backup_zip)
                return True
            except (OSError, ValueError, zipfile.BadZipFile):
                return False
        return os.path.isdir(backup_dir)

    def _chapter_has_applied_state(self, name: str, chapter_number: int) -> bool:
        """判断本章状态是否曾落地；正文重新处理前据此决定是否需要恢复基线。"""
        num = int(chapter_number)
        if self.is_chapter_state_updated(name, num):
            return True
        if self._state_backup_is_usable(name, num):
            return True
        try:
            if StateManager(_state_path(name)).get_state_trace_by_chapter(num):
                return True
        except Exception:
            pass
        return os.path.isfile(os.path.join(_data_dir(name), "logs", f"state_changes_{num}.json"))

    def prepare_chapter_state_reprocessing(
        self,
        name: str,
        chapter_number: int,
        *,
        force: bool = False,
    ) -> bool:
        """
        正文重新执行状态更新前恢复到上一章结束时。

        仅当检测到本章状态曾落地时执行恢复；剧情规划、模型配置、工作流绑定和
        逻辑评审属于用户配置/编辑结果，会覆盖回恢复后的旧版本。
        """
        num = int(chapter_number)
        if num < 1:
            raise ValueError("章节号须为正整数")
        if not os.path.isdir(_novel_dir(name)):
            raise ValueError(f"小说 '{name}' 不存在")
        if not force and not self._chapter_has_applied_state(name, num):
            return False

        state_dir = _state_path(name)
        preserve_names = (
            "outline.json",
            "chapter_outlines.json",
            "block_outlines.json",
            "volume_outlines.json",
            "novel_config.json",
            "logic_reviews.json",
            "chapter_workflow.json",
            "chapter_workflow_binding.json",
            "chapter_workflow_settings.json",
        )
        preserved: Dict[str, Any] = {}
        for filename in preserve_names:
            path = os.path.join(state_dir, filename)
            if not os.path.isfile(path):
                continue
            try:
                with open(path, "r", encoding="utf-8") as stream:
                    value = json.load(stream)
                preserved[filename] = value
            except (OSError, json.JSONDecodeError, ValueError):
                continue

        if num == 1:
            self._reset_state_to_outline(name)
        else:
            previous = num - 1
            if not self._state_backup_is_usable(name, previous):
                raise ValueError(
                    f"缺少第{previous}章状态备份，无法安全重建第{num}章状态；"
                    "正文已保留，请先创建或恢复上一章备份"
                )
            if not self.restore_state_backup_for_chapter(name, previous):
                raise ValueError(f"无法恢复第{previous}章状态备份")

        for filename, value in preserved.items():
            payload = (
                _sanitize_novel_config_for_persist(value)
                if filename == "novel_config.json"
                else value
            )
            atomic_write_json(os.path.join(_state_path(name), filename), payload)
        return True

    def restore_state_backup_for_chapter(self, name: str, chapter_number: int) -> bool:
        """从指定章节状态快照恢复；兼容旧目录快照。"""
        backup_dir = os.path.join(_data_dir(name), "backups", "state_by_chapter", f"chapter_{chapter_number:03d}")
        backup_zip = f"{backup_dir}.zip"
        target = _state_path(name)
        if not os.path.isfile(backup_zip) and not os.path.isdir(backup_dir):
            return False

        # 章节回退只恢复剧情/实体等状态；用户侧配置（AI 模型、记忆、注入等）保持当前值
        preserved_config = None
        config_path = _novel_config_path(name)
        if os.path.exists(config_path) and os.path.isfile(config_path):
            try:
                with open(config_path, "r", encoding="utf-8") as f:
                    preserved_config = json.load(f)
            except Exception:
                preserved_config = None

        parent = os.path.dirname(target)
        staging = tempfile.mkdtemp(dir=parent, prefix=".restore_state_")
        previous = f"{target}.restore_previous_{os.getpid()}"
        try:
            if os.path.isfile(backup_zip):
                self._extract_state_snapshot(backup_zip, staging)
            else:
                shutil.copytree(backup_dir, staging, dirs_exist_ok=True)

            if os.path.exists(previous):
                shutil.rmtree(previous, ignore_errors=True)
            if os.path.exists(target):
                os.replace(target, previous)
            os.replace(staging, target)
        except Exception:
            shutil.rmtree(staging, ignore_errors=True)
            if not os.path.exists(target) and os.path.exists(previous):
                os.replace(previous, target)
            raise
        else:
            shutil.rmtree(previous, ignore_errors=True)

        if preserved_config is not None:
            try:
                preserved_clean = _sanitize_novel_config_for_persist(preserved_config)
                atomic_write_json(os.path.join(target, "novel_config.json"), preserved_clean)
            except Exception:
                pass
        return True

    def _create_rollback_backup(self, name: str, rollback_to: int):
        """回滚前保存可恢复快照；日志不参与小说内容回滚。"""
        backup_root = os.path.join(_data_dir(name), "backups", "rollback_snapshots")
        os.makedirs(backup_root, exist_ok=True)
        ts = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
        backup_path = os.path.join(backup_root, f"rollback_to_{rollback_to}_at_{ts}.zip")

        targets = [
            ("_novelState", _state_path(name)),
            ("chapters_finals", os.path.join(_data_dir(name), "chapters", "finals")),
            ("chapters_drafts", os.path.join(_data_dir(name), "chapters", "drafts")),
        ]
        meta = {
            "novel": name,
            "rollback_to": rollback_to,
            "created_at": datetime.now().isoformat(),
            "format": "winknovel_rollback_v2",
            "contains": [label for label, src in targets if os.path.exists(src)],
            "logs_included": False,
        }
        fd, temp_path = tempfile.mkstemp(
            dir=backup_root,
            prefix=".rollback_",
            suffix=".zip.tmp",
        )
        os.close(fd)
        try:
            with zipfile.ZipFile(
                temp_path,
                "w",
                compression=zipfile.ZIP_DEFLATED,
                compresslevel=6,
            ) as archive:
                archive.writestr("meta.json", json.dumps(meta, ensure_ascii=False, indent=2))
                for label, src in targets:
                    if not os.path.exists(src):
                        continue
                    if os.path.isfile(src):
                        archive.write(src, f"{label}/{os.path.basename(src)}")
                        continue
                    for root, _dirs, files in os.walk(src):
                        for filename in files:
                            if ".corrupt_" in filename or filename.endswith(".lastgood"):
                                continue
                            full = os.path.join(root, filename)
                            relative = os.path.relpath(full, src).replace("\\", "/")
                            archive.write(full, f"{label}/{relative}")
            os.replace(temp_path, backup_path)
        except Exception:
            try:
                os.remove(temp_path)
            except OSError:
                pass
            raise
        self._prune_new_rollback_archives(backup_root, keep=10)

    @staticmethod
    def _prune_new_rollback_archives(backup_root: str, *, keep: int = 10) -> None:
        """仅裁剪新版压缩归档；旧目录快照保留给用户手动迁移/清理。"""
        if not os.path.isdir(backup_root):
            return
        archives = [
            os.path.join(backup_root, filename)
            for filename in os.listdir(backup_root)
            if re.fullmatch(r"rollback_to_\d+_at_\d{8}_\d{6}_\d{6}\.zip", filename)
        ]
        archives.sort(key=lambda path: (os.path.getmtime(path), path), reverse=True)
        for path in archives[max(1, int(keep)):]:
            try:
                os.remove(path)
            except OSError:
                pass

    def get_status(self, name):
        meta = self.get_novel_info(name)
        if meta is None:
            return None
        state = self.get_world_state(name)
        chapters = self.list_chapters(name) or []
        book_title = state.get("大纲", {}).get("小说信息", {}).get("书名", name) if state else name
        return {
            "name": name,
            "status": meta.get("status", "created"),
            "completed_chapters": len(chapters),
            "target_chapters": meta["config"].get("chapters", 0),
            "book_title": book_title,
        }

    def get_state_path(self, name):
        return _state_path(name)

    def get_data_dir(self, name):
        return _data_dir(name)

    def get_novel_dir(self, name):
        return _novel_dir(name)

    def get_novel_config(self, name) -> dict:
        """获取小说专属配置，不存在时回退到全局配置；自动补全缺失字段"""
        global_cfg = load_config()
        defaults = {
            "memory_system": dict(global_cfg.get("memory_system", {})),
            "generation": dict(global_cfg.get("generation", {})),
            "agent_injection": global_cfg.get("agent_injection", {}),
            "llm": dict(global_cfg.get("llm", {})),
        }
        path = _novel_config_path(name)
        if os.path.exists(path):
            saved = read_json_with_recovery(path, {}, expected_type=dict)
            raw_gen = saved.get("generation")
            if isinstance(raw_gen, dict) and "enable_logic_check" not in raw_gen and "logic_check_strict" in raw_gen:
                raw_gen["enable_logic_check"] = bool(raw_gen["logic_check_strict"])
            for section in ("memory_system", "generation"):
                merged = dict(defaults.get(section, {}))
                merged.update(saved.get(section, {}))
                saved[section] = merged
            # llm shallow merge（gateway_api_key 仅存全局配置，不进入小说工作区）
            merged_llm = dict(defaults.get("llm", {}))
            if isinstance(saved.get("llm", {}), dict):
                merged_llm.update(saved.get("llm", {}))
            saved["llm"] = novel_llm_for_response(merged_llm)
            # agent_injection 三层深度合并：agent -> field -> {enabled, count}
            default_inj = defaults.get("agent_injection", {})
            saved_inj = saved.get("agent_injection", {})
            for agent_key, agent_defaults in default_inj.items():
                if agent_key not in saved_inj:
                    saved_inj[agent_key] = dict(agent_defaults)
                else:
                    for field_key, field_defaults in agent_defaults.items():
                        if field_key not in saved_inj[agent_key]:
                            saved_inj[agent_key][field_key] = dict(field_defaults)
                        else:
                            merged_field = dict(field_defaults)
                            merged_field.update(saved_inj[agent_key][field_key])
                            saved_inj[agent_key][field_key] = merged_field
            # block_outline：旧键 建议块跨越章数 并入 最大跨越章节数，避免与默认合并后出现双键
            _bo = saved_inj.get("block_outline")
            if isinstance(_bo, dict):
                _legacy_ch = "建议块跨越章数"
                _max_ch = "最大跨越章节数"
                if _legacy_ch in _bo:
                    _leg = _bo.pop(_legacy_ch)
                    if not isinstance(_leg, dict):
                        _leg = {"enabled": True, "count": 10}
                    _cur = _bo.get(_max_ch)
                    if isinstance(_cur, dict):
                        _bo[_max_ch] = {**_cur, **_leg}
                    else:
                        _bo[_max_ch] = dict(_leg)
                # 旧键「本块对应剧情节拍」等 → 新键「本块对应剧情块」等，合并 enabled/count
                _rename = {
                    "本块对应剧情节拍": "本块对应剧情块",
                    "剧情节拍序号": "剧情块序号",
                    "前序剧情节拍提要": "前序剧情块提要",
                    "后续剧情节拍提要": "后续剧情块提要",
                }
                for old_k, new_k in _rename.items():
                    if old_k in _bo:
                        _old = _bo.pop(old_k)
                        if not isinstance(_old, dict):
                            _old = {"enabled": True}
                        _cur = _bo.get(new_k)
                        if isinstance(_cur, dict):
                            _bo[new_k] = {**_cur, **_old}
                        else:
                            _bo[new_k] = dict(_old)
            saved["agent_injection"] = _enforce_locked_agent_injection(saved_inj)
            return saved
        fallback = dict(defaults)
        if isinstance(fallback.get("llm"), dict):
            fallback["llm"] = novel_llm_for_response(fallback["llm"])
        return _enforce_locked_agent_injection(fallback)

    def update_novel_config(self, name, updates: dict) -> dict:
        """更新小说专属配置（深度合并 memory_system / generation / agent_injection 节）"""
        cfg = self.get_novel_config(name)
        allowed = {"memory_system", "generation"}
        for key, val in updates.items():
            if key in allowed and isinstance(val, dict):
                cfg.setdefault(key, {}).update(val)
        # llm：整体替换（避免 dict.update 无法删除键；也避免嵌套字段合并语义不清）
        if "llm" in updates and isinstance(updates["llm"], dict):
            cfg["llm"] = sanitize_novel_llm_section(updates["llm"])
        # agent_injection 整体替换（前端发来的是完整对象）
        if "agent_injection" in updates and isinstance(updates["agent_injection"], dict):
            cfg["agent_injection"] = updates["agent_injection"]
        cfg["agent_injection"] = _enforce_locked_agent_injection(cfg.get("agent_injection"))
        return _write_novel_config(name, cfg)

    def get_memory_instances(self, name):
        """返回绑定到指定小说工作空间的记忆系统五元组"""
        state_dir = _state_path(name)
        novel_cfg = self.get_novel_config(name)
        mem_cfg = novel_cfg.get("memory_system", {})
        inj_cfg = novel_cfg.get("agent_injection", {})
        em = EntityManager(state_dir)
        sm = SnapshotManager(state_dir)
        fl = ForeshadowLedger(state_dir)
        mr = MemoryRetriever(em, sm, mem_cfg, foreshadow_ledger=fl, injection_config=inj_cfg)
        etp = EntityTimelineProcessor(
            em, foreshadow_ledger=fl,
            max_timeline=mem_cfg.get("max_timeline_entries", 50),
            compress_keep=mem_cfg.get("timeline_compress_keep", 10)
        )
        return em, sm, mr, etp, fl

    # ── 卷纲管理 ──────────────────────────────────────────────────────────────

    def get_volume_outlines(self, name) -> dict:
        """获取所有卷纲，key 为卷名"""
        path = _volume_outlines_path(name)
        if os.path.isfile(path) and os.path.getsize(path) == 0:
            return {}
        return read_json_with_recovery(path, {}, expected_type=dict)

    def get_volume_outlines_resolved(self, name, *, bootstrap: bool = True) -> dict:
        """只读解析卷纲，并用大纲补齐缺失卷/空剧情块。

        读取接口不落盘，避免多个浏览器请求在用户保存期间反向覆盖文件。
        后续真实编辑仍会通过 ``save_volume_outline`` 持久化解析后的数据。
        """
        from utils.chapter_plan_helpers import (
            bootstrap_volume_outlines_from_outline,
            normalize_volume_outlines,
            sync_block_power_anchors_from_outline_level_change,
            sync_volume_outline_from_outline_entry,
        )
        from utils.state_manager import StateManager

        stored = self.get_volume_outlines(name)
        if stored:
            stored, _ = normalize_volume_outlines(stored)

        state_dir = self.get_state_path(name)
        outline = (StateManager(state_dir).load_world_state() or {}).get("大纲") or {}
        vol_structure = outline.get("卷结构") if isinstance(outline, dict) else {}

        boot = bootstrap_volume_outlines_from_outline(outline) if bootstrap else {}
        if not stored and not boot:
            return {}
        if not isinstance(vol_structure, dict) or not vol_structure:
            return stored

        # 大纲卷结构是卷集合的权威来源；过滤历史删除后遗留的孤儿卷纲，
        # 否则前端按两份 key 的并集会重新显示“幽灵卷”。
        updated = {
            key: value
            for key, value in stored.items()
            if key in vol_structure
        }
        candidate_keys = list(vol_structure) if bootstrap else list(stored)
        for vol_key in candidate_keys:
            stored_entry = stored.get(vol_key)
            boot_entry = boot.get(vol_key)
            vol_data = dict(stored_entry) if isinstance(stored_entry, dict) else {}
            if not vol_data and isinstance(boot_entry, dict):
                vol_data = dict(boot_entry)
            elif (
                bootstrap
                and isinstance(boot_entry, dict)
                and not vol_data.get("卷剧情块")
                and boot_entry.get("卷剧情块")
            ):
                vol_data["卷剧情块"] = [
                    dict(block)
                    for block in boot_entry.get("卷剧情块") or []
                    if isinstance(block, dict)
                ]
            if not vol_data:
                continue
            vol_basic = vol_structure.get(vol_key) if isinstance(vol_structure.get(vol_key), dict) else {}
            synced, _ = sync_volume_outline_from_outline_entry(vol_data, vol_key, vol_basic)
            synced, _ = sync_block_power_anchors_from_outline_level_change(
                synced,
                vol_basic,
                overwrite=False,
            )
            updated[vol_key] = synced
        return updated

    def save_volume_outline(self, name, volume_key: str, outline: dict):
        """保存单卷卷纲"""
        path = _volume_outlines_path(name)
        data = self.get_volume_outlines(name)
        data[volume_key] = outline
        os.makedirs(_state_path(name), exist_ok=True)
        atomic_write_json(path, data)

    def remove_volume_outlines(self, name, volume_keys: list) -> list:
        """从卷纲文件中删除指定卷键，返回实际删除的键列表。"""
        keys = [str(k or "").strip() for k in (volume_keys or []) if str(k or "").strip()]
        if not keys:
            return []
        path = _volume_outlines_path(name)
        data = self.get_volume_outlines(name)
        removed = []
        for key in keys:
            if key in data:
                data.pop(key, None)
                removed.append(key)
        if removed:
            os.makedirs(_state_path(name), exist_ok=True)
            atomic_write_json(path, data)
        return removed

    # ── 块纲 / 章节规划 ───────────────────────────────────────────────────────

    def get_block_outlines(self, name: str) -> Dict[str, Any]:
        path = os.path.join(_state_path(name), "block_outlines.json")
        if os.path.isfile(path) and os.path.getsize(path) == 0:
            return {}
        return read_json_with_recovery(path, {}, expected_type=dict)

    def save_block_outline_entry(
        self,
        name: str,
        block_outline: Dict[str, Any],
        *,
        vol_key: str = "",
        legacy_hint_key: str = "",
        anchor_chapter: int = 0,
        storage_key_override: str = "",
        prune_subset_keys: bool = True,
    ) -> str:
        from utils.chapter_plan_helpers import (
            parse_chapter_range,
            prune_subset_block_outline_keys,
            sync_chapter_outlines_from_block,
        )
        from utils.state_manager import StateManager

        state_dir = _state_path(name)
        sm = StateManager(state_dir)
        key = sm.save_block_outline(
            block_outline,
            vol_name=vol_key,
            legacy_hint_key=legacy_hint_key,
            anchor_chapter=anchor_chapter,
            storage_key_override=storage_key_override,
        )
        if prune_subset_keys:
            para = str(block_outline.get("段落") or legacy_hint_key or "")
            br = parse_chapter_range(para)
            if br:
                data = sm._load_json(
                    os.path.join(state_dir, "block_outlines.json"), {},
                )
                removed = prune_subset_block_outline_keys(
                    data, vol_key, br[0], br[1], keep_key=key,
                )
                for rk in removed:
                    data.pop(rk, None)
                if removed:
                    sm._save_json(
                        os.path.join(state_dir, "block_outlines.json"), data,
                    )
        sync_chapter_outlines_from_block(sm, block_outline)
        return key

    def list_written_chapter_numbers(self, name: str) -> List[int]:
        nums: List[int] = []
        finals_dir = os.path.join(_data_dir(name), "chapters", "finals")
        if not os.path.isdir(finals_dir):
            return nums
        for fn in os.listdir(finals_dir):
            m = re.search(r"第(\d+)章", fn)
            if not m:
                continue
            path = os.path.join(finals_dir, fn)
            try:
                if os.path.getsize(path) > 0:
                    nums.append(int(m.group(1)))
            except OSError:
                pass
        return sorted(set(nums))

    def get_chapter_plan_chat(self, name: str, vol_key: str, block_index: int) -> List[Dict[str, str]]:
        path = _chapter_plan_chat_path(name, vol_key, block_index)
        if not os.path.isfile(path):
            legacy_path = _legacy_chapter_plan_chat_path(name, vol_key, block_index)
            if legacy_path != path and os.path.isfile(legacy_path):
                try:
                    with open(legacy_path, "r", encoding="utf-8") as legacy_file:
                        legacy_data = json.load(legacy_file)
                    stored_vol_key = str((legacy_data or {}).get("vol_key") or "").strip()
                    if isinstance(legacy_data, dict) and stored_vol_key == str(vol_key or "").strip():
                        os.makedirs(os.path.dirname(path), exist_ok=True)
                        atomic_write_json(path, legacy_data)
                except Exception:
                    pass
        if not os.path.isfile(path):
            return []
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            return []
        messages = data.get("messages") if isinstance(data, dict) else []
        if not isinstance(messages, list):
            return []
        out: List[Dict[str, str]] = []
        for m in messages:
            if not isinstance(m, dict):
                continue
            role = str(m.get("role") or "").strip()
            if role not in ("user", "assistant"):
                continue
            content = str(m.get("content") or "").strip()
            if content:
                out.append({"role": role, "content": content})
        return out

    def save_chapter_plan_chat(
        self, name: str, vol_key: str, block_index: int, messages: List[Dict[str, str]],
    ) -> List[Dict[str, str]]:
        cleaned: List[Dict[str, str]] = []
        for m in messages or []:
            if not isinstance(m, dict):
                continue
            role = str(m.get("role") or "").strip()
            if role not in ("user", "assistant"):
                continue
            content = str(m.get("content") or "").strip()
            if content:
                cleaned.append({"role": role, "content": content})
        os.makedirs(os.path.dirname(_chapter_plan_chat_path(name, vol_key, block_index)), exist_ok=True)
        atomic_write_json(_chapter_plan_chat_path(name, vol_key, block_index), {
            "messages": cleaned,
            "vol_key": vol_key,
            "block_index": int(block_index),
            "updated_at": datetime.now().isoformat(),
        })
        return cleaned

    def append_chapter_plan_chat(
        self, name: str, vol_key: str, block_index: int, entries: List[Dict[str, str]],
    ) -> List[Dict[str, str]]:
        current = self.get_chapter_plan_chat(name, vol_key, block_index)
        merged = list(current)
        for m in entries or []:
            if not isinstance(m, dict):
                continue
            role = str(m.get("role") or "").strip()
            if role not in ("user", "assistant"):
                continue
            content = str(m.get("content") or "").strip()
            if content:
                merged.append({"role": role, "content": content})
        return self.save_chapter_plan_chat(name, vol_key, block_index, merged)

    def clear_chapter_plan_chat(
        self,
        name: str,
        vol_key: str,
        block_index: int,
    ) -> bool:
        """删除指定剧情块的旧版章节规划会话。"""
        removed = False
        current_path = _chapter_plan_chat_path(name, vol_key, block_index)
        legacy_path = _legacy_chapter_plan_chat_path(name, vol_key, block_index)
        for path in {current_path, legacy_path}:
            if not os.path.isfile(path):
                continue
            try:
                if path == legacy_path and path != current_path:
                    with open(path, "r", encoding="utf-8") as legacy_file:
                        payload = json.load(legacy_file)
                    if str((payload or {}).get("vol_key") or "").strip() != str(vol_key or "").strip():
                        continue
                os.remove(path)
                removed = True
            except (OSError, ValueError, TypeError, json.JSONDecodeError):
                continue
        return removed

    def shift_block_plan_chats_after_delete(
        self,
        name: str,
        vol_key: str,
        deleted_index: int,
        original_block_count: int,
    ) -> None:
        """块删除后按新序号迁移两套章级会话，避免对话串到相邻剧情块。"""
        start = int(deleted_index)
        count = int(original_block_count)
        if start < 0 or count <= 0 or start >= count:
            return
        chapter_chats = [
            self.get_chapter_plan_chat(name, vol_key, index)
            for index in range(count)
        ]
        workbench_chats = [
            self.get_workbench_plan_chat(
                name,
                "chapters",
                vol_key,
                index,
            )
            for index in range(count)
        ]
        for index in range(start, count - 1):
            self.save_chapter_plan_chat(
                name,
                vol_key,
                index,
                chapter_chats[index + 1],
            )
            source = workbench_chats[index + 1]
            self.save_workbench_plan_chat(
                name,
                "chapters",
                vol_key,
                block_index=index,
                messages=source.get("messages") or [],
                session=source.get("session") or {},
            )
        last_index = count - 1
        self.clear_chapter_plan_chat(name, vol_key, last_index)
        self.clear_workbench_plan_chat(
            name,
            "chapters",
            vol_key,
            last_index,
        )

    def get_workbench_chapter_chat(
        self, name: str, chapter_num: int, scope: str = "chapter",
    ) -> Dict[str, Any]:
        num = int(chapter_num)
        if num < 1:
            return {"messages": [], "session": {}, "chapter_num": num, "scope": scope}
        path = _workbench_chapter_chat_path(name, num, scope)
        if not os.path.isfile(path):
            return {"messages": [], "session": {}, "chapter_num": num, "scope": scope}
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            return {"messages": [], "session": {}, "chapter_num": num, "scope": scope}
        if not isinstance(data, dict):
            return {"messages": [], "session": {}, "chapter_num": num, "scope": scope}
        messages = data.get("messages") if isinstance(data.get("messages"), list) else []
        session = data.get("session") if isinstance(data.get("session"), dict) else {}
        return {
            "version": int(data.get("version") or 1),
            "chapter_num": num,
            "scope": str(data.get("scope") or scope),
            "messages": messages,
            "session": session,
            "updated_at": str(data.get("updated_at") or ""),
        }

    def save_workbench_chapter_chat(
        self,
        name: str,
        chapter_num: int,
        *,
        scope: str = "chapter",
        messages: Optional[List[Dict[str, Any]]] = None,
        session: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        num = int(chapter_num)
        if num < 1:
            raise ValueError("chapter_num 无效")
        sc = str(scope or "chapter").strip().lower()
        if sc not in WORKBENCH_CHAT_SCOPES:
            sc = "chapter"
        cleaned_messages: List[Dict[str, Any]] = []
        for m in messages or []:
            if not isinstance(m, dict):
                continue
            row = {k: v for k, v in m.items() if k != "actions"}
            if row.get("running"):
                row["running"] = False
            if not row.get("id"):
                continue
            cleaned_messages.append(row)
        cleaned_session: Dict[str, Any] = {}
        if isinstance(session, dict):
            for key in (
                "chatInput", "pendingTaskHint", "lastRefineHint", "seq",
                "loadedPlanContext", "neighborContextConfig", "focusChapter",
            ):
                if key in session:
                    cleaned_session[key] = session[key]
        path = _workbench_chapter_chat_path(name, num, sc)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        cleaned_messages = cleaned_messages[-200:]
        payload = {
            "version": 1,
            "chapter_num": num,
            "scope": sc,
            "messages": cleaned_messages,
            "session": cleaned_session,
            "updated_at": datetime.now().isoformat(),
        }
        atomic_write_json(path, payload)
        return payload

    def _collect_legacy_volume_block_messages(self, name: str, vol_key: str) -> List[Dict[str, Any]]:
        """合并旧版按块拆分的工作台会话 + chapter_plan_chats，供卷内块级共享会话迁移。"""
        vk = str(vol_key or "").strip()
        if not vk:
            return []
        safe_vols = {
            _safe_vol_key_fragment(vk),
            _legacy_safe_vol_key_fragment(vk),
        }
        chat_dir = os.path.join(_data_dir(name), "plan_workbench_chats")
        block_indices: set = set()
        per_block_files: Dict[int, str] = {}
        if os.path.isdir(chat_dir):
            suffix = "_blocks.json"
            for fn in os.listdir(chat_dir):
                for safe_vol in safe_vols:
                    prefix = f"vol_{safe_vol}_block"
                    if not fn.startswith(prefix) or not fn.endswith(suffix):
                        continue
                    mid = fn[len(prefix):-len(suffix)]
                    if mid.isdigit():
                        bi = int(mid)
                        block_indices.add(bi)
                        per_block_files[bi] = os.path.join(chat_dir, fn)
                    break
        for bi in range(32):
            if (
                os.path.isfile(_chapter_plan_chat_path(name, vk, bi))
                or os.path.isfile(_legacy_chapter_plan_chat_path(name, vk, bi))
            ):
                block_indices.add(bi)
        merged: List[Dict[str, Any]] = []
        seen: set = set()

        def _append(role: str, content: str, msg_id: str) -> None:
            key = f"{role}:{content[:280]}"
            if not content or key in seen:
                return
            seen.add(key)
            merged.append({"id": msg_id, "role": role, "content": content})

        for bi in sorted(block_indices):
            wb_path = per_block_files.get(bi)
            if wb_path and os.path.isfile(wb_path):
                try:
                    with open(wb_path, "r", encoding="utf-8") as f:
                        wb_data = json.load(f)
                    for i, m in enumerate(wb_data.get("messages") or []):
                        if not isinstance(m, dict):
                            continue
                        role = str(m.get("role") or "").strip()
                        content = str(m.get("content") or m.get("streamText") or m.get("planSummary") or "").strip()
                        if role in ("user", "assistant", "error") and content:
                            _append(role, content, str(m.get("id") or f"legacy-wb-{bi}-{i}"))
                except Exception:
                    pass
            for i, m in enumerate(self.get_chapter_plan_chat(name, vk, bi)):
                role = str(m.get("role") or "").strip()
                content = str(m.get("content") or "").strip()
                if role in ("user", "assistant") and content:
                    _append(role, content, f"legacy-cp-{bi}-{i}")
        return merged

    def _purge_legacy_per_block_plan_chat_files(self, name: str, vol_key: str) -> None:
        """清空卷内块级共享会话时，移除旧版按块拆分的残留文件，避免再次迁移。"""
        vk = str(vol_key or "").strip()
        if not vk:
            return
        safe_vols = {
            _safe_vol_key_fragment(vk),
            _legacy_safe_vol_key_fragment(vk),
        }
        chat_dir = os.path.join(_data_dir(name), "plan_workbench_chats")
        if not os.path.isdir(chat_dir):
            return
        suffix = "_blocks.json"
        for fn in os.listdir(chat_dir):
            for safe_vol in safe_vols:
                prefix = f"vol_{safe_vol}_block"
                if fn.startswith(prefix) and fn.endswith(suffix):
                    mid = fn[len(prefix):-len(suffix)]
                    if mid.isdigit():
                        try:
                            os.remove(os.path.join(chat_dir, fn))
                        except OSError:
                            pass
                    break

    def get_workbench_plan_chat(
        self,
        name: str,
        session_level: str = "volume",
        vol_key: str = "",
        block_index: Optional[int] = None,
    ) -> Dict[str, Any]:
        level = _normalize_plan_session_level(session_level)
        vk = str(vol_key or "").strip()
        bi = int(block_index) if block_index is not None else None
        empty = {
            "messages": [],
            "session": {},
            "vol_key": vk if level != "volume" else "",
            "block_index": bi if level == "chapters" else None,
            "session_level": level,
        }
        if level in ("blocks", "chapters") and not vk:
            return empty
        if level == "chapters" and bi is None:
            return empty
        path = _workbench_plan_chat_path(name, level, vk, bi)
        if not os.path.isfile(path):
            legacy_path = _legacy_workbench_plan_chat_path(name, level, vk, bi)
            if legacy_path != path and os.path.isfile(legacy_path):
                try:
                    with open(legacy_path, "r", encoding="utf-8") as legacy_file:
                        legacy_data = json.load(legacy_file)
                    stored_vol_key = str((legacy_data or {}).get("vol_key") or "").strip()
                    if isinstance(legacy_data, dict) and stored_vol_key == vk:
                        os.makedirs(os.path.dirname(path), exist_ok=True)
                        atomic_write_json(path, legacy_data)
                except Exception:
                    pass
        result: Optional[Dict[str, Any]] = None
        messages: List[Any] = []
        session: Dict[str, Any] = {}
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
            except Exception:
                return empty
            if not isinstance(data, dict):
                return empty
            messages = data.get("messages") if isinstance(data.get("messages"), list) else []
            session = data.get("session") if isinstance(data.get("session"), dict) else {}
            result = {
                "version": int(data.get("version") or 1),
                "vol_key": str(data.get("vol_key") or vk),
                "block_index": data.get("block_index") if level == "chapters" else None,
                "session_level": str(data.get("session_level") or level),
                "messages": messages,
                "session": session,
                "updated_at": str(data.get("updated_at") or ""),
            }
            return result
        if level == "blocks" and vk:
            if (
                os.path.isfile(_blocks_plan_chat_cleared_marker(name, vk))
                or os.path.isfile(_legacy_blocks_plan_chat_cleared_marker(name, vk))
            ):
                return empty
            legacy = self._collect_legacy_volume_block_messages(name, vk)
            if legacy:
                try:
                    self.save_workbench_plan_chat(
                        name, level, vk,
                        block_index=None,
                        messages=legacy,
                        session={},
                    )
                    self._purge_legacy_per_block_plan_chat_files(name, vk)
                except Exception:
                    pass
                return {
                    "version": 1,
                    "vol_key": vk,
                    "block_index": None,
                    "session_level": level,
                    "messages": legacy,
                    "session": {},
                    "updated_at": datetime.now().isoformat(),
                }
        return empty

    def save_workbench_plan_chat(
        self,
        name: str,
        session_level: str = "volume",
        vol_key: str = "",
        *,
        block_index: Optional[int] = None,
        messages: Optional[List[Dict[str, Any]]] = None,
        session: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        level = _normalize_plan_session_level(session_level)
        vk = str(vol_key or "").strip()
        bi = int(block_index) if block_index is not None else None
        if level in ("blocks", "chapters") and not vk:
            raise ValueError("vol_key 无效")
        if level == "chapters" and bi is None:
            raise ValueError("block_index 无效")
        cleaned_messages: List[Dict[str, Any]] = []
        for m in messages or []:
            if not isinstance(m, dict):
                continue
            row = {k: v for k, v in m.items() if k != "actions"}
            if row.get("running"):
                row["running"] = False
            if not row.get("id"):
                continue
            cleaned_messages.append(row)
        cleaned_session: Dict[str, Any] = {}
        if isinstance(session, dict):
            for key in (
                "chatInput", "pendingTaskHint", "lastRefineHint", "seq",
                "loadedPlanContext", "neighborContextConfig", "focusChapter",
            ):
                if key in session:
                    cleaned_session[key] = session[key]
        path = _workbench_plan_chat_path(name, level, vk, bi)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if level == "blocks" and vk and cleaned_messages:
            for marker in (
                _blocks_plan_chat_cleared_marker(name, vk),
                _legacy_blocks_plan_chat_cleared_marker(name, vk),
            ):
                if os.path.isfile(marker):
                    try:
                        os.remove(marker)
                    except OSError:
                        pass
        cleaned_messages = cleaned_messages[-200:]
        payload = {
            "version": 1,
            "vol_key": vk if level != "volume" else "",
            "block_index": bi if level == "chapters" else None,
            "session_level": level,
            "messages": cleaned_messages,
            "session": cleaned_session,
            "updated_at": datetime.now().isoformat(),
        }
        atomic_write_json(path, payload)
        return payload

    def clear_workbench_plan_chat(
        self,
        name: str,
        session_level: str = "volume",
        vol_key: str = "",
        block_index: Optional[int] = None,
    ) -> bool:
        level = _normalize_plan_session_level(session_level)
        vk = str(vol_key or "").strip()
        bi = int(block_index) if block_index is not None else None
        if level in ("blocks", "chapters") and not vk:
            return False
        if level == "chapters" and bi is None:
            return False
        path = _workbench_plan_chat_path(name, level, vk, bi)
        legacy_path = _legacy_workbench_plan_chat_path(name, level, vk, bi)
        if level == "blocks" and vk:
            self._purge_legacy_per_block_plan_chat_files(name, vk)
            try:
                atomic_write_text(_blocks_plan_chat_cleared_marker(name, vk), "")
            except OSError:
                pass
        if os.path.isfile(path):
            try:
                os.remove(path)
            except OSError:
                return False
        if legacy_path != path and os.path.isfile(legacy_path):
            try:
                with open(legacy_path, "r", encoding="utf-8") as legacy_file:
                    legacy_data = json.load(legacy_file)
                if str((legacy_data or {}).get("vol_key") or "").strip() == vk:
                    os.remove(legacy_path)
            except (OSError, ValueError, TypeError, json.JSONDecodeError):
                pass
        return True

    def get_workbench_state_chat(self, name: str, vol_key: str = "") -> Dict[str, Any]:
        vk = str(vol_key or "").strip()
        empty = {"messages": [], "session": {}, "vol_key": vk}
        if not vk:
            return empty
        path = _workbench_state_chat_path(name, vk)
        if not os.path.isfile(path):
            legacy_path = _legacy_workbench_state_chat_path(name, vk)
            if legacy_path != path and os.path.isfile(legacy_path):
                try:
                    with open(legacy_path, "r", encoding="utf-8") as legacy_file:
                        legacy_data = json.load(legacy_file)
                    if str((legacy_data or {}).get("vol_key") or "").strip() == vk:
                        os.makedirs(os.path.dirname(path), exist_ok=True)
                        atomic_write_json(path, legacy_data)
                except Exception:
                    pass
        if not os.path.isfile(path):
            return empty
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            return empty
        if not isinstance(data, dict):
            return empty
        messages = data.get("messages") if isinstance(data.get("messages"), list) else []
        session = data.get("session") if isinstance(data.get("session"), dict) else {}
        return {
            "version": int(data.get("version") or 1),
            "vol_key": str(data.get("vol_key") or vk),
            "messages": messages,
            "session": session,
            "updated_at": str(data.get("updated_at") or ""),
        }

    def save_workbench_state_chat(
        self,
        name: str,
        vol_key: str = "",
        *,
        messages: Optional[List[Dict[str, Any]]] = None,
        session: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        vk = str(vol_key or "").strip()
        if not vk:
            raise ValueError("vol_key 无效")
        cleaned_messages: List[Dict[str, Any]] = []
        for m in messages or []:
            if not isinstance(m, dict):
                continue
            row = {k: v for k, v in m.items() if k != "actions"}
            if row.get("running"):
                row["running"] = False
            if not row.get("id"):
                continue
            cleaned_messages.append(row)
        cleaned_session: Dict[str, Any] = {}
        if isinstance(session, dict):
            for key in (
                "chatInput", "pendingTaskHint", "lastRefineHint", "seq",
                "focusChapter",
            ):
                if key in session:
                    cleaned_session[key] = session[key]
        path = _workbench_state_chat_path(name, vk)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        payload = {
            "version": 1,
            "vol_key": vk,
            "messages": cleaned_messages,
            "session": cleaned_session,
            "updated_at": datetime.now().isoformat(),
        }
        atomic_write_json(path, payload)
        return payload

    def clear_workbench_state_chat(self, name: str, vol_key: str = "") -> bool:
        vk = str(vol_key or "").strip()
        if not vk:
            return False
        path = _workbench_state_chat_path(name, vk)
        legacy_path = _legacy_workbench_state_chat_path(name, vk)
        if os.path.isfile(path):
            try:
                os.remove(path)
            except OSError:
                return False
        if legacy_path != path and os.path.isfile(legacy_path):
            try:
                with open(legacy_path, "r", encoding="utf-8") as legacy_file:
                    legacy_data = json.load(legacy_file)
                if str((legacy_data or {}).get("vol_key") or "").strip() == vk:
                    os.remove(legacy_path)
            except (OSError, ValueError, TypeError, json.JSONDecodeError):
                pass
        return True

    def apply_chapter_trace_patch(
        self,
        name: str,
        chapter_number: int,
        suggestions: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        """将 trace_suggestions 落盘到指定章状态追踪（不重跑 state_update）。"""
        num = int(chapter_number)
        if num < 1:
            raise ValueError("chapter_number 无效")
        if not isinstance(suggestions, list) or not suggestions:
            raise ValueError("trace_suggestions 不能为空")
        from utils.state_manager import StateManager

        sm = StateManager(self.get_state_path(name))
        result = sm.patch_state_trace(num, suggestions)
        trace = result.get("trace") if isinstance(result, dict) else None
        errors = result.get("errors") if isinstance(result, dict) else []
        if errors and not trace:
            raise ValueError("；".join(str(e) for e in errors[:5]))
        return {
            "chapter": num,
            "trace": trace,
            "errors": errors or [],
            "applied_count": int(result.get("applied_count") or 0) if isinstance(result, dict) else 0,
        }

    def get_workbench_memory_chat(self, name: str) -> Dict[str, Any]:
        empty = {"messages": [], "session": {}}
        path = _workbench_memory_chat_path(name)
        if not os.path.isfile(path):
            return empty
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            return empty
        if not isinstance(data, dict):
            return empty
        messages = data.get("messages") if isinstance(data.get("messages"), list) else []
        session = data.get("session") if isinstance(data.get("session"), dict) else {}
        return {
            "version": int(data.get("version") or 1),
            "messages": messages,
            "session": session,
            "updated_at": str(data.get("updated_at") or ""),
        }

    def save_workbench_memory_chat(
        self,
        name: str,
        *,
        messages: Optional[List[Dict[str, Any]]] = None,
        session: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        cleaned_messages: List[Dict[str, Any]] = []
        for m in messages or []:
            if not isinstance(m, dict):
                continue
            row = {k: v for k, v in m.items() if k != "actions"}
            if row.get("running"):
                row["running"] = False
            if not row.get("id"):
                continue
            cleaned_messages.append(row)
        cleaned_session: Dict[str, Any] = {}
        if isinstance(session, dict):
            for key in ("chatInput", "pendingTaskHint", "seq"):
                if key in session:
                    cleaned_session[key] = session[key]
        path = _workbench_memory_chat_path(name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        payload = {
            "version": 1,
            "messages": cleaned_messages,
            "session": cleaned_session,
            "updated_at": datetime.now().isoformat(),
        }
        atomic_write_json(path, payload)
        return payload

    def clear_workbench_memory_chat(self, name: str) -> bool:
        path = _workbench_memory_chat_path(name)
        if os.path.isfile(path):
            try:
                os.remove(path)
                return True
            except OSError:
                return False
        return True

    def apply_entity_patch(
        self,
        name: str,
        entity_id: str,
        entity_type: str,
        entity_fields: Dict[str, Any],
    ) -> Dict[str, Any]:
        """将 entity_fields 落盘到指定实体卡片。"""
        from utils.entity_patch_helpers import apply_entity_patch as _apply

        eid = str(entity_id or "").strip()
        etype = str(entity_type or "characters").strip() or "characters"
        if not eid:
            raise ValueError("entity_id 无效")
        em, _, _, _, _ = self.get_memory_instances(name)
        return _apply(em, eid, etype, entity_fields or {})

    def clear_workbench_chapter_chat(
        self, name: str, chapter_num: int, scope: str = "chapter",
    ) -> bool:
        num = int(chapter_num)
        if num < 1:
            return False
        path = _workbench_chapter_chat_path(name, num, scope)
        if os.path.isfile(path):
            try:
                os.remove(path)
                return True
            except OSError:
                return False
        return True

    def list_workbench_chapter_chats(
        self,
        name: str,
        *,
        scope: Optional[str] = None,
        query: str = "",
    ) -> List[Dict[str, Any]]:
        chat_dir = os.path.join(_data_dir(name), "chapters", "workbench_chats")
        if not os.path.isdir(chat_dir):
            return []
        q = str(query or "").strip().lower()
        scope_filter = str(scope or "").strip().lower() if scope else ""
        out: List[Dict[str, Any]] = []
        for fn in sorted(os.listdir(chat_dir)):
            if not fn.endswith(".json"):
                continue
            m = re.match(r"^chapter_(\d+)_([a-z]+)\.json$", fn)
            if not m:
                continue
            ch_num = int(m.group(1))
            sc = m.group(2)
            if scope_filter and sc != scope_filter:
                continue
            path = os.path.join(chat_dir, fn)
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
            except Exception:
                continue
            if not isinstance(data, dict):
                continue
            messages = data.get("messages") if isinstance(data.get("messages"), list) else []
            preview = ""
            for msg in reversed(messages):
                if not isinstance(msg, dict):
                    continue
                text = str(
                    msg.get("content")
                    or msg.get("streamText")
                    or msg.get("planSummary")
                    or ""
                ).strip()
                if text:
                    preview = text[:120]
                    break
            if q and q not in preview.lower():
                hit = False
                for msg in messages:
                    if not isinstance(msg, dict):
                        continue
                    blob = json.dumps(msg, ensure_ascii=False).lower()
                    if q in blob:
                        hit = True
                        break
                if not hit:
                    continue
            out.append({
                "chapter_num": ch_num,
                "scope": sc,
                "message_count": len(messages),
                "preview": preview,
                "updated_at": str(data.get("updated_at") or ""),
            })
        out.sort(key=lambda x: (x.get("chapter_num") or 0, x.get("scope") or ""))
        return out

    @staticmethod
    def parse_volume_chapter_range(chap_range: str) -> tuple:
        s = str(chap_range or "")
        m = re.search(r"(\d+)\s*[^\d]+\s*(\d+)", s)
        if m:
            lo, hi = int(m.group(1)), int(m.group(2))
            return min(lo, hi), max(lo, hi)
        m = re.search(r"第?\s*(\d+)", s)
        if m:
            n = int(m.group(1))
            return n, n
        return None, None

    def build_imported_chapter_digest(
        self, name: str, start_ch: int, end_ch: int, *, max_chars: int = 10000,
    ) -> str:
        parts: List[str] = []
        total = 0
        lower = int(start_ch)
        upper = int(end_ch)
        imported_numbers = [
            number for number in self.list_imported_chapter_numbers(name)
            if lower <= number <= upper
        ]
        for num in imported_numbers:
            text = self.get_chapter_content(name, num, "final") or ""
            text = str(text).strip()
            if not text:
                continue
            title = self.get_chapter_display_title(name, num) or f"第{num}章"
            chunk = text[: min(2500, max_chars - total)]
            if not chunk:
                break
            parts.append(f"【{title}】\n{chunk}")
            total += len(chunk)
            if total >= max_chars:
                break
        return "\n\n".join(parts)

    def normalize_continue_batch_size(self, value: Any) -> int:
        try:
            n = int(value)
        except (TypeError, ValueError):
            n = CONTINUE_CHAPTER_BATCH_SIZE
        return max(1, min(50, n))

    def get_continue_batch_size(self, name: str) -> int:
        meta = self.require_continue_project(name)
        cm = meta.get("continue_meta") if isinstance(meta.get("continue_meta"), dict) else {}
        return self.normalize_continue_batch_size(cm.get("batch_size"))

    def save_continue_batch_size(self, name: str, batch_size: int) -> int:
        self.require_continue_project(name)
        size = self.normalize_continue_batch_size(batch_size)
        meta = self.get_novel_info(name) or {}
        cm = dict(meta.get("continue_meta") or {})
        cm["batch_size"] = size
        self.update_meta(name, {"continue_meta": cm})
        return size

    def list_imported_chapter_numbers(self, name: str) -> List[int]:
        chapters = self.list_chapters(name) or []
        baseline = self._continue_readiness_baseline_chapters(name, chapters)
        nums: List[int] = []
        for row in baseline:
            num = int(row.get("chapter_number") or 0)
            if num < 1:
                continue
            has_content = row.get("has_content")
            if has_content is None:
                has_content = int(row.get("size") or 0) > 0
            if has_content:
                nums.append(num)
        return sorted(set(nums))

    def list_continue_chapter_batches(
        self, name: str, batch_size: int = CONTINUE_CHAPTER_BATCH_SIZE,
    ) -> List[List[int]]:
        nums = self.list_imported_chapter_numbers(name)
        if not nums:
            return []
        size = max(1, int(batch_size or CONTINUE_CHAPTER_BATCH_SIZE))
        batches: List[List[int]] = []
        for i in range(0, len(nums), size):
            batches.append(nums[i:i + size])
        return batches

    def get_chapter_refs(
        self,
        name: str,
        chapter_numbers: List[int],
        *,
        max_per_chapter: int = 12000,
    ) -> List[Dict[str, str]]:
        refs: List[Dict[str, str]] = []
        for num in chapter_numbers or []:
            n = int(num or 0)
            if n < 1:
                continue
            text = str(self.get_chapter_content(name, n, "final") or "").strip()
            if not text:
                continue
            title = self.get_chapter_display_title(name, n) or f"第{n}章"
            refs.append({
                "name": title,
                "chapter_number": n,
                "content": text[:max_per_chapter] if max_per_chapter > 0 else text,
            })
        return refs

    def _migrate_continue_process_log_if_needed(self, name: str) -> None:
        new_path = _continue_process_log_path(name)
        if os.path.isfile(new_path):
            return
        legacy = _continue_process_log_legacy_path(name)
        if not os.path.isfile(legacy):
            return
        os.makedirs(_data_dir(name), exist_ok=True)
        try:
            shutil.copy2(legacy, new_path)
        except OSError:
            pass

    def _load_continue_process_log_raw(self, name: str) -> Dict[str, Any]:
        self._migrate_continue_process_log_if_needed(name)
        path = _continue_process_log_path(name)
        if not os.path.isfile(path):
            return {}
        try:
            data = read_json_with_recovery(path, {}, expected_type=dict)
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _save_continue_process_log_raw(self, name: str, data: Dict[str, Any]) -> None:
        os.makedirs(_data_dir(name), exist_ok=True)
        atomic_write_json(_continue_process_log_path(name), data)

    def get_continue_outline_chat(self, name: str) -> List[Dict[str, str]]:
        self.require_continue_project(name)
        path = _continue_outline_chat_path(name)
        if not os.path.isfile(path):
            return []
        try:
            data = read_json_with_recovery(path, {}, expected_type=dict)
        except Exception:
            return []
        messages = data.get("messages") if isinstance(data, dict) else []
        if not isinstance(messages, list):
            return []
        out: List[Dict[str, str]] = []
        for m in messages:
            if not isinstance(m, dict):
                continue
            role = str(m.get("role") or "").strip()
            if role not in ("user", "assistant"):
                continue
            content = str(m.get("content") or "").strip()
            if content:
                out.append({"role": role, "content": content})
        return out

    def save_continue_outline_chat(self, name: str, messages: List[Dict[str, str]]) -> List[Dict[str, str]]:
        self.require_continue_project(name)
        cleaned: List[Dict[str, str]] = []
        for m in messages or []:
            if not isinstance(m, dict):
                continue
            role = str(m.get("role") or "").strip()
            if role not in ("user", "assistant"):
                continue
            content = str(m.get("content") or "").strip()
            if content:
                cleaned.append({"role": role, "content": content})
        os.makedirs(_data_dir(name), exist_ok=True)
        atomic_write_json(_continue_outline_chat_path(name), {
            "messages": cleaned,
            "updated_at": datetime.now().isoformat(),
        })
        return cleaned

    def append_continue_outline_chat(
        self, name: str, entries: List[Dict[str, str]],
    ) -> List[Dict[str, str]]:
        current = self.get_continue_outline_chat(name)
        merged = list(current)
        for m in entries or []:
            if not isinstance(m, dict):
                continue
            role = str(m.get("role") or "").strip()
            if role not in ("user", "assistant"):
                continue
            content = str(m.get("content") or "").strip()
            if content:
                merged.append({"role": role, "content": content})
        return self.save_continue_outline_chat(name, merged)

    def get_continue_process_log(self, name: str) -> Dict[str, Any]:
        self.require_continue_project(name)
        raw = self._load_continue_process_log_raw(name)
        out: Dict[str, Any] = {}
        for ch in CONTINUE_PROCESS_CHANNELS:
            block = raw.get(ch) if isinstance(raw.get(ch), dict) else {}
            items = block.get("items") if isinstance(block.get("items"), list) else []
            out[ch] = {
                "updated_at": block.get("updated_at") or "",
                "items": items,
            }
        return out

    def reset_continue_process_log(self, name: str, channel: str) -> None:
        if channel not in CONTINUE_PROCESS_CHANNELS:
            return
        raw = self._load_continue_process_log_raw(name)
        raw[channel] = {"updated_at": datetime.now().isoformat(), "items": []}
        self._save_continue_process_log_raw(name, raw)

    def append_continue_process_log(
        self, name: str, channel: str, entry: Dict[str, Any],
    ) -> Dict[str, Any]:
        if channel not in CONTINUE_PROCESS_CHANNELS:
            raise ValueError(f"未知流程 channel: {channel}")
        raw = self._load_continue_process_log_raw(name)
        block = raw.get(channel) if isinstance(raw.get(channel), dict) else {}
        items = list(block.get("items") or [])
        step_id = str(entry.get("id") or f"{int(datetime.now().timestamp() * 1000)}-{len(items) + 1}")
        step = {
            "id": step_id,
            "seq": len(items) + 1,
            "time": int(entry.get("time") or datetime.now().timestamp() * 1000),
            "status": str(entry.get("status") or "info"),
            "typeLabel": str(entry.get("typeLabel") or entry.get("type_label") or ""),
            "title": str(entry.get("title") or ""),
            "message": str(entry.get("message") or ""),
            "detail": str(entry.get("detail") or ""),
            "streaming": bool(entry.get("streaming")),
        }
        items.append(step)
        raw[channel] = {"updated_at": datetime.now().isoformat(), "items": items}
        self._save_continue_process_log_raw(name, raw)
        return step

    def patch_continue_process_log(
        self, name: str, channel: str, step_id: str, patch: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        if channel not in CONTINUE_PROCESS_CHANNELS:
            return None
        raw = self._load_continue_process_log_raw(name)
        block = raw.get(channel) if isinstance(raw.get(channel), dict) else {}
        items = list(block.get("items") or [])
        updated: Optional[Dict[str, Any]] = None
        for i, item in enumerate(items):
            if str(item.get("id") or "") != str(step_id):
                continue
            merged = {**item, **patch}
            items[i] = merged
            updated = merged
            break
        if updated is None:
            return None
        raw[channel] = {"updated_at": datetime.now().isoformat(), "items": items}
        self._save_continue_process_log_raw(name, raw)
        return updated

    def resolve_volume_targets_for_range(
        self, name: str, start_ch: int, end_ch: int,
    ) -> List[Dict[str, Any]]:
        """返回与章节区间 [start_ch, end_ch] 有交集的卷配置（含正文摘要）。"""
        imp_start, imp_end = int(start_ch), int(end_ch)
        if imp_start > imp_end:
            imp_start, imp_end = imp_end, imp_start
        state = self.get_world_state(name) or {}
        outline = state.get("大纲") or {}
        vol_structure = outline.get("卷结构") or {}
        result: List[Dict[str, Any]] = []

        if isinstance(vol_structure, dict) and vol_structure:
            for vol_key, vol_data in vol_structure.items():
                if not isinstance(vol_data, dict):
                    continue
                vr = self.parse_volume_chapter_range(vol_data.get("对应章节", ""))
                if not vr[0]:
                    continue
                v_start, v_end = vr
                overlap_start = max(v_start, imp_start)
                overlap_end = min(v_end, imp_end)
                if overlap_start > overlap_end:
                    continue
                batch_digest = self.build_imported_chapter_digest(
                    name, overlap_start, overlap_end, max_chars=36000,
                )
                if not batch_digest:
                    continue
                cumulative_digest = self.build_imported_chapter_digest(
                    name, v_start, overlap_end, max_chars=50000,
                )
                result.append({
                    "卷名": vol_key,
                    "卷数据": dict(vol_data),
                    "覆盖章节": f"第{overlap_start}-{overlap_end}章",
                    "累计覆盖章节": f"第{v_start}-{overlap_end}章",
                    "本轮参考正文": batch_digest,
                    "已写正文摘要": cumulative_digest or batch_digest,
                    "起始章": overlap_start,
                })
        if result:
            return result

        batch_digest = self.build_imported_chapter_digest(
            name, imp_start, imp_end, max_chars=36000,
        )
        if not batch_digest:
            return []
        nums = self.list_imported_chapter_numbers(name)
        global_start = nums[0] if nums else imp_start
        cumulative_digest = self.build_imported_chapter_digest(
            name, global_start, imp_end, max_chars=50000,
        )
        return [{
            "卷名": "导入正文·续写卷",
            "卷数据": {
                "对应章节": f"第{global_start}-{imp_end}章",
                "本卷故事": "根据已导入正文自动归纳的续写前剧情",
                "主欲望层": "",
                "主角等级变化": "",
                "主角处境变化": "",
                "卷末期待位": "",
            },
            "覆盖章节": f"第{imp_start}-{imp_end}章",
            "累计覆盖章节": f"第{global_start}-{imp_end}章",
            "本轮参考正文": batch_digest,
            "已写正文摘要": cumulative_digest or batch_digest,
            "起始章": imp_start,
        }]

    def list_volumes_for_imported_chapters(self, name: str) -> List[Dict[str, Any]]:
        """返回与已导入章节范围有交集的卷（含正文摘要）。"""
        nums = self.list_imported_chapter_numbers(name)
        if not nums:
            return []
        imp_start, imp_end = min(nums), max(nums)
        state = self.get_world_state(name) or {}
        outline = state.get("大纲") or {}
        vol_structure = outline.get("卷结构") or {}
        result: List[Dict[str, Any]] = []

        if isinstance(vol_structure, dict) and vol_structure:
            for vol_key, vol_data in vol_structure.items():
                if not isinstance(vol_data, dict):
                    continue
                vr = self.parse_volume_chapter_range(vol_data.get("对应章节", ""))
                if not vr[0]:
                    continue
                v_start, v_end = vr
                overlap_start = max(v_start, imp_start)
                overlap_end = min(v_end, imp_end)
                if overlap_start > overlap_end:
                    continue
                digest = self.build_imported_chapter_digest(name, overlap_start, overlap_end)
                if not digest:
                    continue
                result.append({
                    "卷名": vol_key,
                    "卷数据": dict(vol_data),
                    "覆盖章节": f"第{overlap_start}-{overlap_end}章",
                    "已写正文摘要": digest,
                    "起始章": overlap_start,
                })
        if result:
            return result

        digest = self.build_imported_chapter_digest(name, imp_start, imp_end)
        if not digest:
            return []
        return [{
            "卷名": "导入正文·续写卷",
            "卷数据": {
                "对应章节": f"第{imp_start}-{imp_end}章",
                "本卷故事": "根据已导入正文自动归纳的续写前剧情",
                "主欲望层": "",
                "主角等级变化": "",
                "主角处境变化": "",
                "卷末期待位": "",
            },
            "覆盖章节": f"第{imp_start}-{imp_end}章",
            "已写正文摘要": digest,
            "起始章": imp_start,
        }]

    def get_current_volume(self, name, chapter_number: int) -> tuple:
        """根据章节号判断当前所在卷，返回 (卷名, 卷数据) 或 (None, None)"""
        import re
        state = self.get_world_state(name)
        if not state:
            return None, None
        vol_structure = state.get("大纲", {}).get("卷结构", {})
        for vol_name, vol_data in vol_structure.items():
            chap_range = vol_data.get("对应章节", "")
            m = re.search(r'(\d+)[^\d]+(\d+)', str(chap_range))
            if m:
                start, end = int(m.group(1)), int(m.group(2))
                if start <= chapter_number <= end:
                    # 卷纲（卷剧情块）只存 volume_outlines.json，不回写 outline.json。
                    # 因此这里需要把卷纲信息“合并视图”到当前卷数据中，供下游定位块蓝图。
                    try:
                        vo = self.get_volume_outlines(name).get(vol_name) or {}
                        blocks = (vo.get("卷剧情块") if isinstance(vo, dict) else None)
                        if isinstance(blocks, list) and blocks and not (
                            isinstance(vol_data.get("卷剧情块"), list) and vol_data.get("卷剧情块")
                        ):
                            merged = dict(vol_data or {})
                            merged["卷剧情块"] = blocks
                            return vol_name, merged
                    except Exception:
                        pass
                    return vol_name, vol_data
        return None, None

    def initialize_entities_from_outline(self, name):
        """从大纲的核心人物和阵营自动建立实体卡片（新建小说时调用）"""
        state = self.get_world_state(name)
        if not state:
            return
        em, _, _, _, _ = self.get_memory_instances(name)
        outline = state.get("大纲", {})

        def _create_character_from_outline(role: str, char_info: Dict[str, Any]):
            if not isinstance(char_info, dict):
                return
            name_val = char_info.get("姓名", role)
            existing = em.load_entity_index().get("characters", {})
            if any(v["name"] == name_val for v in existing.values()):
                return
            entity_id = f"char_{len(existing) + 1:03d}"
            importance = "core" if "主角" in role or "主人公" in role else "major"

            init_state = char_info.get("初始状态", {})
            if isinstance(init_state, dict):
                initial_identity = init_state.get("身份", char_info.get("身份", ""))
                initial_level = init_state.get("修为/等级", init_state.get("修为", init_state.get("等级", "")))
                initial_context = init_state.get("处境", "")
                initial_ability = init_state.get("已知能力", "")
            else:
                initial_identity = char_info.get("身份", "")
                initial_level = ""
                initial_context = ""
                initial_ability = ""

            personality = char_info.get("性格", char_info.get("特质", ""))
            motivation = char_info.get("动机", char_info.get("核心动机", ""))
            core_ability = char_info.get("核心能力", char_info.get("能力", ""))
            dest_identity = char_info.get("设定终态", "")

            current_state = {
                "location": "",
                "status": initial_context or "正常",
                "emotional_state": "",
                "current_goal": "",
                "current_action": "",
                "power_level": initial_level or "",
                "abilities": initial_ability if (initial_ability and initial_ability != "无") else "",
                "holdings": "",
                "resources": "",
                "body_state": "正常",
                "relationships": {}
            }

            key_attributes = {
                "personality": personality,
                "motivation": motivation,
                "faction": char_info.get("阵营关联", char_info.get("阵营", "")),
            }
            if core_ability:
                key_attributes["core_ability"] = core_ability
            if dest_identity:
                key_attributes["dest_identity"] = dest_identity
            if initial_ability and initial_ability != "无":
                key_attributes["initial_ability"] = initial_ability

            summary_parts = [role]
            if initial_identity:
                summary_parts.append(str(initial_identity))
            if initial_context:
                summary_parts.append(initial_context)

            em.create_entity_card(entity_id, "characters", name_val, 0, {
                "importance": importance,
                "current_state": current_state,
                "key_attributes": key_attributes,
                "summary": "，".join(summary_parts)
            })

        core_chars = outline.get("核心人物", {})
        if isinstance(core_chars, dict):
            for role, char_info in core_chars.items():
                if isinstance(char_info, list):
                    for item in char_info:
                        _create_character_from_outline(role, item)
                elif isinstance(char_info, dict):
                    _create_character_from_outline(role, char_info)

        # 仅按大纲顶层实体初始化 faction。
        # 注意：卷结构中的「本卷对抗推进」属于卷内规划，不在创建大纲时预建卡；
        # 相关实体应在正文真实出场后由状态更新链路按需创建。
        faction_candidates: Dict[str, Dict[str, str]] = {}
        old_factions = outline.get("主要阵营", {})
        if isinstance(old_factions, dict):
            for faction_name, faction_info in old_factions.items():
                if isinstance(faction_info, dict):
                    faction_candidates[faction_name] = {
                        "stance": str(faction_info.get("立场", "") or ""),
                        "goal": str(faction_info.get("目标", "") or ""),
                        "conflict_with": str(faction_info.get("冲突对象", "") or ""),
                        "summary": f"{faction_name}，{faction_info.get('立场', '')}",
                    }

        for faction_name, info in faction_candidates.items():
            existing = em.load_entity_index().get("factions", {})
            if any(v["name"] == faction_name for v in existing.values()):
                continue
            entity_id = f"fact_{len(existing) + 1:03d}"
            em.create_entity_card(entity_id, "factions", faction_name, 0, {
                "current_state": {"status": "活跃"},
                "key_attributes": {
                    "stance": info.get("stance", ""),
                    "goal": info.get("goal", ""),
                    "conflict_with": info.get("conflict_with", ""),
                },
                "summary": info.get("summary", faction_name)
            })

    # ── 拆书续写项目 ─────────────────────────────────────────────────────────

    def list_continue_projects(self) -> List[Dict[str, Any]]:
        projects: List[Dict[str, Any]] = []
        if not os.path.exists(NOVELS_ROOT):
            return projects
        for folder in sorted(os.listdir(NOVELS_ROOT)):
            try:
                meta_file = _meta_path(folder)
            except ValueError:
                continue
            if not os.path.isfile(meta_file):
                continue
            try:
                meta = read_json_with_recovery(meta_file, {}, expected_type=dict)
            except (OSError, json.JSONDecodeError, ValueError):
                continue
            if not _is_deconstruct_continue_meta(meta):
                continue
            # 以磁盘目录名为准，避免 meta.name 与缓存解析不一致导致整表 500
            name = folder
            try:
                agents_ok = continue_agents_fully_configured(
                    self.get_continue_agent_models(name),
                    novel_dir=self.get_novel_dir(name),
                )
                readiness = self.compute_continue_readiness(name, agents_configured=agents_ok)
                projects.append(self._continue_project_shelf_item(name, readiness, meta=meta))
            except Exception:
                continue
        return projects

    def _continue_project_shelf_item(
        self, name: str,
        readiness: Dict[str, Any],
        *,
        meta: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        meta = meta if isinstance(meta, dict) else (self.get_novel_info(name) or {})
        state = self.get_world_state(name) or {}
        outline = state.get("大纲") if isinstance(state.get("大纲"), dict) else {}
        shelf_fields = self._extract_outline_shelf_fields(outline)
        cm = meta.get("continue_meta") if isinstance(meta.get("continue_meta"), dict) else {}
        cfg = dict(meta.get("config") or {})
        if shelf_fields["type"]:
            cfg["type"] = shelf_fields["type"]
        if shelf_fields["theme"]:
            cfg["theme"] = shelf_fields["theme"]
        if shelf_fields["chapters"]:
            cfg["chapters"] = shelf_fields["chapters"]
        imported_count = int(readiness.get("imported_count") or cm.get("imported_chapters") or 0)
        synced_count = int(readiness.get("synced_count") or cm.get("synced_chapters") or 0)
        completed_count = sum(
            1 for row in (self.list_chapters(name) or [])
            if row.get("state_updated")
        )
        display_name = str(meta.get("display_name") or shelf_fields["title"] or name).strip() or name
        current_status = str(meta.get("status") or "preparing")
        if not readiness.get("can_continue"):
            current_status = "preparing"
        elif current_status not in ("in_progress", "continuing"):
            current_status = "ready"
        return {
            "name": name,
            "display_name": display_name,
            "folder": name,
            "source": SOURCE_DECONSTRUCT_CONTINUE,
            "created_at": meta.get("created_at"),
            "status": current_status,
            "config": cfg,
            "continue_meta": cm,
            "chapter_count": imported_count,
            "imported_count": imported_count,
            "synced_count": synced_count,
            "next_chapter": int(readiness.get("next_chapter") or cm.get("next_chapter") or 0),
            "completed_chapters": completed_count,
            "readiness_done": sum(1 for s in readiness.get("steps", []) if s.get("done")),
            "readiness_total": len(readiness.get("steps", [])),
            "can_continue": bool(readiness.get("can_continue")),
            "world_background": shelf_fields["world_background"],
            "book_story": shelf_fields["book_story"],
        }

    def _extract_outline_shelf_fields(self, outline: Dict[str, Any]) -> Dict[str, Any]:
        info = outline.get("小说信息") if isinstance(outline.get("小说信息"), dict) else {}
        title = str(info.get("书名") or "").strip()
        novel_type = str(info.get("类型") or "").strip()
        theme = str(info.get("主题") or "").strip()
        total_raw = info.get("总章节数")
        try:
            total_chapters = int(total_raw) if total_raw not in (None, "") else 0
        except (TypeError, ValueError):
            total_chapters = 0
        book_story = str(outline.get("全书故事") or "").strip()
        world_bg = outline.get("世界背景") if isinstance(outline.get("世界背景"), dict) else {}
        return {
            "title": title,
            "type": novel_type,
            "theme": theme,
            "chapters": total_chapters,
            "book_story": book_story,
            "world_background": world_bg,
        }

    def sync_continue_project_shelf_meta(
        self,
        name: str,
        *,
        readiness: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """将续写准备进度与大纲摘要同步到 meta.json，供书架展示。"""
        meta = self.get_novel_info(name)
        if meta is None or not _is_deconstruct_continue_meta(meta):
            raise ValueError("不是拆书续写项目")

        if readiness is None:
            agents_ok = continue_agents_fully_configured(
                self.get_continue_agent_models(name),
                novel_dir=self.get_novel_dir(name),
            )
            readiness = self.compute_continue_readiness(name, agents_configured=agents_ok)

        state = self.get_world_state(name) or {}
        outline = state.get("大纲") if isinstance(state.get("大纲"), dict) else {}
        shelf_fields = self._extract_outline_shelf_fields(outline)

        can_continue = bool(readiness.get("can_continue"))
        current_status = str(meta.get("status") or "preparing")
        if not can_continue:
            new_status = "preparing"
        elif current_status in ("in_progress", "continuing"):
            new_status = current_status
        else:
            new_status = "ready"

        imported_count = int(readiness.get("imported_count") or 0)
        synced_count = int(readiness.get("synced_count") or 0)
        next_chapter = int(readiness.get("next_chapter") or 0)
        readiness_done = sum(1 for s in readiness.get("steps", []) if s.get("done"))
        readiness_total = len(readiness.get("steps", []))

        cfg = dict(meta.get("config") or {})
        if shelf_fields["type"]:
            cfg["type"] = shelf_fields["type"]
        if shelf_fields["theme"]:
            cfg["theme"] = shelf_fields["theme"]
        if shelf_fields["chapters"]:
            cfg["chapters"] = shelf_fields["chapters"]

        display_name = shelf_fields["title"] or str(meta.get("display_name") or meta.get("name") or name).strip() or name

        cm = dict(meta.get("continue_meta") or {})
        cm.update({
            "imported_chapters": imported_count,
            "synced_chapters": synced_count,
            "next_chapter": next_chapter,
            "workspace_ready": can_continue,
            "readiness_done": readiness_done,
            "readiness_total": readiness_total,
        })
        if can_continue and not cm.get("workspace_ready_at"):
            cm["workspace_ready_at"] = datetime.now().isoformat()
        if "source_chapter_numbers" not in cm:
            baseline = self._continue_readiness_baseline_chapters(name, self.list_chapters(name) or [])
            baseline_nums = [
                int(c.get("chapter_number") or 0)
                for c in baseline
                if int(c.get("chapter_number") or 0) > 0
            ]
            cm["source_chapter_numbers"] = sorted(set(baseline_nums))
            if baseline_nums and not int(cm.get("readiness_baseline_max_chapter") or 0):
                cm["readiness_baseline_max_chapter"] = max(baseline_nums)

        completed = sum(
            1 for row in (self.list_chapters(name) or [])
            if row.get("state_updated")
        )
        self.update_meta(name, {
            "status": new_status,
            "display_name": display_name,
            "config": cfg,
            "continue_meta": cm,
            "completed_chapters": completed,
        })
        return self._continue_project_shelf_item(name, readiness)

    def create_continue_project(self, name: str, writing_style: str = "默认") -> Dict[str, Any]:
        name = _validate_workspace_name(name)
        novel_dir = _novel_dir(name)
        if os.path.exists(novel_dir):
            raise ValueError(f"项目 '{name}' 已存在")
        try:
            return self._create_continue_project_contents(name, writing_style)
        except Exception:
            # 本次调用在入口已确认目录不存在，因此异常时该目录只可能属于这次
            # 未完成的创建。清理半成品，保证用户可直接重试。
            if os.path.isdir(novel_dir):
                shutil.rmtree(novel_dir, ignore_errors=True)
            _invalidate_novel_key_cache()
            raise

    def _create_continue_project_contents(
        self,
        name: str,
        writing_style: str = "默认",
    ) -> Dict[str, Any]:
        name = _validate_workspace_name(name)
        if os.path.exists(_novel_dir(name)):
            raise ValueError(f"项目 '{name}' 已存在")

        os.makedirs(os.path.join(_novel_dir(name), "_novelState"), exist_ok=True)
        for sub in ["chapters/finals", "backups", "logs", "progress"]:
            os.makedirs(os.path.join(_data_dir(name), sub), exist_ok=True)
        state_dir = _state_path(name)
        for sub in ["entity_cards/characters", "entity_cards/locations",
                    "entity_cards/items", "entity_cards/factions",
                    "entity_cards/archived", "snapshots"]:
            os.makedirs(os.path.join(state_dir, sub), exist_ok=True)
        ForeshadowLedger(state_dir)

        outline = {
            "小说信息": {"书名": name, "类型": "", "主题": "", "总章节数": 0},
            "叙事骨架": {"结构模型": "", "读者欲望入口": [], "选型依据": ""},
            "全书故事": "",
            "完美结局画面": "",
            "世界背景": {
                "世界运行规则": "",
                "核心矛盾来源": "",
                "硬限制与代价": "",
                "认知层级": "",
            },
            "金手指设置": {"名称": "", "作用": "", "使用限制": ""},
            "力量体系": [],
            "核心人物": {"主角": {}, "核心配角": []},
            "感情线": {"类型": "无", "主要感情对象": []},
            "卷结构": {},
        }
        sm = StateManager(state_dir)
        empty = sm.create_empty_state()
        empty["大纲"] = outline
        sm.save_world_state(empty)

        global_cfg = load_config()
        novel_cfg = {
            "memory_system": dict(global_cfg.get("memory_system", {})),
            "generation": {
                **dict(global_cfg.get("generation", {})),
                "writing_style": str(writing_style or "默认").strip() or "默认",
            },
            "agent_injection": global_cfg.get("agent_injection", {}),
            "continue_agent_models": {},
        }
        atomic_write_json(_novel_config_path(name), novel_cfg)

        meta = {
            "name": name,
            "source": SOURCE_DECONSTRUCT_CONTINUE,
            "status": "preparing",
            "created_at": datetime.now().isoformat(),
            "config": {
                "theme": "",
                "type": "",
                "chapters": 0,
            },
            "continue_meta": {
                "imported_chapters": 0,
                "source_chapter_numbers": [],
            },
        }
        atomic_write_json(_meta_path(name), meta)
        _invalidate_novel_key_cache()
        return meta

    def require_continue_project(self, name: str) -> Dict[str, Any]:
        meta = self.get_novel_info(name)
        if meta is None:
            raise ValueError("续写项目不存在")
        if not _is_deconstruct_continue_meta(meta):
            raise ValueError("不是拆书续写项目")
        return meta

    def get_continue_agent_models(self, name: str) -> Dict[str, str]:
        self.require_continue_project(name)
        cfg = self.get_novel_config(name) or {}
        raw = cfg.get("continue_agent_models") if isinstance(cfg.get("continue_agent_models"), dict) else {}
        out: Dict[str, str] = {}
        for k, v in (raw or {}).items():
            kk = str(k or "").strip()
            vv = str(v or "").strip()
            if kk and vv:
                out[kk] = vv
        return out

    def save_continue_agent_models(self, name: str, agent_models: Dict[str, str]) -> Dict[str, str]:
        self.require_continue_project(name)
        path = _novel_config_path(name)
        try:
            with open(path, "r", encoding="utf-8") as f:
                cfg = json.load(f)
        except Exception:
            cfg = {}
        clean = validate_continue_agent_model_bindings({
            str(k or "").strip(): str(v or "").strip()
            for k, v in (agent_models or {}).items()
            if str(k or "").strip() and str(v or "").strip()
        })
        cfg["continue_agent_models"] = clean
        clean_cfg = _sanitize_novel_config_for_persist(cfg)
        atomic_write_json(path, clean_cfg)
        return clean

    @staticmethod
    def infer_chapter_number_from_filename(filename: str) -> Optional[int]:
        stem = os.path.splitext(os.path.basename(str(filename or "").strip()))[0]
        if not stem:
            return None
        patterns = [
            r"第\s*([0-9０-９零〇一二三四五六七八九十百千万两]+)\s*[章节回]",
            r"(?i)chapter\s*[_\-\s]*([0-9０-９]+)",
            r"(?i)ch\s*[_\-\s]*([0-9０-９]+)",
            r"^([0-9０-９]{1,7})$",
        ]
        for pat in patterns:
            m = re.search(pat, stem)
            if m:
                num = _parse_chapter_number_token(m.group(1))
                if num:
                    return num
        nums = re.findall(r"([0-9０-９]{1,7})", stem)
        if len(nums) == 1:
            return _parse_chapter_number_token(nums[0])
        return None

    @staticmethod
    def infer_chapter_title_from_filename(filename: str, chapter_number: int) -> str:
        stem = os.path.splitext(os.path.basename(str(filename or "").strip()))[0]
        stem = re.sub(
            r"^第\s*[0-9０-９零〇一二三四五六七八九十百千万两]+\s*[章节回]\s*",
            "",
            stem,
        ).strip()
        stem = re.sub(r"(?i)^chapter\s*[_\-\s]*[0-9０-９]+\s*", "", stem).strip()
        stem = re.sub(r"^[0-9０-９_\-\s]+", "", stem).strip()
        if stem:
            return f"第{chapter_number}章 {stem}"
        return f"第{chapter_number}章"

    @classmethod
    def parse_continue_import_files_batch(
        cls,
        files: List[Dict[str, str]],
        *,
        start_after: int = 0,
    ) -> List[Dict[str, Any]]:
        """多文件批量导入：每个文件对应一章，按文件名推断章号，冲突则顺序递增。"""
        rows: List[Dict[str, Any]] = []
        used: set[int] = set()
        next_num = max(0, int(start_after or 0)) + 1
        for item in files or []:
            filename = str((item or {}).get("filename") or "").strip() or "chapter.txt"
            raw = str((item or {}).get("text") or "").strip()
            if not raw:
                continue
            num = cls.infer_chapter_number_from_filename(filename)
            if not num or num < 1 or num > CONTINUE_MAX_CHAPTER_NUMBER or num in used:
                while next_num in used and next_num <= CONTINUE_MAX_CHAPTER_NUMBER:
                    next_num += 1
                if next_num > CONTINUE_MAX_CHAPTER_NUMBER:
                    raise ValueError("章节号超出允许范围")
                num = next_num
                next_num += 1
            used.add(num)
            title = cls.infer_chapter_title_from_filename(filename, num)
            rows.append({
                "chapter_number": num,
                "title": title,
                "content": raw,
                "source_file": filename,
            })
        return sorted(rows, key=lambda x: int(x.get("chapter_number") or 0))

    @classmethod
    def split_chapters_from_file(
        cls,
        filename: str,
        text: str,
        *,
        fallback_start: int = 1,
    ) -> List[Dict[str, Any]]:
        raw = str(text or "").strip()
        if not raw:
            return []
        inner = cls.split_chapters_from_text(raw)
        has_inner_headings = len(inner) > 1 or (
            len(inner) == 1
            and bool(_CHAPTER_HEADING_RE.search(raw))
        )
        if has_inner_headings:
            for row in inner:
                row["source_file"] = filename
            return inner

        num = cls.infer_chapter_number_from_filename(filename)
        if not num or num < 1:
            num = max(1, int(fallback_start or 1))
            if num > CONTINUE_MAX_CHAPTER_NUMBER:
                raise ValueError("章节号超出允许范围")
            used_fallback = True
        else:
            used_fallback = False
        title = cls.infer_chapter_title_from_filename(filename, num)
        return [{
            "chapter_number": num,
            "title": title,
            "content": raw,
            "source_file": filename,
            "_used_fallback": used_fallback,
        }]

    @classmethod
    def merge_chapter_import_rows(cls, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        by_num: Dict[int, Dict[str, Any]] = {}
        for item in rows or []:
            if not isinstance(item, dict):
                continue
            num = int(item.get("chapter_number") or 0)
            if num < 1 or num > CONTINUE_MAX_CHAPTER_NUMBER:
                continue
            content = str(item.get("content") or "").strip()
            if not content:
                continue
            title = str(item.get("title") or "").strip() or f"第{num}章"
            prev = by_num.get(num)
            if prev and len(str(prev.get("content") or "")) >= len(content):
                continue
            by_num[num] = {
                "chapter_number": num,
                "title": title,
                "content": content,
                "source_file": item.get("source_file") or (prev or {}).get("source_file") or "",
            }
        return [by_num[k] for k in sorted(by_num.keys())]

    @staticmethod
    def split_chapters_from_text(
        text: str,
        *,
        fallback_start: int = 1,
    ) -> List[Dict[str, Any]]:
        raw = str(text or "").strip()
        if not raw:
            return []
        matches = list(_CHAPTER_HEADING_RE.finditer(raw))
        if not matches:
            num = max(1, int(fallback_start or 1))
            if num > CONTINUE_MAX_CHAPTER_NUMBER:
                raise ValueError("章节号超出允许范围")
            return [{"chapter_number": num, "title": f"第{num}章", "content": raw}]
        out: List[Dict[str, Any]] = []
        for i, m in enumerate(matches):
            num = _parse_chapter_number_token(m.group(1) or m.group(2))
            if not num:
                raise ValueError("检测到无效或超出允许范围的章节号")
            title_tail = str(m.group(3) or "").strip()
            title = f"第{num}章"
            if title_tail:
                title = f"第{num}章 {title_tail}".strip()
            start = m.end()
            end = matches[i + 1].start() if i + 1 < len(matches) else len(raw)
            content = raw[start:end].strip()
            if i == 0:
                prefix = raw[:m.start()].strip()
                if prefix:
                    content = f"{prefix}\n\n{content}".strip()
            if content:
                out.append({"chapter_number": num, "title": title, "content": content})
        return out

    def import_continue_chapters(
        self, name: str, chapters: List[Dict[str, Any]], *, replace: bool = False,
    ) -> Dict[str, Any]:
        self.require_continue_project(name)
        if not isinstance(chapters, list) or not chapters:
            raise ValueError("请提供至少一章正文")
        fm = FileManager(_data_dir(name))
        titles = self.load_chapter_titles(name)
        existing_rows = self.list_chapters(name) or []
        existing_numbers = {
            int(row.get("chapter_number") or 0)
            for row in existing_rows
            if int(row.get("chapter_number") or 0) > 0
        }
        generated_numbers = {
            int(row.get("chapter_number") or 0)
            for row in existing_rows
            if not row.get("continue_source")
        }
        normalized_rows: List[Dict[str, Any]] = []
        normalized_numbers: set[int] = set()
        for item in chapters:
            if not isinstance(item, dict):
                continue
            try:
                num = int(item.get("chapter_number") or 0)
            except (TypeError, ValueError):
                continue
            if num < 1 or num > CONTINUE_MAX_CHAPTER_NUMBER:
                raise ValueError(
                    f"章节号须在 1 至 {CONTINUE_MAX_CHAPTER_NUMBER} 之间"
                )
            content = str(item.get("content") or "").strip()
            if not content:
                continue
            if num in normalized_numbers:
                raise ValueError(f"导入内容包含重复章节号：第{num}章")
            normalized_numbers.add(num)
            normalized_rows.append({
                "chapter_number": num,
                "title": str(item.get("title") or "").strip() or f"第{num}章",
                "content": content,
            })
        if not normalized_rows:
            raise ValueError("没有有效章节被导入")
        would_write = [
            row for row in normalized_rows
            if replace or int(row["chapter_number"]) not in existing_numbers
        ]
        if generated_numbers and would_write:
            raise ValueError(
                "项目已包含创作正文。为避免来源基线与世界状态错乱，请先回退创作章节再导入或替换来源正文"
            )

        imported = 0
        valid = len(normalized_rows)
        skipped = 0
        changed_numbers: List[int] = []
        original_titles = dict(titles)
        original_project_meta = self.get_novel_info(name) or {}
        snapshots: Dict[int, Dict[str, Any]] = {}
        snapshot_numbers = {
            int(row["chapter_number"]) for row in would_write
        }
        if snapshot_numbers:
            earliest_snapshot = min(snapshot_numbers)
            snapshot_numbers.update(
                int(row.get("chapter_number") or 0)
                for row in existing_rows
                if row.get("continue_source")
                and int(row.get("chapter_number") or 0) >= earliest_snapshot
            )
        for number in snapshot_numbers:
            final_path = os.path.join(fm.finals_dir, f"第{number}章.txt")
            metadata_path = fm.chapter_metadata_path(number)
            snapshots[number] = {
                "final_exists": os.path.isfile(final_path),
                "content": fm.load_final_chapter(number),
                "metadata_exists": os.path.isfile(metadata_path),
                "metadata": fm.load_chapter_metadata(number) or {},
            }
        try:
            for item in normalized_rows:
                num = int(item["chapter_number"])
                content = str(item["content"])
                title = str(item["title"])
                exists = num in existing_numbers
                if not replace and exists:
                    skipped += 1
                    continue
                fm.save_chapter_file(num, content, "final")
                chapter_meta = fm.load_chapter_metadata(num) or {}
                chapter_meta.update({
                    "state_updated": False,
                    "imported": True,
                    "origin": "imported",
                    "blank": False,
                    "imported_at": datetime.now().isoformat(),
                })
                chapter_meta.pop("state_updated_at", None)
                fm.save_chapter_metadata(num, chapter_meta)
                titles[str(num)] = title
                existing_numbers.add(num)
                changed_numbers.append(num)
                imported += 1
            if imported > 0:
                earliest_changed = min(changed_numbers)
                for row in existing_rows:
                    number = int(row.get("chapter_number") or 0)
                    if number >= earliest_changed and row.get("continue_source"):
                        self.mark_chapter_state_pending(name, number)
                self.save_chapter_titles(name, titles)
            meta = self.get_novel_info(name) or {}
            continue_meta = dict(meta.get("continue_meta") or {})
            source_numbers = {
                int(number)
                for number in (continue_meta.get("source_chapter_numbers") or [])
                if str(number).strip().isdigit()
            }
            source_numbers.update(changed_numbers)
            continue_meta["source_chapter_numbers"] = sorted(source_numbers)
            self.update_meta(name, {"continue_meta": continue_meta})
            self._invalidate_chapters_index(name)
            total = len(self.list_imported_chapter_numbers(name))
            continue_meta["imported_chapters"] = total
            self.update_meta(name, {"continue_meta": continue_meta})
        except Exception:
            for number, snapshot in snapshots.items():
                final_path = os.path.join(fm.finals_dir, f"第{number}章.txt")
                metadata_path = fm.chapter_metadata_path(number)
                try:
                    if snapshot["final_exists"]:
                        fm.save_chapter_file(number, snapshot["content"], "final")
                    else:
                        for target in (final_path, f"{final_path}.lastgood"):
                            if os.path.isfile(target):
                                os.remove(target)
                    if snapshot["metadata_exists"]:
                        fm.save_chapter_metadata(number, snapshot["metadata"])
                    else:
                        for target in (metadata_path, f"{metadata_path}.lastgood"):
                            if os.path.isfile(target):
                                os.remove(target)
                except Exception:
                    pass
            try:
                self.save_chapter_titles(name, original_titles)
                atomic_write_json(_meta_path(name), original_project_meta)
            except Exception:
                pass
            self._invalidate_chapters_index(name)
            raise
        return {
            "imported": imported,
            "skipped": skipped,
            "total_chapters": total,
        }

    def create_continue_prep_chapter(
        self,
        name: str,
        chapter_number: Optional[int] = None,
        title: str = "",
    ) -> Dict[str, Any]:
        """续写准备阶段：追加空白章，不要求前章已完成状态同步。"""
        self.require_continue_project(name)
        fm = FileManager(_data_dir(name))
        chapters = self.list_chapters(name) or []
        if any(not row.get("continue_source") for row in chapters):
            raise ValueError(
                "项目已包含创作章节。为避免改变来源基线，请先回退创作章节再新增来源空白章"
            )
        nums = [int(c["chapter_number"]) for c in chapters if c.get("chapter_number")]
        if chapter_number is not None:
            num = int(chapter_number)
        else:
            num = (max(nums) if nums else 0) + 1
        if num < 1 or num > CONTINUE_MAX_CHAPTER_NUMBER:
            raise ValueError(f"章节号须在 1 至 {CONTINUE_MAX_CHAPTER_NUMBER} 之间")
        t = str(title or "").strip() or f"第{num}章"
        if self.chapter_exists(name, num):
            if not self._is_empty_placeholder_chapter(name, num):
                raise ValueError(f"第{num}章已存在")
            fm.save_chapter_file(num, "", "final")
            meta = fm.load_chapter_metadata(num) or {}
            meta.update({
                "state_updated": False,
                "imported": True,
                "origin": "imported",
                "blank": True,
                "imported_at": datetime.now().isoformat(),
            })
            fm.save_chapter_metadata(num, meta)
        else:
            fm.save_chapter_file(num, "", "final")
            fm.save_chapter_metadata(num, {
                "state_updated": False,
                "imported": True,
                "origin": "imported",
                "blank": True,
                "imported_at": datetime.now().isoformat(),
            })
        titles = self.load_chapter_titles(name)
        titles[str(num)] = t
        self.save_chapter_titles(name, titles)
        self._invalidate_chapters_index(name)
        total = len(self.list_imported_chapter_numbers(name))
        meta = self.get_novel_info(name) or {}
        continue_meta = dict(meta.get("continue_meta") or {})
        source_numbers = {
            int(number)
            for number in (continue_meta.get("source_chapter_numbers") or [])
            if str(number).strip().isdigit()
        }
        source_numbers.add(num)
        continue_meta["source_chapter_numbers"] = sorted(source_numbers)
        continue_meta["imported_chapters"] = total
        self.update_meta(name, {
            "continue_meta": continue_meta,
        })
        return {
            "chapter_number": num,
            "title": t,
            "imported": True,
            "total_chapters": total,
        }

    def merge_continue_outline(self, name: str, patch: Dict[str, Any]) -> Dict[str, Any]:
        self.require_continue_project(name)
        if not isinstance(patch, dict) or not patch:
            raise ValueError("大纲 patch 不能为空")
        sm = StateManager(_state_path(name))
        state = sm.load_world_state()
        outline = state.get("大纲", {}) if isinstance(state.get("大纲"), dict) else {}
        merged = dict(outline)
        for k, v in patch.items():
            merged[k] = v
        state["大纲"] = merged
        sm.save_world_state(state)
        try:
            self.initialize_entities_from_outline(name)
        except Exception:
            pass
        try:
            agents_ok = continue_agents_fully_configured(
                self.get_continue_agent_models(name),
                novel_dir=self.get_novel_dir(name),
            )
            readiness = self.compute_continue_readiness(name, agents_configured=agents_ok)
            self.sync_continue_project_shelf_meta(name, readiness=readiness)
        except Exception:
            pass
        return merged

    def _outline_is_ready(self, outline: Dict[str, Any]) -> bool:
        if not isinstance(outline, dict):
            return False
        if not str(outline.get("全书故事") or "").strip():
            return False
        volumes = outline.get("卷结构") or {}
        if not isinstance(volumes, dict) or not volumes:
            return False
        for vol in volumes.values():
            if not isinstance(vol, dict):
                continue
            if str(vol.get("本卷故事") or "").strip():
                return True
        return False

    def _plot_is_planned(self, name: str, outline: Dict[str, Any]) -> bool:
        vol_outlines = self.get_volume_outlines(name) or {}
        if isinstance(vol_outlines, dict):
            for vol_data in vol_outlines.values():
                if not isinstance(vol_data, dict):
                    continue
                blocks = vol_data.get("卷剧情块") or vol_data.get("blocks") or []
                if isinstance(blocks, list) and len(blocks) >= 1:
                    block0 = blocks[0] if blocks else {}
                    if isinstance(block0, dict) and str(block0.get("块故事") or block0.get("故事") or "").strip():
                        return True
                digest = str(vol_data.get("已写正文摘要") or vol_data.get("本卷故事") or "").strip()
                if digest and isinstance(blocks, list) and len(blocks) > 0:
                    return True
        try:
            sm = StateManager(_state_path(name))
            plot = sm.load_world_state().get("当前剧情") or {}
            arcs = plot.get("活跃剧情弧") if isinstance(plot, dict) else None
            if isinstance(arcs, list) and len(arcs) > 0:
                return True
        except Exception:
            pass
        return False

    def _continue_readiness_baseline_chapters(
        self, name: str, chapters: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        """准备就绪统计用的「导入基线」章节：不含创作中新写且未同步的续写章。"""
        return [c for c in chapters if c.get("continue_source")]

    def compute_continue_readiness(
        self, name: str, *, agents_configured: Optional[bool] = None,
    ) -> Dict[str, Any]:
        self.require_continue_project(name)
        if agents_configured is None:
            agents_configured = continue_agents_fully_configured(
                self.get_continue_agent_models(name),
                novel_dir=self.get_novel_dir(name),
            )
        chapters = self.list_chapters(name) or []
        # 准备就绪只统计「导入基线」章节；创作中新生成且未状态更新的章不应阻断再次进入创作
        baseline_imported = self._continue_readiness_baseline_chapters(name, chapters)
        imported_with_content = [
            chapter for chapter in baseline_imported
            if int(chapter.get("chapter_number") or 0) > 0
            and (
                chapter.get("has_content")
                if chapter.get("has_content") is not None
                else int(chapter.get("size") or 0) > 0
            )
        ]
        state = self.get_world_state(name) or {}
        outline = state.get("大纲") or {}
        synced = [c for c in imported_with_content if c.get("state_updated")]
        outline_ready = self._outline_is_ready(outline)
        plot_ready = self._plot_is_planned(name, outline)

        steps = [
            {
                "key": "created",
                "label": "书籍已创建",
                "done": True,
                "detail": name,
                "tab": None,
            },
            {
                "key": "chapters_imported",
                "label": "章节正文已导入",
                "done": len(imported_with_content) > 0,
                "detail": f"已导入 {len(imported_with_content)} 章" if imported_with_content else "请导入至少一章正文",
                "tab": "import",
            },
            {
                "key": "outline_ready",
                "label": "全书大纲已就绪",
                "done": outline_ready,
                "detail": "大纲含全书故事与卷结构" if outline_ready else "请在大纲 Tab 完成 AI 构建或人工确认",
                "tab": "outline",
            },
            {
                "key": "plot_planned",
                "label": "剧情规划已就绪",
                "done": plot_ready,
                "detail": "已反推卷剧情块" if plot_ready else "请从正文反推剧情规划（非复制大纲）",
                "tab": "plot",
            },
            {
                "key": "state_synced",
                "label": "状态记录已同步",
                "done": len(imported_with_content) > 0 and len(synced) >= len(imported_with_content),
                "detail": (
                    f"{len(synced)}/{len(imported_with_content)} 章已同步"
                    if imported_with_content else "请先导入章节"
                ),
                "tab": "state",
            },
            {
                "key": "agents_configured",
                "label": "Agent 已配置",
                "done": bool(agents_configured),
                "detail": "全局 Agent 已指定模型" if agents_configured else "请前往顶部「AI 配置」完成全局 Agent 配置",
                "tab": "settings",
            },
        ]
        can_continue = all(s.get("done") for s in steps)
        result = {
            "steps": steps,
            "can_continue": can_continue,
            "next_chapter": self.get_next_writable_chapter_number(name),
            "imported_count": len(imported_with_content),
            "synced_count": len(synced),
        }
        return result

    def assert_continue_ready_for_generation(self, name: str) -> None:
        """正式生成的服务层兜底；试运行不调用此检查。"""
        meta = self.get_novel_info(name) or {}
        if not _is_deconstruct_continue_meta(meta):
            return
        readiness = self.compute_continue_readiness(name)
        if readiness.get("can_continue"):
            return
        missing = [
            str(step.get("label") or "")
            for step in readiness.get("steps", [])
            if not step.get("done")
        ]
        detail = "、".join(label for label in missing if label) or "续写准备尚未完成"
        raise ValueError(f"请先完成续写准备：{detail}")

    def _novel_display_name(self, name: str) -> str:
        meta = self.get_novel_info(name) or {}
        display = str(meta.get("display_name") or meta.get("name") or name).strip()
        return display or name

    @staticmethod
    def _safe_export_filename(name: str) -> str:
        cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", str(name or "").strip())
        return cleaned or "novel"

    @staticmethod
    def _is_generic_chapter_title(chapter_number: int, title: str) -> bool:
        t = str(title or "").strip()
        if not t:
            return True
        return t in (f"第{chapter_number}章", f"第 {chapter_number} 章")

    def _resolve_chapter_export_title(
            self,
            name: str,
            chapter_number: int,
            *,
            titles: Optional[Dict[str, str]] = None,
            list_title: str = "",
    ) -> str:
        num = int(chapter_number)
        title_map = titles if titles is not None else self.load_chapter_titles(name)
        candidates: List[str] = []
        for raw in (
            title_map.get(str(num), ""),
            list_title,
        ):
            t = str(raw or "").strip()
            if t and not self._is_generic_chapter_title(num, t):
                candidates.append(t)
        if candidates:
            return candidates[0]

        try:
            from utils.chapter_plan_helpers import resolve_chapter_card_from_state
            from utils.state_manager import StateManager

            sm = StateManager(_state_path(name))
            card = resolve_chapter_card_from_state(sm, num)
            if isinstance(card, dict):
                plan_title = str(card.get("章节名称") or "").strip()
                if plan_title and not self._is_generic_chapter_title(num, plan_title):
                    return plan_title
            world = sm.load_world_state() or {}
            for item in world.get("细纲") or []:
                if not isinstance(item, dict):
                    continue
                ch_data = item.get(f"第{num}章")
                if not isinstance(ch_data, dict):
                    continue
                outline_title = str(ch_data.get("章节名称") or "").strip()
                if outline_title and not self._is_generic_chapter_title(num, outline_title):
                    return outline_title
        except Exception:
            pass
        return ""

    def collect_exportable_chapters(
            self,
            name: str,
            *,
            from_chapter: Optional[int] = None,
            to_chapter: Optional[int] = None,
            only_with_content: bool = True,
    ) -> Optional[List[Dict[str, Any]]]:
        chapters = self.list_chapters(name)
        if chapters is None:
            return None
        titles = self.load_chapter_titles(name)
        rows: List[Dict[str, Any]] = []
        for c in chapters:
            num = int(c.get("chapter_number") or 0)
            if num < 1:
                continue
            if from_chapter is not None and num < int(from_chapter):
                continue
            if to_chapter is not None and num > int(to_chapter):
                continue
            content = self.get_chapter_content(name, num)
            if content is None:
                continue
            text = str(content)
            if only_with_content and not text.strip():
                continue
            title = self._resolve_chapter_export_title(
                name,
                num,
                titles=titles,
                list_title=str(c.get("title") or ""),
            )
            rows.append({
                "chapter_number": num,
                "title": title,
                "content": text,
            })
        return rows

    @staticmethod
    def _chapter_heading(num: int, title: str, include_titles: bool) -> str:
        if not include_titles:
            return ""
        heading = f"第{num}章"
        if title:
            heading += f" {title}"
        return heading

    def _build_merged_txt_bytes(
            self,
            novel_title: str,
            chapters: List[Dict[str, Any]],
            *,
            include_titles: bool,
            utf8_bom: bool,
    ) -> bytes:
        parts: List[str] = []
        if novel_title:
            parts.extend([f"《{novel_title}》", ""])
        for i, ch in enumerate(chapters):
            num = int(ch["chapter_number"])
            heading = self._chapter_heading(num, str(ch.get("title") or ""), include_titles)
            if heading:
                parts.extend([heading, ""])
            parts.append(str(ch.get("content") or "").strip())
            if i < len(chapters) - 1:
                parts.extend(["", "────────", ""])
        text = "\n".join(parts).rstrip() + "\n"
        encoded = text.encode("utf-8")
        return (b"\xef\xbb\xbf" + encoded) if utf8_bom else encoded

    @staticmethod
    def _build_single_txt_bytes(
            ch: Dict[str, Any],
            *,
            include_titles: bool,
            utf8_bom: bool,
    ) -> bytes:
        parts: List[str] = []
        heading = NovelManager._chapter_heading(
            int(ch["chapter_number"]),
            str(ch.get("title") or ""),
            include_titles,
        )
        if heading:
            parts.extend([heading, ""])
        parts.append(str(ch.get("content") or "").strip())
        text = "\n".join(parts).rstrip() + "\n"
        encoded = text.encode("utf-8")
        return (b"\xef\xbb\xbf" + encoded) if utf8_bom else encoded

    @staticmethod
    def _apply_docx_run_font(run, *, size_pt: int = 12) -> None:
        from docx.shared import Pt
        from docx.oxml.ns import qn

        run.font.size = Pt(size_pt)
        run.font.name = "宋体"
        r_pr = run._element.rPr
        if r_pr is not None:
            r_pr.rFonts.set(qn("w:eastAsia"), "宋体")

    def _add_docx_body_paragraphs(self, doc, content: str) -> None:
        from docx.shared import Cm
        from docx.enum.text import WD_LINE_SPACING

        text = str(content or "").strip()
        paragraphs = text.split("\n") if text else [""]
        for para_text in paragraphs:
            p = doc.add_paragraph()
            p.paragraph_format.first_line_indent = Cm(0.74)
            p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.ONE_POINT_FIVE
            run = p.add_run(para_text if para_text else " ")
            self._apply_docx_run_font(run)

    def _build_merged_docx_bytes(
            self,
            novel_title: str,
            chapters: List[Dict[str, Any]],
            *,
            include_titles: bool,
    ) -> bytes:
        from docx import Document

        doc = Document()
        if novel_title:
            doc.add_heading(novel_title, level=0)
        for i, ch in enumerate(chapters):
            num = int(ch["chapter_number"])
            if include_titles:
                heading = self._chapter_heading(num, str(ch.get("title") or ""), True)
                doc.add_heading(heading, level=1)
            self._add_docx_body_paragraphs(doc, str(ch.get("content") or ""))
            if i < len(chapters) - 1:
                sep = doc.add_paragraph("────────")
                for run in sep.runs:
                    self._apply_docx_run_font(run)
        buf = BytesIO()
        doc.save(buf)
        return buf.getvalue()

    def _build_single_docx_bytes(
            self,
            ch: Dict[str, Any],
            *,
            include_titles: bool,
    ) -> bytes:
        from docx import Document

        doc = Document()
        num = int(ch["chapter_number"])
        if include_titles:
            heading = self._chapter_heading(num, str(ch.get("title") or ""), True)
            doc.add_heading(heading, level=1)
        self._add_docx_body_paragraphs(doc, str(ch.get("content") or ""))
        buf = BytesIO()
        doc.save(buf)
        return buf.getvalue()

    @staticmethod
    def _chapter_archive_name(ch: Dict[str, Any], ext: str) -> str:
        num = int(ch["chapter_number"])
        title = str(ch.get("title") or "").strip()
        safe_title = NovelManager._safe_export_filename(title) if title else ""
        suffix = f"_{safe_title}" if safe_title else ""
        return f"第{num}章{suffix}.{ext}"

    def export_chapters_bundle(
            self,
            name: str,
            *,
            export_format: str = "txt",
            structure: str = "merged",
            from_chapter: Optional[int] = None,
            to_chapter: Optional[int] = None,
            include_titles: bool = True,
            utf8_bom: bool = False,
    ) -> Dict[str, Any]:
        fmt = str(export_format or "txt").strip().lower()
        layout = str(structure or "merged").strip().lower()
        if fmt not in ("txt", "docx"):
            raise ValueError("不支持的导出格式，仅支持 txt 或 docx")
        if layout not in ("merged", "separate"):
            raise ValueError("不支持的文件结构，仅支持 merged 或 separate")

        chapters = self.collect_exportable_chapters(
            name,
            from_chapter=from_chapter,
            to_chapter=to_chapter,
            only_with_content=True,
        )
        if chapters is None:
            raise ValueError("小说不存在")
        if not chapters:
            raise ValueError("所选范围内没有可导出的章节正文")

        novel_title = self._novel_display_name(name)
        safe_name = self._safe_export_filename(novel_title)
        stamp = datetime.now().strftime("%Y%m%d")

        if layout == "merged":
            if fmt == "txt":
                data = self._build_merged_txt_bytes(
                    novel_title, chapters, include_titles=include_titles, utf8_bom=utf8_bom,
                )
                filename = f"{safe_name}_章节导出_{stamp}.txt"
                mime_type = "text/plain; charset=utf-8"
            else:
                data = self._build_merged_docx_bytes(
                    novel_title, chapters, include_titles=include_titles,
                )
                filename = f"{safe_name}_章节导出_{stamp}.docx"
                mime_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            return {
                "filename": filename,
                "mime_type": mime_type,
                "data": data,
                "chapter_count": len(chapters),
            }

        buf = BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for ch in chapters:
                if fmt == "txt":
                    payload = self._build_single_txt_bytes(
                        ch, include_titles=include_titles, utf8_bom=utf8_bom,
                    )
                else:
                    payload = self._build_single_docx_bytes(ch, include_titles=include_titles)
                zf.writestr(self._chapter_archive_name(ch, fmt), payload)
        filename = f"{safe_name}_章节导出_{stamp}.zip"
        return {
            "filename": filename,
            "mime_type": "application/zip",
            "data": buf.getvalue(),
            "chapter_count": len(chapters),
        }
