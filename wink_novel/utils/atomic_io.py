"""Crash-safe local file writes and recoverable JSON reads."""

from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime
from typing import Any, Optional, Type


class JsonDataCorruptionError(RuntimeError):
    """Raised when both the primary JSON file and its last-good copy are invalid."""


def _atomic_replace_bytes(path: str, payload: bytes) -> None:
    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)
    fd, temp_path = tempfile.mkstemp(dir=parent, prefix=".wink_tmp_", suffix=".part")
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_path, path)
        # POSIX 上同步目录项，尽量覆盖断电发生在 rename 之后的窗口。
        if hasattr(os, "O_DIRECTORY"):
            try:
                directory_fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(directory_fd)
                finally:
                    os.close(directory_fd)
            except OSError:
                pass
    except Exception:
        try:
            os.unlink(temp_path)
        except OSError:
            pass
        raise


def atomic_write_bytes(
    path: str,
    payload: bytes,
    *,
    keep_last_good: bool = False,
    backup_suffix: str = ".lastgood",
) -> None:
    """Write bytes via same-directory replace, optionally preserving the old file."""
    if keep_last_good and os.path.isfile(path):
        try:
            with open(path, "rb") as stream:
                previous = stream.read()
            if previous:
                _atomic_replace_bytes(f"{path}{backup_suffix}", previous)
        except OSError:
            # The new write is still safe without refreshing the recovery copy.
            pass
    _atomic_replace_bytes(path, payload)


def atomic_write_text(
    path: str,
    content: str,
    *,
    keep_last_good: bool = False,
    backup_suffix: str = ".lastgood",
) -> None:
    atomic_write_bytes(
        path,
        str(content).encode("utf-8"),
        keep_last_good=keep_last_good,
        backup_suffix=backup_suffix,
    )


def atomic_write_json(
    path: str,
    data: Any,
    *,
    indent: Optional[int] = 2,
    keep_last_good: bool = True,
) -> None:
    text = json.dumps(data, ensure_ascii=False, indent=indent)
    if indent is not None:
        text += "\n"
    # 只让语法有效的旧 JSON 覆盖 lastgood，避免把已损坏主文件传播到恢复副本。
    if keep_last_good and os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as stream:
                json.load(stream)
            with open(path, "rb") as stream:
                previous = stream.read()
            if previous:
                _atomic_replace_bytes(f"{path}.lastgood", previous)
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, ValueError):
            pass
    atomic_write_text(path, text, keep_last_good=False)


def _load_json_file(path: str, expected_type: Optional[Type[Any]]) -> Any:
    with open(path, "r", encoding="utf-8") as stream:
        value = json.load(stream)
    if expected_type is not None and not isinstance(value, expected_type):
        raise ValueError(f"JSON root must be {expected_type.__name__}")
    return value


def read_json_with_recovery(
    path: str,
    default: Any,
    *,
    expected_type: Optional[Type[Any]] = None,
) -> Any:
    """Read JSON, restoring ``.lastgood`` if the primary file is malformed."""
    if not os.path.isfile(path):
        return default
    try:
        return _load_json_file(path, expected_type)
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as primary_error:
        backup_path = f"{path}.lastgood"
        try:
            restored = _load_json_file(backup_path, expected_type)
            with open(backup_path, "rb") as stream:
                restored_bytes = stream.read()
        except (OSError, json.JSONDecodeError, UnicodeDecodeError, ValueError) as backup_error:
            raise JsonDataCorruptionError(
                f"JSON 数据损坏且无可用恢复副本：{os.path.basename(path)}"
            ) from backup_error

        stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
        corrupt_path = f"{path}.corrupt_{stamp}"
        try:
            os.replace(path, corrupt_path)
        except OSError:
            corrupt_path = ""
        atomic_write_bytes(path, restored_bytes, keep_last_good=False)
        if corrupt_path:
            print(
                f"[WinkNovel] 已从上一有效版本恢复 {path}；"
                f"损坏文件保留在 {corrupt_path}"
            )
        return restored
    except OSError:
        raise
