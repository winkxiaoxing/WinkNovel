"""
配置加载器 - 读取 config/generation_config.json 中的超参数
"""

import json
import os


def _config_path() -> str:
    from utils.paths import get_writable_config
    return get_writable_config("config/generation_config.json")


_cache = None


def load_config() -> dict:
    global _cache
    if _cache is None:
        with open(_config_path(), "r", encoding="utf-8") as f:
            _cache = json.load(f)
    return _cache


def get_memory_config() -> dict:
    return load_config().get("memory_system", {})


def get_generation_config() -> dict:
    return load_config().get("generation", {})


def reload_config():
    """强制重新加载配置（用于热更新）"""
    global _cache
    _cache = None
    return load_config()
