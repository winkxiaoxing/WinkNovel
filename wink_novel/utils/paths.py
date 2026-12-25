"""
统一路径解析模块 —— 兼容开发环境 & PyInstaller 打包后环境。

【设计原则】
  - 只读资源（config 默认模板、agent_prompt、frontend/dist）：
      打包后来自 sys._MEIPASS（临时解压目录），开发时相对于包根目录。
  - 可写数据（config 用户配置、user_prompt、work_space、data/logs）：
      优先写在 exe 同目录；若安装目录不可写则回退到 %LOCALAPPDATA%\\WinkNovel。

【使用方式】
  from utils.paths import get_app_root, get_data_root, get_resource_path

  # 可写：用户数据根目录（exe同目录 / 开发时=包根目录）
  app_root = get_app_root()

  # 只读：打包内嵌资源路径
  resource = get_resource_path("config/generation_config.json")

  # 可写配置：首次运行若不存在则从内嵌模板复制
  cfg = get_writable_config("config/generation_config.json")
"""

from __future__ import annotations

import os
import stat
import sys
import shutil


_writable_root_cache: str | None = None
_writable_fallback_notified = False


# ---------------------------------------------------------------------------
# 基础路径
# ---------------------------------------------------------------------------

def _is_frozen() -> bool:
    """是否处于 PyInstaller 打包模式"""
    return getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS")


def get_app_root() -> str:
    """
    可写数据根目录：
    - 打包模式：exe 所在目录（用户可以修改里面的 config 等文件）
    - 开发模式：包根目录（wink_novel/wink_novel/）
    """
    if _is_frozen():
        return os.path.dirname(sys.executable)
    # 开发时：本文件在 utils/，向上一层就是包根
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _is_dir_writable(dir_path: str) -> bool:
    """检测目录是否可创建/写入文件（避免安装目录只读导致 PermissionError）"""
    try:
        os.makedirs(dir_path, exist_ok=True)
        probe = os.path.join(dir_path, ".__wink_write_test")
        with open(probe, "w", encoding="utf-8") as f:
            f.write("1")
        os.remove(probe)
        return True
    except OSError:
        return False


def _default_user_data_root() -> str:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA") or os.path.expanduser("~")
    return os.path.join(base, "WinkNovel")


def get_writable_root() -> str:
    """
    实际可写数据根目录。
    - 优先 exe 同目录（便于用户直接编辑 config）
    - 打包模式且安装目录不可写时，回退到 %LOCALAPPDATA%\\WinkNovel
    """
    global _writable_root_cache, _writable_fallback_notified

    if _writable_root_cache is not None:
        return _writable_root_cache

    app_root = get_app_root()
    config_probe = os.path.join(app_root, "config")
    if _is_dir_writable(config_probe):
        _writable_root_cache = app_root
        return app_root

    if _is_frozen():
        fallback = _default_user_data_root()
        os.makedirs(fallback, exist_ok=True)
        _writable_root_cache = fallback
        if not _writable_fallback_notified:
            _writable_fallback_notified = True
            print(
                f"[WinkNovel] 安装目录不可写（{app_root}），"
                f"配置与数据将保存到：{fallback}"
            )
        return fallback

    _writable_root_cache = app_root
    return app_root


def _ensure_file_writable(path: str) -> None:
    """解除只读属性（从 zip/安装包复制来的 config 常为只读）"""
    if not os.path.isfile(path):
        return
    try:
        mode = os.stat(path).st_mode
        os.chmod(path, mode | stat.S_IWRITE)
    except OSError:
        pass


def get_resource_path(relative_path: str) -> str:
    """
    只读内嵌资源路径（config 模板、agent_prompt、frontend/dist 等）：
    - 打包模式：sys._MEIPASS/<relative_path>
    - 开发模式：包根/<relative_path>
    """
    if _is_frozen():
        return os.path.join(sys._MEIPASS, relative_path)  # type: ignore[attr-defined]
    return os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        relative_path,
    )


def get_data_root() -> str:
    """可写数据目录（logs、临时文件等），位于 writable_root/data/"""
    path = os.path.join(get_writable_root(), "data")
    os.makedirs(path, exist_ok=True)
    return path


def get_work_space_root() -> str:
    """小说工作区根目录，优先读取环境变量 WINKNOVEL_WORKSPACE_ROOT"""
    env = os.environ.get("WINKNOVEL_WORKSPACE_ROOT", "").strip()
    if env:
        path = os.path.abspath(env)
    else:
        path = os.path.join(get_writable_root(), "work_space")
    os.makedirs(path, exist_ok=True)
    return path


# ---------------------------------------------------------------------------
# 可写配置文件（首次运行自动从内嵌模板复制到 app_root）
# ---------------------------------------------------------------------------

def get_writable_config(relative_path: str) -> str:
    """
    返回可写配置文件的实际路径。
    若文件不存在，则从内嵌资源或安装目录模板复制过来。

    relative_path 示例："config/generation_config.json"
    """
    rel = relative_path.replace("\\", "/").lstrip("/")
    writable = os.path.join(get_writable_root(), rel)
    if not os.path.exists(writable):
        defaults = (get_resource_path("config/generation_config.defaults.json"),) if rel == "config/generation_config.json" else ()
        candidates = (
            os.path.join(get_app_root(), rel),
            get_resource_path(rel),
            *defaults,
        )
        for template in candidates:
            if template == writable or not os.path.exists(template):
                continue
            os.makedirs(os.path.dirname(writable), exist_ok=True)
            shutil.copy2(template, writable)
            break
    _ensure_file_writable(writable)
    return writable


def get_agent_prompt_root() -> str:
    """
    官方 agent_prompt 根目录（只读，随版本更新）：
    - 打包模式：内嵌资源 sys._MEIPASS/agent_prompt
    - 开发模式：仓库根/agent_prompt

    用户自定义 preset 见 utils.user_prompt（user_prompt/ 目录）。
    """
    if _is_frozen():
        embedded = get_resource_path("agent_prompt")
        if os.path.isdir(embedded):
            return embedded
        # 兼容旧安装包旁带的 agent_prompt 目录
        legacy = os.path.join(get_app_root(), "agent_prompt")
        if os.path.isdir(legacy):
            return legacy
        return embedded
    pkg_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.normpath(os.path.join(pkg_root, "..", "agent_prompt"))
