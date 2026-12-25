"""WinkNovel 整机数据备份与迁移。

归档只包含用户数据，不包含程序代码和内置资源。普通配置会主动剥离 API
密钥；用户明确选择并提供密码时，密钥才会写入 AES-GCM 加密区。
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import shutil
import tempfile
import threading
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Set, Tuple

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

from utils.paths import get_writable_root


FORMAT = "winknovel-app-backup"
SCHEMA_VERSION = 2
ARCHIVE_SUFFIX = ".wnbackup"
MANIFEST_NAME = "manifest.json"
SECRETS_NAME = "secrets.enc"
MAX_ENTRY_COUNT = 200_000
MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024 * 1024
MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024 * 1024
MIN_SECRET_PASSWORD_LENGTH = 8
MAX_BROWSER_STATE_BYTES = 5 * 1024 * 1024
MAX_BROWSER_STATE_ENTRIES = 1000
_SENSITIVE_FIELDS = frozenset({"gateway_api_key", "custom_gateway_api_key"})
_CONFIG_FILES = (
    "generation_config.json",
    "custom_gateway_models.json",
    "coze_config.json",
    "deepseek_config.json",
    "prompt_project_mapping.json",
    "word_state.json",
)
_LEGACY_SECRET_FIELDS = {
    "coze_config.json": ("api_key",),
    "deepseek_config.json": ("api_key",),
}
_BROWSER_SENSITIVE_TOKENS = ("api_key", "apikey", "token", "secret", "password", "license")
_SKIP_SUFFIXES = (".tmp", ".part", ".lock")
_LOCK = threading.RLock()

_CATEGORY_META = {
    "novels": {
        "title": "小说与正文",
        "description": "书架中的原创/续写小说，以及章节正文、大纲、人物、世界设定和当前写作进度",
        "mode": "selectable",
    },
    "workflows": {
        "title": "工作流与创作资产",
        "description": "“我的工作流”中的流程、节点连线、变量、素材库、分组和小说绑定",
        "mode": "selectable",
    },
    "prompts": {
        "title": "提示词与提示词工程",
        "description": "“提示词管理”中的自定义提示词、启用项、分组、提示词工程及 Agent 绑定",
        "mode": "selectable",
    },
    "creative_sessions": {
        "title": "创作过程数据",
        "description": "初稿生成和大纲共创产生的脑洞会话、问卷草稿、参考资料及导入记录",
        "mode": "selectable",
    },
    "pet": {
        "title": "桌面宠物",
        "description": "工作流宠物的显示设置、自定义形象、动作帧、动作包和行为配置",
        "mode": "selectable",
    },
    "ai_config": {
        "title": "AI 与模型配置",
        "description": "“AI 配置”中的服务商、自定义模型、Agent 模型分配和生成参数（密钥单列）",
        "mode": "selectable",
    },
    "browser_state": {
        "title": "本机草稿与界面状态",
        "description": "尚未提交的页面草稿、最近打开项、书架视图、面板尺寸和工作区状态",
        "mode": "selectable",
    },
    "history": {
        "title": "历史与运行记录",
        "description": "“请求记录”中的 Trace、工作流运行历史、日志和章节历史版本",
        "mode": "selectable",
    },
    "secrets": {
        "title": "API 密钥",
        "description": "“AI 配置”中保存的自定义模型和旧版接入密钥（AES 加密）",
        "mode": "encrypted_selectable",
    },
}
BACKUP_CATEGORY_KEYS = tuple(_CATEGORY_META.keys())
ProgressCallback = Optional[Callable[[int, str], None]]


class AppBackupError(ValueError):
    pass


class AppBackupPasswordError(AppBackupError):
    pass


def _progress(callback: ProgressCallback, value: int, stage: str) -> None:
    if callback:
        callback(max(0, min(100, int(value))), str(stage))


def _normalize_selected_categories(
    selected_categories: Optional[Iterable[str]],
    *,
    include_history: bool,
    include_secrets: bool,
) -> Set[str]:
    if selected_categories is None:
        selected = set(BACKUP_CATEGORY_KEYS)
        if not include_history:
            selected.discard("history")
        if not include_secrets:
            selected.discard("secrets")
    else:
        selected = {str(key or "").strip() for key in selected_categories}
        unknown = selected - set(BACKUP_CATEGORY_KEYS)
        if unknown:
            raise AppBackupError(f"存在未知备份分类：{', '.join(sorted(unknown))}")
    if not selected:
        raise AppBackupError("请至少选择一项需要备份的数据")
    if "secrets" in selected and "ai_config" not in selected:
        raise AppBackupError("备份 API 密钥时必须同时选择“AI 与模型配置”")
    return selected


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _stamp() -> str:
    return datetime.now().strftime("%Y%m%d_%H%M%S")


def _safe_archive_name(name: str) -> bool:
    raw = str(name or "").replace("\\", "/")
    if not raw or raw.startswith("/") or "\x00" in raw:
        return False
    parts = raw.split("/")
    return all(part not in {"", ".", ".."} for part in parts)


def _is_zip_symlink(info: zipfile.ZipInfo) -> bool:
    return ((info.external_attr >> 16) & 0o170000) == 0o120000


def _is_history_path(relative: str) -> bool:
    parts = Path(relative).parts
    if not parts:
        return False
    if parts[0] in {"Trace", "workflow_runs"}:
        return True
    return any(part in {"backups", "logs"} for part in parts)


def _iter_tree_files(
    root: str,
    *,
    archive_prefix: str,
    include_history: bool,
) -> Iterator[Tuple[str, str]]:
    if not os.path.isdir(root):
        return
    for current, dirs, files in os.walk(root, followlinks=False):
        relative_dir = os.path.relpath(current, root)
        dirs[:] = sorted(
            name for name in dirs
            if not os.path.islink(os.path.join(current, name))
            and not (relative_dir == "." and name == "app_backups")
            and not name.startswith(".backup-")
        )
        for filename in sorted(files):
            source = os.path.join(current, filename)
            if os.path.islink(source) or filename.endswith(_SKIP_SUFFIXES):
                continue
            relative = filename if relative_dir == "." else os.path.join(relative_dir, filename)
            relative_posix = relative.replace(os.sep, "/")
            if not include_history and _is_history_path(relative_posix):
                continue
            yield source, f"{archive_prefix}/{relative_posix}"


def _read_json(path: str) -> Dict[str, Any]:
    try:
        with open(path, "r", encoding="utf-8") as stream:
            data = json.load(stream)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _json_bytes(data: Dict[str, Any]) -> bytes:
    return json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True).encode("utf-8")


def _sanitize_generation_config(data: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, str]]:
    out = json.loads(json.dumps(data, ensure_ascii=False))
    llm = out.get("llm") if isinstance(out.get("llm"), dict) else {}
    secrets_out: Dict[str, str] = {}
    for field in _SENSITIVE_FIELDS:
        value = str(llm.get(field) or "").strip()
        if value:
            secrets_out[field] = value
        llm.pop(field, None)
    if llm or "llm" in out:
        out["llm"] = llm
    return out, secrets_out


def _sanitize_custom_models(data: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, str]]:
    out = json.loads(json.dumps(data, ensure_ascii=False))
    model_secrets: Dict[str, str] = {}
    for row in out.get("models") or []:
        if not isinstance(row, dict):
            continue
        model_id = str(row.get("id") or "").strip()
        key = str(row.get("api_key") or "").strip()
        if model_id and key:
            model_secrets[model_id] = key
        row.pop("api_key", None)
    return out, model_secrets


def _sanitize_legacy_config(
    filename: str,
    data: Dict[str, Any],
) -> Tuple[Dict[str, Any], Dict[str, str]]:
    out = json.loads(json.dumps(data, ensure_ascii=False))
    extracted: Dict[str, str] = {}
    for field in _LEGACY_SECRET_FIELDS.get(filename, ()):
        value = str(out.get(field) or "").strip()
        if value:
            extracted[field] = value
        out.pop(field, None)
    return out, extracted


def _normalize_browser_state(browser_state: Optional[Dict[str, Any]]) -> Dict[str, str]:
    if not browser_state:
        return {}
    if not isinstance(browser_state, dict) or len(browser_state) > MAX_BROWSER_STATE_ENTRIES:
        raise AppBackupError("浏览器本地状态数量异常")
    normalized: Dict[str, str] = {}
    total = 0
    for raw_key, raw_value in browser_state.items():
        key = str(raw_key or "").strip()
        if not key or len(key) > 300 or any(token in key.lower() for token in _BROWSER_SENSITIVE_TOKENS):
            continue
        value = str(raw_value if raw_value is not None else "")
        total += len(key.encode("utf-8")) + len(value.encode("utf-8"))
        if total > MAX_BROWSER_STATE_BYTES:
            raise AppBackupError("浏览器本地草稿超过 5 MB，无法安全写入迁移包")
        normalized[key] = value
    return normalized


def _category_for_workspace(relative: str) -> str:
    parts = Path(relative).parts
    first = parts[0] if parts else ""
    if _is_history_path(relative):
        return "history"
    if first == "novels":
        return "novels"
    if first in {"workflow_pet", "pet", "pets"}:
        return "pet"
    if first.startswith("workflow"):
        return "workflows"
    if first in {"brainstorm_sessions", "outline_draft_sessions", "reference", "pre_creation_questionnaire"}:
        return "creative_sessions"
    return "creative_sessions"


def _category_summary(
    entries: Iterable[Dict[str, Any]],
    *,
    include_history: bool,
    secrets_included: bool,
    browser_state_included: bool = True,
    selected_categories: Optional[Iterable[str]] = None,
) -> List[Dict[str, Any]]:
    totals = {
        key: {"file_count": 0, "bytes": 0}
        for key in _CATEGORY_META
    }
    for entry in entries:
        category = str(entry.get("category") or "")
        if category == "encrypted_secrets":
            category = "secrets"
        if category not in totals:
            continue
        totals[category]["file_count"] += 1
        totals[category]["bytes"] += int(entry.get("size") or 0)
    result: List[Dict[str, Any]] = []
    selected = set(selected_categories) if selected_categories is not None else set(BACKUP_CATEGORY_KEYS)
    for key, meta in _CATEGORY_META.items():
        included = key in selected
        if key == "history":
            included = included and bool(include_history)
        elif key == "secrets":
            included = included and bool(secrets_included)
        elif key == "browser_state":
            included = included and bool(browser_state_included)
        result.append({
            "key": key,
            **meta,
            **totals[key],
            "included": included,
        })
    return result


def _derive_key(password: str, salt: bytes) -> bytes:
    return Scrypt(salt=salt, length=32, n=2**14, r=8, p=1).derive(password.encode("utf-8"))


def _encrypt_secrets(payload: Dict[str, Any], password: str) -> bytes:
    if len(password) < MIN_SECRET_PASSWORD_LENGTH:
        raise AppBackupPasswordError(f"备份密码至少需要 {MIN_SECRET_PASSWORD_LENGTH} 个字符")
    salt = secrets.token_bytes(16)
    nonce = secrets.token_bytes(12)
    key = _derive_key(password, salt)
    plaintext = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ciphertext = AESGCM(key).encrypt(nonce, plaintext, FORMAT.encode("ascii"))
    envelope = {
        "format": "winknovel-encrypted-secrets",
        "version": 1,
        "kdf": "scrypt",
        "salt": base64.b64encode(salt).decode("ascii"),
        "cipher": "AES-256-GCM",
        "nonce": base64.b64encode(nonce).decode("ascii"),
        "ciphertext": base64.b64encode(ciphertext).decode("ascii"),
    }
    return _json_bytes(envelope)


def _decrypt_secrets(raw: bytes, password: str) -> Dict[str, Any]:
    if not password:
        raise AppBackupPasswordError("该备份包含 API 密钥，请输入备份密码")
    try:
        envelope = json.loads(raw.decode("utf-8"))
        salt = base64.b64decode(envelope["salt"])
        nonce = base64.b64decode(envelope["nonce"])
        ciphertext = base64.b64decode(envelope["ciphertext"])
        key = _derive_key(password, salt)
        plaintext = AESGCM(key).decrypt(nonce, ciphertext, FORMAT.encode("ascii"))
        data = json.loads(plaintext.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("invalid payload")
        return data
    except AppBackupPasswordError:
        raise
    except Exception as exc:
        raise AppBackupPasswordError("备份密码错误或密钥数据已损坏") from exc


def _write_bytes(
    archive: zipfile.ZipFile,
    archive_path: str,
    content: bytes,
    category: str,
) -> Dict[str, Any]:
    archive.writestr(archive_path, content)
    return {
        "path": archive_path,
        "size": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
        "category": category,
    }


def _write_file(
    archive: zipfile.ZipFile,
    source: str,
    archive_path: str,
    category: str,
) -> Dict[str, Any]:
    try:
        expected_size = os.path.getsize(source)
    except OSError as exc:
        raise AppBackupError(f"无法读取备份文件：{archive_path}") from exc
    if expected_size > MAX_SINGLE_FILE_BYTES:
        raise AppBackupError(f"单个文件超过备份安全限制：{archive_path}")
    digest = hashlib.sha256()
    size = 0
    with open(source, "rb") as input_stream, archive.open(archive_path, "w") as output_stream:
        while True:
            chunk = input_stream.read(1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            digest.update(chunk)
            output_stream.write(chunk)
    return {
        "path": archive_path,
        "size": size,
        "sha256": digest.hexdigest(),
        "category": category,
    }


def _append_entry(
    entries: List[Dict[str, Any]],
    entry: Dict[str, Any],
    total_size: List[int],
) -> None:
    if len(entries) >= MAX_ENTRY_COUNT:
        raise AppBackupError("数据文件数量超过备份安全限制")
    next_total = total_size[0] + int(entry.get("size") or 0)
    if next_total > MAX_UNCOMPRESSED_BYTES:
        raise AppBackupError("备份数据总量超过安全限制")
    total_size[0] = next_total
    entries.append(entry)


def _count_novels(workspace_root: str) -> int:
    root = os.path.join(workspace_root, "novels")
    if not os.path.isdir(root):
        return 0
    return sum(
        1 for name in os.listdir(root)
        if os.path.isfile(os.path.join(root, name, "meta.json"))
    )


def create_backup_archive(
    output_path: str,
    *,
    workspace_root: str,
    writable_root: Optional[str] = None,
    include_history: bool = True,
    include_secrets: bool = False,
    password: str = "",
    browser_state: Optional[Dict[str, Any]] = None,
    selected_categories: Optional[Iterable[str]] = None,
    progress_callback: ProgressCallback = None,
) -> Dict[str, Any]:
    writable = writable_root or get_writable_root()
    selected = _normalize_selected_categories(
        selected_categories,
        include_history=include_history,
        include_secrets=include_secrets,
    )
    include_history = "history" in selected
    include_secrets = "secrets" in selected
    if include_secrets and len(password) < MIN_SECRET_PASSWORD_LENGTH:
        raise AppBackupPasswordError(f"包含 API 密钥时，密码至少需要 {MIN_SECRET_PASSWORD_LENGTH} 个字符")
    _progress(progress_callback, 2, "正在检查所选数据是否可用")
    source_readiness = _validate_data_usability(
        workspace_root=workspace_root,
        config_root=os.path.join(writable, "config"),
        prompt_projects_root=os.path.join(writable, "prompt_projects"),
        selected_categories=selected,
    )
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    entries: List[Dict[str, Any]] = []
    total_size = [0]
    browser_state_requested = "browser_state" in selected and browser_state is not None
    normalized_browser_state = _normalize_browser_state(browser_state) if browser_state_requested else {}
    secret_payload: Dict[str, Any] = {
        "generation_config": {},
        "custom_models": {},
        "config_files": {},
    }
    config_files: List[str] = []
    pending_files: List[Tuple[str, str, str]] = []

    _progress(progress_callback, 5, "正在扫描所选备份范围")
    for source, archive_path in _iter_tree_files(
        workspace_root,
        archive_prefix="workspace",
        include_history=include_history,
    ):
        relative = archive_path.removeprefix("workspace/")
        category = _category_for_workspace(relative)
        if category in selected:
            pending_files.append((source, archive_path, category))

    if "prompts" in selected:
        for tree_root, archive_prefix in (
            (os.path.join(writable, "user_prompt"), "user_prompt"),
            (os.path.join(writable, "prompt_projects"), "prompt_projects"),
        ):
            for source, archive_path in _iter_tree_files(
                tree_root,
                archive_prefix=archive_prefix,
                include_history=True,
            ):
                pending_files.append((source, archive_path, "prompts"))

    with _LOCK:
        with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
            file_total = max(1, len(pending_files))
            for index, (source, archive_path, category) in enumerate(pending_files, start=1):
                _append_entry(entries, _write_file(
                    archive,
                    source,
                    archive_path,
                    category,
                ), total_size)
                _progress(
                    progress_callback,
                    8 + round(index / file_total * 62),
                    f"正在打包：{_CATEGORY_META[category]['title']}",
                )

            config_root = os.path.join(writable, "config")
            for filename in _CONFIG_FILES:
                category = "prompts" if filename == "prompt_project_mapping.json" else "ai_config"
                if category not in selected:
                    continue
                source = os.path.join(config_root, filename)
                if not os.path.isfile(source):
                    continue
                config_files.append(filename)
                data = _load_required_json(source, "软件配置")
                if filename == "generation_config.json":
                    sanitized, extracted = _sanitize_generation_config(data)
                    secret_payload["generation_config"] = extracted
                elif filename == "custom_gateway_models.json":
                    sanitized, extracted = _sanitize_custom_models(data)
                    secret_payload["custom_models"] = extracted
                elif filename in _LEGACY_SECRET_FIELDS:
                    sanitized, extracted = _sanitize_legacy_config(filename, data)
                    secret_payload["config_files"][filename] = extracted
                else:
                    sanitized = data
                _append_entry(entries, _write_bytes(
                    archive,
                    f"config/{filename}",
                    _json_bytes(sanitized),
                    category,
                ), total_size)

            if browser_state_requested:
                _append_entry(entries, _write_bytes(
                    archive,
                    "browser_state.json",
                    _json_bytes(normalized_browser_state),
                    "browser_state",
                ), total_size)

            has_secret_values = (
                bool(secret_payload["generation_config"])
                or bool(secret_payload["custom_models"])
                or any(bool(value) for value in secret_payload["config_files"].values())
            )
            secrets_included = bool(include_secrets and has_secret_values)
            if secrets_included:
                _append_entry(entries, _write_bytes(
                    archive,
                    SECRETS_NAME,
                    _encrypt_secrets(secret_payload, password),
                    "encrypted_secrets",
                ), total_size)

            manifest = {
                "format": FORMAT,
                "schema_version": SCHEMA_VERSION,
                "app_version": "1.0.0",
                "created_at": _now_iso(),
                "include_history": bool(include_history),
                "secrets_included": secrets_included,
                "secret_password_required": secrets_included,
                "workspace_scope": "selected_replace",
                "selected_categories": sorted(selected),
                "config_files": config_files,
                "user_prompt_included": "prompts" in selected,
                "prompt_projects_included": "prompts" in selected,
                "browser_state_included": browser_state_requested,
                "entries": entries,
                "summary": {
                    "novel_count": _count_novels(workspace_root) if "novels" in selected else 0,
                    "file_count": len(entries),
                    "uncompressed_bytes": sum(int(item["size"]) for item in entries),
                },
                "categories": _category_summary(
                    entries,
                    include_history=include_history,
                    secrets_included=secrets_included,
                    browser_state_included=browser_state_requested,
                    selected_categories=selected,
                ),
                "readiness": source_readiness,
                "warnings": [
                    *(source_readiness.get("warnings") or []),
                    "操作系统环境变量中的 API 密钥不属于软件数据，不会写入迁移包。",
                    "恢复完成后需要重启 WinkNovel，AI 配置和缓存才会全部重新加载。",
                ],
            }
            archive.writestr(MANIFEST_NAME, _json_bytes(manifest))
    # 下载前再次读取成品，确保 ZIP、清单、空文件和逐文件哈希全部一致。
    _progress(progress_callback, 74, "正在校验备份文件完整性")
    inspect_backup_archive(
        output_path,
        password=password if secrets_included else "",
        progress_callback=lambda value, stage: _progress(
            progress_callback,
            74 + round(value * 0.24),
            stage,
        ),
    )
    _progress(progress_callback, 100, "备份文件已通过校验")
    return manifest


def _validate_archive_layout(archive: zipfile.ZipFile) -> Dict[str, Any]:
    infos = archive.infolist()
    if len(infos) > MAX_ENTRY_COUNT:
        raise AppBackupError("备份文件数量异常，已停止读取")
    seen = set()
    total = 0
    for info in infos:
        if not _safe_archive_name(info.filename) or _is_zip_symlink(info):
            raise AppBackupError(f"备份包含非法路径：{info.filename}")
        if info.filename in seen:
            raise AppBackupError(f"备份包含重复文件：{info.filename}")
        seen.add(info.filename)
        if info.file_size > MAX_SINGLE_FILE_BYTES:
            raise AppBackupError(f"备份中的单个文件过大：{info.filename}")
        total += info.file_size
        if total > MAX_UNCOMPRESSED_BYTES:
            raise AppBackupError("备份解压后体积超过安全限制")
    if MANIFEST_NAME not in seen:
        raise AppBackupError("备份缺少 manifest.json")
    try:
        manifest = json.loads(archive.read(MANIFEST_NAME).decode("utf-8"))
    except Exception as exc:
        raise AppBackupError("备份清单无法读取") from exc
    if manifest.get("format") != FORMAT:
        raise AppBackupError("不是 WinkNovel 整机备份")
    version = int(manifest.get("schema_version") or 0)
    if version <= 0 or version > SCHEMA_VERSION:
        raise AppBackupError("备份版本高于当前软件，请先升级 WinkNovel")
    return manifest


def inspect_backup_archive(
    path: str,
    *,
    password: str = "",
    progress_callback: ProgressCallback = None,
) -> Dict[str, Any]:
    _progress(progress_callback, 2, "正在读取备份清单")
    try:
        archive = zipfile.ZipFile(path, "r")
    except (OSError, zipfile.BadZipFile) as exc:
        raise AppBackupError("备份压缩包损坏或格式不正确") from exc
    with archive:
        manifest = _validate_archive_layout(archive)
        declared = manifest.get("entries")
        if not isinstance(declared, list):
            raise AppBackupError("备份文件清单格式错误")
        actual_names = {info.filename for info in archive.infolist()} - {MANIFEST_NAME}
        declared_names = set()
        declared_total = max(1, len(declared))
        for index, entry in enumerate(declared, start=1):
            if not isinstance(entry, dict):
                raise AppBackupError("备份文件清单格式错误")
            name = str(entry.get("path") or "")
            if name in declared_names or name not in actual_names:
                raise AppBackupError(f"备份清单与文件不一致：{name}")
            declared_names.add(name)
            digest = hashlib.sha256()
            size = 0
            with archive.open(name, "r") as stream:
                while True:
                    chunk = stream.read(1024 * 1024)
                    if not chunk:
                        break
                    size += len(chunk)
                    digest.update(chunk)
            declared_size = entry.get("size")
            if (
                not isinstance(declared_size, int)
                or size != declared_size
                or digest.hexdigest() != str(entry.get("sha256") or "")
            ):
                raise AppBackupError(f"备份校验失败，文件可能被修改：{name}")
            _progress(
                progress_callback,
                5 + round(index / declared_total * 88),
                "正在逐项校验文件完整性",
            )
        if actual_names != declared_names:
            raise AppBackupError("备份中存在未登记文件")

        password_verified = False
        if manifest.get("secrets_included") and password:
            _progress(progress_callback, 95, "正在验证加密密钥")
            _decrypt_secrets(archive.read(SECRETS_NAME), password)
            password_verified = True
        selected = manifest.get("selected_categories")
        if not isinstance(selected, list):
            selected = list(BACKUP_CATEGORY_KEYS)
            if not manifest.get("include_history"):
                selected.remove("history")
            if not manifest.get("secrets_included"):
                selected.remove("secrets")
            if not manifest.get("browser_state_included"):
                selected.remove("browser_state")
        _progress(progress_callback, 100, "备份校验通过")
        return {
            "valid": True,
            "format": manifest["format"],
            "schema_version": manifest["schema_version"],
            "created_at": manifest.get("created_at") or "",
            "include_history": bool(manifest.get("include_history")),
            "secrets_included": bool(manifest.get("secrets_included")),
            "password_required": bool(manifest.get("secrets_included")),
            "password_verified": password_verified,
            "browser_state_included": bool(manifest.get("browser_state_included")),
            "selected_categories": selected,
            "summary": manifest.get("summary") or {},
            "categories": manifest.get("categories") or _category_summary(
                declared,
                include_history=bool(manifest.get("include_history")),
                secrets_included=bool(manifest.get("secrets_included")),
                browser_state_included=bool(manifest.get("browser_state_included")),
                selected_categories=selected,
            ),
            "readiness": manifest.get("readiness") or {},
            "warnings": manifest.get("warnings") or [],
        }


def _extract_payload(archive: zipfile.ZipFile, stage_root: str, entries: Iterable[Dict[str, Any]]) -> None:
    for entry in entries:
        name = str(entry.get("path") or "")
        if name == SECRETS_NAME:
            continue
        if not (
            name.startswith("workspace/")
            or name.startswith("config/")
            or name.startswith("user_prompt/")
            or name.startswith("prompt_projects/")
            or name == "browser_state.json"
        ):
            raise AppBackupError(f"备份包含未知数据区域：{name}")
        target = os.path.abspath(os.path.join(stage_root, *name.split("/")))
        stage_abs = os.path.abspath(stage_root)
        if os.path.commonpath([target, stage_abs]) != stage_abs:
            raise AppBackupError(f"备份路径越界：{name}")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with archive.open(name, "r") as source, open(target, "wb") as output:
            shutil.copyfileobj(source, output, length=1024 * 1024)


def _merge_secret_fields(
    stage_config: str,
    current_config: str,
    secret_payload: Dict[str, Any],
) -> None:
    generation_path = os.path.join(stage_config, "generation_config.json")
    current_generation = _read_json(os.path.join(current_config, "generation_config.json"))
    staged_generation = _read_json(generation_path)
    if staged_generation or os.path.isfile(generation_path):
        staged_llm = staged_generation.get("llm") if isinstance(staged_generation.get("llm"), dict) else {}
        current_llm = current_generation.get("llm") if isinstance(current_generation.get("llm"), dict) else {}
        incoming = secret_payload.get("generation_config")
        source = incoming if isinstance(incoming, dict) else current_llm
        for field in _SENSITIVE_FIELDS:
            value = str(source.get(field) or "").strip()
            if value:
                staged_llm[field] = value
        staged_generation["llm"] = staged_llm
        os.makedirs(os.path.dirname(generation_path), exist_ok=True)
        with open(generation_path, "wb") as stream:
            stream.write(_json_bytes(staged_generation))

    models_path = os.path.join(stage_config, "custom_gateway_models.json")
    current_models = _read_json(os.path.join(current_config, "custom_gateway_models.json"))
    staged_models = _read_json(models_path)
    if staged_models or os.path.isfile(models_path):
        current_keys = {
            str(row.get("id") or ""): str(row.get("api_key") or "")
            for row in current_models.get("models") or []
            if isinstance(row, dict)
        }
        incoming_keys = secret_payload.get("custom_models")
        source_keys = incoming_keys if isinstance(incoming_keys, dict) else current_keys
        for row in staged_models.get("models") or []:
            if not isinstance(row, dict):
                continue
            value = str(source_keys.get(str(row.get("id") or "")) or "").strip()
            if value:
                row["api_key"] = value
        os.makedirs(os.path.dirname(models_path), exist_ok=True)
        with open(models_path, "wb") as stream:
            stream.write(_json_bytes(staged_models))

    incoming_configs = secret_payload.get("config_files")
    incoming_configs = incoming_configs if isinstance(incoming_configs, dict) else {}
    for filename, fields in _LEGACY_SECRET_FIELDS.items():
        staged_path = os.path.join(stage_config, filename)
        if not os.path.isfile(staged_path):
            continue
        staged = _read_json(staged_path)
        current = _read_json(os.path.join(current_config, filename))
        incoming = incoming_configs.get(filename)
        source = incoming if isinstance(incoming, dict) else current
        for field in fields:
            value = str(source.get(field) or "").strip()
            if value:
                staged[field] = value
        with open(staged_path, "wb") as stream:
            stream.write(_json_bytes(staged))


def _load_required_json(path: str, label: str) -> Dict[str, Any]:
    try:
        with open(path, "r", encoding="utf-8") as stream:
            data = json.load(stream)
    except Exception as exc:
        raise AppBackupError(f"{label} 无法读取，恢复已停止：{os.path.basename(path)}") from exc
    if not isinstance(data, dict):
        raise AppBackupError(f"{label} 格式不正确，恢复已停止：{os.path.basename(path)}")
    return data


def _validate_data_usability(
    *,
    workspace_root: str,
    config_root: str,
    prompt_projects_root: str,
    selected_categories: Optional[Iterable[str]] = None,
) -> Dict[str, Any]:
    """校验会影响启动和继续创作的结构；异常会触发恢复回滚。"""
    novel_count = 0
    workflow_count = 0
    prompt_project_count = 0
    warnings: List[str] = []
    selected = set(selected_categories) if selected_categories is not None else set(BACKUP_CATEGORY_KEYS)

    novels_root = os.path.join(workspace_root, "novels")
    if "novels" in selected and os.path.isdir(novels_root):
        for name in sorted(os.listdir(novels_root)):
            novel_root = os.path.join(novels_root, name)
            if not os.path.isdir(novel_root):
                continue
            meta_path = os.path.join(novel_root, "meta.json")
            if os.path.isfile(meta_path):
                _load_required_json(meta_path, f"小说“{name}”的项目元数据")
                novel_count += 1
            state_root = os.path.join(novel_root, "_novelState")
            for filename in ("novel_config.json", "chapter_workflow.json", "chapter_workflow_settings.json"):
                candidate = os.path.join(state_root, filename)
                if os.path.isfile(candidate):
                    _load_required_json(candidate, f"小说“{name}”的创作状态")

    workflows_root = os.path.join(workspace_root, "workflows")
    if "workflows" in selected and os.path.isdir(workflows_root):
        for filename in sorted(os.listdir(workflows_root)):
            if not filename.endswith(".json"):
                continue
            _load_required_json(os.path.join(workflows_root, filename), "工作流")
            workflow_count += 1

    for filename in _CONFIG_FILES:
        category = "prompts" if filename == "prompt_project_mapping.json" else "ai_config"
        if category not in selected:
            continue
        candidate = os.path.join(config_root, filename)
        if os.path.isfile(candidate):
            _load_required_json(candidate, "软件配置")

    existing_projects = set()
    if "prompts" in selected and os.path.isdir(prompt_projects_root):
        for name in sorted(os.listdir(prompt_projects_root)):
            project_root = os.path.join(prompt_projects_root, name)
            if not os.path.isdir(project_root):
                continue
            existing_projects.add(name)
            prompt_project_count += 1
            for filename in ("meta.json", "project.json", "manifest.json"):
                candidate = os.path.join(project_root, filename)
                if os.path.isfile(candidate):
                    _load_required_json(candidate, f"提示词工程“{name}”")

    mapping_path = os.path.join(config_root, "prompt_project_mapping.json")
    if "prompts" in selected and os.path.isfile(mapping_path):
        mapping_data = _load_required_json(mapping_path, "提示词工程映射")
        mapping = mapping_data.get("mapping") if isinstance(mapping_data.get("mapping"), dict) else mapping_data
        missing = sorted({
            str(project_id)
            for project_id in mapping.values()
            if str(project_id or "").strip() and str(project_id) not in existing_projects
        })
        if missing:
            warnings.append(
                f"{len(missing)} 个 Agent 绑定的提示词工程不存在，软件将使用默认提示词。"
            )

    return {
        "ready": True,
        "novel_count": novel_count,
        "workflow_count": workflow_count,
        "prompt_project_count": prompt_project_count,
        "warnings": warnings,
    }


def _workspace_files(root: str) -> Iterator[Tuple[str, str]]:
    if not os.path.isdir(root):
        return
    for current, dirs, files in os.walk(root, followlinks=False):
        relative_dir = os.path.relpath(current, root)
        dirs[:] = sorted(
            name for name in dirs
            if not os.path.islink(os.path.join(current, name))
            and not (relative_dir == "." and name == "app_backups")
        )
        for filename in sorted(files):
            source = os.path.join(current, filename)
            if os.path.islink(source):
                continue
            relative = filename if relative_dir == "." else os.path.join(relative_dir, filename)
            yield source, relative.replace(os.sep, "/")


def _install_selected_workspace(
    *,
    workspace_root: str,
    stage_workspace: str,
    rollback_workspace: str,
    selected_categories: Set[str],
    moved_targets: List[Tuple[str, str]],
    installed_targets: List[str],
    progress_callback: ProgressCallback,
) -> None:
    current_files = [
        (source, relative)
        for source, relative in _workspace_files(workspace_root)
        if _category_for_workspace(relative) in selected_categories
    ]
    staged_files = [
        (source, relative)
        for source, relative in _workspace_files(stage_workspace)
        if _category_for_workspace(relative) in selected_categories
    ]
    operation_total = max(1, len(current_files) + len(staged_files))
    completed = 0
    for source, relative in current_files:
        backup_target = os.path.join(rollback_workspace, *relative.split("/"))
        os.makedirs(os.path.dirname(backup_target), exist_ok=True)
        shutil.move(source, backup_target)
        moved_targets.append((backup_target, source))
        completed += 1
        _progress(
            progress_callback,
            74 + round(completed / operation_total * 16),
            "正在替换所选系统数据",
        )
    for source, relative in staged_files:
        target = os.path.join(workspace_root, *relative.split("/"))
        os.makedirs(os.path.dirname(target), exist_ok=True)
        if os.path.exists(target):
            raise AppBackupError(f"恢复目标路径冲突：{relative}")
        shutil.move(source, target)
        installed_targets.append(target)
        completed += 1
        _progress(
            progress_callback,
            74 + round(completed / operation_total * 16),
            "正在写入所选系统数据",
        )


def _remove_empty_directories(root: str) -> None:
    if not os.path.isdir(root):
        return
    for current, _dirs, _files in os.walk(root, topdown=False):
        if os.path.abspath(current) == os.path.abspath(root):
            continue
        if os.path.basename(current) == "app_backups":
            continue
        try:
            os.rmdir(current)
        except OSError:
            pass


def restore_backup_archive(
    path: str,
    *,
    workspace_root: str,
    writable_root: Optional[str] = None,
    password: str = "",
    progress_callback: ProgressCallback = None,
) -> Dict[str, Any]:
    writable = writable_root or get_writable_root()
    _progress(progress_callback, 1, "正在读取迁移包")
    inspection = inspect_backup_archive(
        path,
        password=password,
        progress_callback=lambda value, stage: _progress(
            progress_callback,
            1 + round(value * 0.17),
            stage,
        ),
    )
    if inspection["secrets_included"] and not inspection["password_verified"]:
        raise AppBackupPasswordError("该备份包含 API 密钥，请输入正确的备份密码")
    uncompressed_bytes = int((inspection.get("summary") or {}).get("uncompressed_bytes") or 0)
    archive_bytes = os.path.getsize(path)
    workspace_free = shutil.disk_usage(workspace_root).free
    temp_free = shutil.disk_usage(tempfile.gettempdir()).free
    if workspace_free < max(64 * 1024 * 1024, uncompressed_bytes + archive_bytes):
        raise AppBackupError("工作区磁盘空间不足，恢复尚未开始")
    if temp_free < max(64 * 1024 * 1024, uncompressed_bytes * 2):
        raise AppBackupError("系统临时目录空间不足，恢复尚未开始")

    backup_dir = os.path.join(workspace_root, "app_backups")
    os.makedirs(backup_dir, exist_ok=True)
    protective_path = os.path.join(backup_dir, f"before_restore_{_stamp()}{ARCHIVE_SUFFIX}")
    # 保护备份始终尝试打包当前机器上的 API 密钥，避免恢复无密钥备份后
    # 无法用保护包完整回退到恢复前状态。
    protective_password = str(password or "").strip()
    generated_protective_password = False
    if len(protective_password) < MIN_SECRET_PASSWORD_LENGTH:
        protective_password = secrets.token_urlsafe(18)
        generated_protective_password = True
    _progress(progress_callback, 20, "正在创建当前数据的保护备份")
    protective_manifest = create_backup_archive(
        protective_path,
        workspace_root=workspace_root,
        writable_root=writable,
        include_history=True,
        include_secrets=True,
        password=protective_password,
        progress_callback=lambda value, stage: _progress(
            progress_callback,
            20 + round(value * 0.24),
            f"保护备份：{stage}",
        ),
    )
    protective_password_file = ""
    if protective_manifest.get("secrets_included") and generated_protective_password:
        protective_password_file = f"{protective_path}.password"
        with open(protective_password_file, "w", encoding="utf-8") as stream:
            stream.write(protective_password)
        try:
            os.chmod(protective_password_file, 0o600)
        except OSError:
            pass

    stage_root = tempfile.mkdtemp(prefix="wink_restore_stage_")
    rollback_root = tempfile.mkdtemp(prefix="wink_restore_rollback_")
    moved_targets: List[Tuple[str, str]] = []
    installed_targets: List[str] = []
    browser_state: Dict[str, str] = {}
    readiness: Dict[str, Any] = {}
    try:
        with zipfile.ZipFile(path, "r") as archive:
            manifest = _validate_archive_layout(archive)
            entries = manifest.get("entries") or []
            entry_total = max(1, len(entries))
            for index, entry in enumerate(entries, start=1):
                _extract_payload(archive, stage_root, [entry])
                _progress(
                    progress_callback,
                    45 + round(index / entry_total * 20),
                    "正在解压所选数据",
                )
            secret_payload: Dict[str, Any] = {}
            if manifest.get("secrets_included"):
                secret_payload = _decrypt_secrets(archive.read(SECRETS_NAME), password)

        stage_config = os.path.join(stage_root, "config")
        current_config = os.path.join(writable, "config")
        _merge_secret_fields(stage_config, current_config, secret_payload)
        browser_state_path = os.path.join(stage_root, "browser_state.json")
        if os.path.isfile(browser_state_path):
            browser_state = _normalize_browser_state(_read_json(browser_state_path))

        selected_raw = manifest.get("selected_categories")
        legacy_full_restore = not isinstance(selected_raw, list)
        selected = _normalize_selected_categories(
            selected_raw if isinstance(selected_raw, list) else None,
            include_history=bool(manifest.get("include_history")),
            include_secrets=bool(manifest.get("secrets_included")),
        )
        _progress(progress_callback, 68, "正在检查恢复后的项目结构")
        readiness = _validate_data_usability(
            workspace_root=os.path.join(stage_root, "workspace"),
            config_root=stage_config,
            prompt_projects_root=os.path.join(stage_root, "prompt_projects"),
            selected_categories=selected,
        )

        with _LOCK:
            # workspace 是完整状态恢复；保留 app_backups 中的导入前保护包。
            os.makedirs(workspace_root, exist_ok=True)
            stage_workspace = os.path.join(stage_root, "workspace")
            rollback_workspace = os.path.join(rollback_root, "workspace")
            os.makedirs(rollback_workspace, exist_ok=True)
            if legacy_full_restore:
                for name in list(os.listdir(workspace_root)):
                    if name == "app_backups":
                        continue
                    source = os.path.join(workspace_root, name)
                    backup_target = os.path.join(rollback_workspace, name)
                    shutil.move(source, backup_target)
                    moved_targets.append((backup_target, source))
                if os.path.isdir(stage_workspace):
                    for name in os.listdir(stage_workspace):
                        target = os.path.join(workspace_root, name)
                        shutil.move(os.path.join(stage_workspace, name), target)
                        installed_targets.append(target)
            else:
                _install_selected_workspace(
                    workspace_root=workspace_root,
                    stage_workspace=stage_workspace,
                    rollback_workspace=rollback_workspace,
                    selected_categories=selected,
                    moved_targets=moved_targets,
                    installed_targets=installed_targets,
                    progress_callback=progress_callback,
                )
                _remove_empty_directories(workspace_root)

            # 只替换备份清单声明的用户配置文件，不碰其他程序配置。
            rollback_config = os.path.join(rollback_root, "config")
            os.makedirs(rollback_config, exist_ok=True)
            for filename in manifest.get("config_files") or []:
                if filename not in _CONFIG_FILES:
                    raise AppBackupError(f"不允许恢复未知配置文件：{filename}")
                target = os.path.join(current_config, filename)
                if os.path.exists(target):
                    backup_target = os.path.join(rollback_config, filename)
                    os.makedirs(os.path.dirname(backup_target), exist_ok=True)
                    shutil.move(target, backup_target)
                    moved_targets.append((backup_target, target))
                staged = os.path.join(stage_config, filename)
                if os.path.isfile(staged):
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    shutil.move(staged, target)
                    installed_targets.append(target)

            prompt_target = os.path.join(writable, "user_prompt")
            if manifest.get("user_prompt_included"):
                rollback_prompt = os.path.join(rollback_root, "user_prompt")
                if os.path.exists(prompt_target):
                    shutil.move(prompt_target, rollback_prompt)
                    moved_targets.append((rollback_prompt, prompt_target))
                staged_prompt = os.path.join(stage_root, "user_prompt")
                if os.path.isdir(staged_prompt):
                    shutil.move(staged_prompt, prompt_target)
                    installed_targets.append(prompt_target)
                else:
                    os.makedirs(prompt_target, exist_ok=True)
                    installed_targets.append(prompt_target)

            prompt_projects_target = os.path.join(writable, "prompt_projects")
            if manifest.get("prompt_projects_included"):
                rollback_projects = os.path.join(rollback_root, "prompt_projects")
                if os.path.exists(prompt_projects_target):
                    shutil.move(prompt_projects_target, rollback_projects)
                    moved_targets.append((rollback_projects, prompt_projects_target))
                staged_projects = os.path.join(stage_root, "prompt_projects")
                if os.path.isdir(staged_projects):
                    shutil.move(staged_projects, prompt_projects_target)
                    installed_targets.append(prompt_projects_target)
                else:
                    os.makedirs(prompt_projects_target, exist_ok=True)
                    installed_targets.append(prompt_projects_target)

            installed_readiness = _validate_data_usability(
                workspace_root=workspace_root,
                config_root=current_config,
                prompt_projects_root=prompt_projects_target,
                selected_categories=selected,
            )
            readiness["ready"] = bool(installed_readiness.get("ready"))
            readiness["warnings"] = list({
                *(readiness.get("warnings") or []),
                *(installed_readiness.get("warnings") or []),
            })
            _progress(progress_callback, 96, "正在进行恢复后的可用性复检")
    except Exception:
        for target in reversed(installed_targets):
            try:
                if os.path.isdir(target):
                    shutil.rmtree(target)
                elif os.path.exists(target):
                    os.remove(target)
            except OSError:
                pass
        for backup_source, original_target in reversed(moved_targets):
            if os.path.exists(backup_source):
                os.makedirs(os.path.dirname(original_target), exist_ok=True)
                shutil.move(backup_source, original_target)
        _remove_empty_directories(workspace_root)
        raise
    finally:
        shutil.rmtree(stage_root, ignore_errors=True)
        shutil.rmtree(rollback_root, ignore_errors=True)

    _progress(progress_callback, 100, "恢复完成，可用性复检通过")
    restore_warnings = [
        *(inspection.get("warnings") or []),
        *(readiness.get("warnings") or []),
    ]
    if protective_password_file:
        restore_warnings.append(
            "已生成恢复前保护备份，并写入同名 .password 文件用于解密其中的 API 密钥；请妥善保管。"
        )
    return {
        "ok": True,
        "restored_at": _now_iso(),
        "protective_backup": protective_path,
        "protective_backup_password_file": protective_password_file,
        "restart_required": True,
        "summary": inspection.get("summary") or {},
        "secrets_restored": bool(inspection["secrets_included"]),
        "browser_state_included": bool(inspection.get("browser_state_included")),
        "browser_state": browser_state,
        "readiness": readiness,
        "warnings": restore_warnings,
        "selected_categories": sorted(selected),
    }


def backup_status(*, workspace_root: str, writable_root: Optional[str] = None) -> Dict[str, Any]:
    writable = writable_root or get_writable_root()
    total = 0
    file_count = 0
    for source, _ in _iter_tree_files(workspace_root, archive_prefix="workspace", include_history=True):
        try:
            total += os.path.getsize(source)
            file_count += 1
        except OSError:
            continue
    prompt_root = os.path.join(writable, "user_prompt")
    for tree_root, prefix in (
        (prompt_root, "user_prompt"),
        (os.path.join(writable, "prompt_projects"), "prompt_projects"),
    ):
        for source, _ in _iter_tree_files(tree_root, archive_prefix=prefix, include_history=True):
            try:
                total += os.path.getsize(source)
                file_count += 1
            except OSError:
                continue
    for filename in _CONFIG_FILES:
        source = os.path.join(writable, "config", filename)
        try:
            if os.path.isfile(source):
                total += os.path.getsize(source)
                file_count += 1
        except OSError:
            continue
    return {
        "format": FORMAT,
        "schema_version": SCHEMA_VERSION,
        "novel_count": _count_novels(workspace_root),
        "file_count": file_count,
        "estimated_bytes": total,
        "supports_encrypted_secrets": True,
        "minimum_password_length": MIN_SECRET_PASSWORD_LENGTH,
        "categories": [
            {"key": key, **meta}
            for key, meta in _CATEGORY_META.items()
        ],
        "restore_guarantees": {
            "archive_hash_check": True,
            "structure_check": True,
            "automatic_rollback": True,
            "protective_backup": True,
            "browser_state": True,
            "restart_required": True,
        },
    }
