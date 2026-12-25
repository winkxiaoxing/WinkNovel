"""
日志管理器
"""

import logging
import os
import threading
from datetime import datetime
from logging.handlers import RotatingFileHandler

from utils.atomic_io import atomic_write_json

_LOGGER_SETUP_LOCK = threading.Lock()


def setup_logger(log_level: str = "INFO", log_file: str = None) -> logging.Logger:
    """设置日志记录器"""

    if log_file is None:
        from utils.paths import get_data_root
        log_dir = os.path.join(get_data_root(), "logs")
        os.makedirs(log_dir, exist_ok=True)
        log_file = os.path.join(log_dir, "novel_generation.log")

    level = getattr(logging, log_level.upper())
    signature = (os.path.abspath(log_file), level)
    with _LOGGER_SETUP_LOCK:
        logger = logging.getLogger("novel_system")
        if getattr(logger, "_wink_signature", None) == signature and logger.handlers:
            return logger

        for handler in list(logger.handlers):
            logger.removeHandler(handler)
            try:
                handler.close()
            except Exception:
                pass

        logger.setLevel(level)
        logger.propagate = False
        formatter = logging.Formatter(
            '%(asctime)s - %(name)s - %(levelname)s - %(message)s'
        )

        file_handler = RotatingFileHandler(
            log_file,
            maxBytes=10 * 1024 * 1024,
            backupCount=3,
            encoding='utf-8',
        )
        file_handler.setLevel(level)
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)

        console_handler = logging.StreamHandler()
        console_handler.setLevel(logging.INFO)
        console_handler.setFormatter(formatter)
        logger.addHandler(console_handler)
        logger._wink_signature = signature
        return logger


def log_logic_check(chapter_number: int, check_result: dict):
    """记录逻辑检查结果"""
    from utils.paths import get_data_root
    logs_dir = os.path.join(get_data_root(), "logs")
    os.makedirs(logs_dir, exist_ok=True)

    log_file = os.path.join(logs_dir, f"logic_check_{chapter_number}.json")

    log_data = {
        "章节": chapter_number,
        "检查时间": datetime.now().isoformat(),
        "检查结果": check_result
    }

    atomic_write_json(log_file, log_data)


def log_state_changes(chapter_number: int, state_updates: dict):
    """记录状态变更"""
    from utils.paths import get_data_root
    logs_dir = os.path.join(get_data_root(), "logs")
    os.makedirs(logs_dir, exist_ok=True)

    log_file = os.path.join(logs_dir, f"state_changes_{chapter_number}.json")

    log_data = {
        "章节": chapter_number,
        "变更时间": datetime.now().isoformat(),
        "状态更新": state_updates
    }

    atomic_write_json(log_file, log_data)
