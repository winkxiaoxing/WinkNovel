"""
FastAPI 后端服务入口
"""

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, FileResponse, Response, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from typing import Dict, Any, List, Optional, Tuple
import base64
import errno
import json
import json5
import hashlib
import logging
import os
import re
import secrets
import asyncio
import sys
import tempfile
import threading
import time
from datetime import datetime
from functools import wraps
from json_repair import repair_json
from urllib.parse import quote, unquote

logger = logging.getLogger(__name__)

from backend.novel_manager import (
    NovelManager,
    WORKSPACE_ROOT,
)
from backend.task_runner import (
    TaskRunner,
    get_logs,
    is_running,
    get_generation_status,
    is_test_running,
    has_any_active_generation,
    has_workspace_exclusive_operation,
    get_continue_prepare_job,
    is_continue_prepare_running,
    try_acquire_continue_prepare,
    request_cancel_continue_prepare,
    is_continue_prepare_cancel_requested,
    release_continue_prepare,
    release_workspace_operation,
    try_acquire_workspace_operation,
)
from backend.workspace_maintenance import cleanup_workspace, workspace_maintenance_report
from core.deepseek_router import DeepSeekRouterClient
from core.agent_client import reset_client_cache
from core.llm_user_errors import format_llm_exception_message, format_agent_pipeline_error
from utils.llm_direct_messages import (
    build_direct_llm_messages,
    split_payload_for_direct,
    json_context,
    build_continue_outline_messages,
)
from core.llm_registry import (
    load_agent_model_map,
    save_agent_model_map,
    sanitize_novel_llm_section,
    validate_continue_agent_model_bindings,
    CONTINUE_AGENT_SCHEMA,
    CONTINUE_REQUIRED_AGENT_KEYS,
    continue_agents_fully_configured,
    book_agents_fully_configured,
    build_continue_agent_override,
    normalize_continue_agent_models,
    is_continue_novel_dir,
)
from core.gateway_catalog import get_gateway_info_payload
from core.custom_gateway.models import (
    add_custom_model,
    list_custom_models_payload,
    remove_custom_model,
    test_custom_model,
    update_custom_model,
)
from utils.config_loader import load_config
from utils.agent_trace import append_agent_trace, find_agent_trace_by_id, hydrate_agent_trace
from utils.agent_injection_io import save_continue_llm_injection
from utils.atomic_io import JsonDataCorruptionError, atomic_write_json, atomic_write_text

app = FastAPI(title="WinkNovel API", version="1.0.0")
# WinkNovel is a local-first application. Allow localhost web UI while
# preventing arbitrary Internet pages from mutating workflow-pet assets.
_LOCAL_CORS_ORIGINS = [
    "http://127.0.0.1:8000",
    "http://localhost:8000",
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_LOCAL_CORS_ORIGINS,
    allow_origin_regex=r"^https?://(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "Content-Disposition",
        "X-Export-Chapter-Count",
        "X-Backup-File-Count",
        "X-Backup-Secrets",
        "X-Request-ID",
    ],
)

_VALIDATION_FIELD_LABELS = {
    "novel_name": "小说名称",
    "project_name": "项目名称",
    "chapter_number": "章节号",
    "chapter_num": "章节号",
    "draft_id": "草案",
    "template_id": "模板",
    "message": "消息内容",
    "name": "名称",
    "title": "标题",
    "status": "状态",
}

_HTTP_DETAIL_REPLACEMENTS = {
    "missing trace_id": "缺少追踪记录编号",
    "trace not found": "追踪记录不存在或已删除",
    "draft session 不存在": "草案会话不存在或已删除",
}


def _sanitize_http_detail(detail: Any, status_code: int) -> Any:
    if isinstance(detail, dict):
        normalized = dict(detail)
        if isinstance(normalized.get("message"), str):
            normalized["message"] = _sanitize_http_detail(normalized["message"], status_code)
        return normalized
    if not isinstance(detail, str):
        return detail
    text = detail.strip()
    if not text:
        return "操作未完成，请稍后重试"
    if text in _HTTP_DETAIL_REPLACEMENTS:
        return _HTTP_DETAIL_REPLACEMENTS[text]
    text = (
        text.replace("draft_id", "草案信息")
        .replace("template_id", "模板编号")
        .replace("chapter_num", "章节号")
        .replace("vol_key", "卷编号")
        .replace("block_index", "剧情块序号")
        .replace("entity_id", "实体编号")
        .replace("lifecycle_status", "生命周期状态")
    )
    technical = bool(re.search(
        r"(traceback|exception|error code:|\[errno|winerror|/home/|/users/|"
        r"[a-z]:\\\\|\.py[:\",]|<html|requests\.|openai\.)",
        text,
        flags=re.IGNORECASE,
    ))
    if technical:
        if status_code >= 500:
            return "服务暂时无法完成操作，请稍后重试"
        if status_code == 404:
            return "请求的内容不存在或已被删除"
        return "请求内容无法处理，请检查输入后重试"
    if text.isascii() and len(text) > 0:
        if status_code == 404:
            return "请求的内容不存在或已被删除"
        if status_code >= 500:
            return "服务暂时无法完成操作，请稍后重试"
        return "请求参数不正确，请检查后重试"
    return text


def _http_error_metadata(detail: Any, status_code: int, request_id: str = "") -> Dict[str, Any]:
    """在保留旧 detail 的同时提供稳定错误码，供前端停止依赖文案猜测。"""
    source = detail if isinstance(detail, dict) else {}
    raw_message = source.get("message") if isinstance(source.get("message"), str) else detail
    message = str(raw_message or "").strip()
    lower = message.lower()
    code = str(source.get("code") or "").strip()
    user_action = str(source.get("user_action") or source.get("userAction") or "").strip()
    action_message = str(
        source.get("action_message")
        or source.get("next_action")
        or source.get("recovery")
        or ""
    ).strip()
    retryable = source.get("retryable")

    if not code:
        if any(token in lower for token in (
            "绑定模型当前不可用",
            "模型已不在网关",
            "模型无效",
            "model_not_found",
            "no available channel",
        )):
            code, user_action, retryable = "model_unavailable", "open_ai_config", False
        elif any(token in lower for token in (
            "余额或预扣额度不足",
            "余额不足",
            "额度不足",
            "额度已用尽",
            "insufficient quota",
            "insufficient_user_quota",
        )):
            code, user_action, retryable = "llm_quota_exhausted", "open_ai_config", False
        elif any(token in lower for token in (
            "api 凭据",
            "api 鉴权",
            "api key 无效",
            "api key 已过期",
            "invalid api key",
            "invalid key",
            "invalid token",
        )):
            code, user_action, retryable = "llm_credentials_rejected", "open_ai_config", False
        elif any(token in lower for token in (
            "未配置 api key",
            "尚未绑定模型",
            "未绑定模型",
        )):
            code, user_action, retryable = "llm_not_configured", "open_ai_config", False

    if not code:
        code = {
            400: "invalid_request",
            401: "authentication_failed",
            403: "permission_denied",
            404: "not_found",
            409: "conflict",
            422: "validation_error",
            429: "rate_limited",
        }.get(status_code, "server_error" if status_code >= 500 else "api_error")
    if retryable is None:
        retryable = status_code == 429 or status_code >= 500
    if not user_action and retryable:
        user_action = "retry"

    return {
        "code": code,
        "message": message,
        "user_action": user_action,
        "action_message": action_message,
        "retryable": bool(retryable),
        "request_id": str(request_id or "").strip(),
    }


def _local_storage_error_detail(exc: Any) -> Optional[Dict[str, Any]]:
    """把本地工作区故障转换为可恢复的用户提示，其他异常交回通用处理。"""
    if isinstance(exc, JsonDataCorruptionError):
        return {
            "code": "local_data_corrupt",
            "message": "检测到本地数据文件损坏，系统已停止本次操作以保护现有数据",
            "action_message": "请从备份恢复对应数据后重新打开项目",
            "user_action": "restore_backup",
            "retryable": False,
        }
    text = str(exc or "").lower()
    error_number = exc.errno if isinstance(exc, OSError) else None
    windows_error = getattr(exc, "winerror", None) if isinstance(exc, OSError) else None
    if (
        error_number in {errno.ENOSPC, getattr(errno, "EDQUOT", -1)}
        or windows_error in {39, 112}
        or "[errno 28]" in text
        or "[winerror 112]" in text
        or "no space left on device" in text
        or "not enough space on the disk" in text
        or "disk quota exceeded" in text
    ):
        return {
            "code": "workspace_disk_full",
            "message": "本地磁盘空间不足，本次修改未能保存",
            "action_message": "请释放磁盘空间后重试",
            "user_action": "retry",
            "retryable": True,
        }
    if (
        error_number in {errno.EACCES, errno.EPERM, getattr(errno, "EROFS", -1)}
        or windows_error in {5, 19}
        or "[errno 13]" in text
        or "[errno 30]" in text
        or "[winerror 5]" in text
        or "[winerror 19]" in text
        or "read-only file system" in text
    ):
        return {
            "code": "workspace_not_writable",
            "message": "当前工作区不可写，本次修改未能保存",
            "action_message": "请检查项目目录权限或只读状态后重试",
            "user_action": "retry",
            "retryable": True,
        }
    if "json 数据损坏且无可用恢复副本" in text:
        return {
            "code": "local_data_corrupt",
            "message": "检测到本地数据文件损坏，系统已停止本次操作以保护现有数据",
            "action_message": "请从备份恢复对应数据后重新打开项目",
            "user_action": "restore_backup",
            "retryable": False,
        }
    return None


@app.exception_handler(HTTPException)
async def http_error_handler(request: Request, exc: HTTPException):
    local_detail = _local_storage_error_detail(exc.detail)
    detail = local_detail or _sanitize_http_detail(exc.detail, exc.status_code)
    status_code = (
        507
        if isinstance(local_detail, dict) and local_detail.get("code") == "workspace_disk_full"
        else exc.status_code
    )
    request_id = str(getattr(request.state, "request_id", "") or "").strip()
    return JSONResponse(
        status_code=status_code,
        content={
            "detail": detail,
            "error": _http_error_metadata(detail, status_code, request_id),
        },
        headers=exc.headers,
    )


@app.exception_handler(RequestValidationError)
async def request_validation_error_handler(request: Request, exc: RequestValidationError):
    messages: List[str] = []
    for item in exc.errors()[:4]:
        loc = item.get("loc") if isinstance(item, dict) else []
        raw_field = str(loc[-1] if isinstance(loc, (list, tuple)) and loc else "输入内容")
        field = _VALIDATION_FIELD_LABELS.get(raw_field, raw_field)
        raw_message = str(item.get("msg") or "格式不正确")
        lower_message = raw_message.lower()
        if raw_message == "Field required":
            message = "不能为空"
        elif "valid integer" in lower_message:
            message = "必须为整数"
        elif "valid number" in lower_message or "valid float" in lower_message:
            message = "必须为数字"
        elif "valid string" in lower_message:
            message = "必须为文本"
        elif "valid list" in lower_message or "valid array" in lower_message:
            message = "必须为列表"
        elif "valid dictionary" in lower_message or "valid object" in lower_message:
            message = "格式不正确"
        else:
            message = raw_message
        messages.append(f"{field}：{message}")
    detail = "请检查输入内容" + (f"：{'；'.join(messages)}" if messages else "")
    request_id = str(getattr(request.state, "request_id", "") or "").strip()
    return JSONResponse(
        status_code=422,
        content={
            "detail": detail,
            "error": _http_error_metadata(detail, 422, request_id),
        },
    )


@app.exception_handler(Exception)
async def unhandled_error_handler(request: Request, exc: Exception):
    request_id = str(getattr(request.state, "request_id", "") or "").strip()
    logger.exception("Unhandled API error request_id=%s", request_id, exc_info=exc)
    detail = _local_storage_error_detail(exc) or "服务暂时无法完成操作，请稍后重试"
    status_code = 507 if isinstance(detail, dict) and detail.get("code") == "workspace_disk_full" else 500
    return JSONResponse(
        status_code=status_code,
        content={
            "detail": detail,
            "error": _http_error_metadata(detail, status_code, request_id),
        },
    )


@app.middleware("http")
async def protect_workflow_pet_origin(request: Request, call_next):
    request_id = str(request.headers.get("x-request-id") or "").strip() or secrets.token_hex(8)
    request.state.request_id = request_id
    origin = str(request.headers.get("origin") or "")
    protected = request.url.path.startswith("/api/workflow-pet")
    local_origin = bool(re.fullmatch(r"https?://(?:127\.0\.0\.1|localhost)(?::\d{1,5})?", origin))
    novel_match = re.match(r"^/api/novels/([^/]+)(?:/|$)", request.url.path)
    novel_name = unquote(novel_match.group(1)) if novel_match else ""
    method_mutates = request.method.upper() not in {"GET", "HEAD", "OPTIONS"}
    read_only_post = request.url.path.endswith("/export/chapters")
    continue_prepare_busy = bool(
        novel_name
        and method_mutates
        and not read_only_post
        and is_continue_prepare_running(novel_name)
    )
    # Requests without Origin are native/local clients; browser requests from
    # the trusted localhost UI are handled by CORSMiddleware. An arbitrary web
    # page must be rejected here, because absence of ACAO alone does not stop a
    # CSRF-capable simple POST from reaching the route.
    if continue_prepare_busy:
        active = get_continue_prepare_job(novel_name) or {}
        task_kind = str(active.get("kind") or "续写准备任务")
        detail = f"「{task_kind}」运行期间不能修改该书，请先取消或等待完成"
        response = JSONResponse(
            status_code=409,
            content={
                "detail": detail,
                "error": _http_error_metadata(detail, 409, request_id),
            },
        )
    elif protected and origin and not local_origin:
        response = Response(status_code=403, content="Workflow pet origin rejected")
    else:
        response = await call_next(request)
    response.headers["X-Request-ID"] = request_id
    return response

nm = NovelManager()
runner = TaskRunner(nm)


class WorkspaceCleanupRequest(BaseModel):
    categories: Optional[List[str]] = None
    dry_run: bool = True
    confirm: bool = False


class AppBackupExportRequest(BaseModel):
    include_history: bool = True
    include_secrets: bool = False
    password: str = ""
    browser_state: Dict[str, str] = Field(default_factory=dict)
    selected_categories: Optional[List[str]] = None


_MAX_BACKUP_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024
_BACKUP_JOB_TTL_SECONDS = 6 * 60 * 60
_backup_jobs: Dict[str, Dict[str, Any]] = {}
_backup_jobs_lock = threading.RLock()


def _cleanup_backup_jobs() -> None:
    cutoff = time.time() - _BACKUP_JOB_TTL_SECONDS
    stale_paths: List[str] = []
    with _backup_jobs_lock:
        stale_ids = [
            job_id
            for job_id, job in _backup_jobs.items()
            if job.get("status") != "running" and float(job.get("updated_at") or 0) < cutoff
        ]
        for job_id in stale_ids:
            path = str((_backup_jobs.pop(job_id, {}) or {}).get("_path") or "")
            if path:
                stale_paths.append(path)
    for path in stale_paths:
        try:
            os.remove(path)
        except OSError:
            pass


def _has_running_backup_job() -> bool:
    with _backup_jobs_lock:
        return any(job.get("status") == "running" for job in _backup_jobs.values())


def _create_backup_job(kind: str, *, stage: str) -> str:
    _cleanup_backup_jobs()
    job_id = secrets.token_urlsafe(18)
    now = time.time()
    with _backup_jobs_lock:
        _backup_jobs[job_id] = {
            "id": job_id,
            "kind": kind,
            "status": "running",
            "progress": 0,
            "stage": stage,
            "created_at": now,
            "updated_at": now,
            "result": None,
            "error": "",
        }
    return job_id


def _update_backup_job(job_id: str, **updates: Any) -> None:
    with _backup_jobs_lock:
        job = _backup_jobs.get(job_id)
        if not job:
            return
        job.update(updates)
        job["updated_at"] = time.time()


def _public_backup_job(job_id: str) -> Dict[str, Any]:
    _cleanup_backup_jobs()
    with _backup_jobs_lock:
        job = _backup_jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="备份任务不存在或已过期")
        return {
            key: job.get(key)
            for key in ("id", "kind", "status", "progress", "stage", "result", "error")
        }


def _backup_job_error(job_id: str, exc: Exception) -> None:
    from backend.app_backup import AppBackupError

    if isinstance(exc, AppBackupError):
        message = str(exc)
    else:
        logger.exception("data backup job failed", exc_info=exc)
        message = "任务执行失败，请重试；现有数据未被修改"
    _update_backup_job(job_id, status="failed", error=message, stage="任务失败")


def _backup_password_from_request(request: Request) -> str:
    encoded = str(request.headers.get("x-wink-backup-password-b64") or "").strip()
    if not encoded:
        return ""
    try:
        return base64.b64decode(encoded, validate=True).decode("utf-8")
    except Exception as exc:
        raise HTTPException(status_code=400, detail="备份密码编码无效") from exc


async def _receive_backup_archive(request: Request) -> str:
    fd, path = tempfile.mkstemp(prefix="wink_backup_upload_", suffix=".wnbackup")
    size = 0
    try:
        with os.fdopen(fd, "wb") as stream:
            async for chunk in request.stream():
                if not chunk:
                    continue
                size += len(chunk)
                if size > _MAX_BACKUP_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="备份文件过大")
                stream.write(chunk)
        if size <= 0:
            raise HTTPException(status_code=400, detail="请选择备份文件")
        return path
    except Exception:
        try:
            os.remove(path)
        except OSError:
            pass
        raise


@app.get("/api/workspace/maintenance")
def get_workspace_maintenance():
    """按需统计本机 workspace；不会自动扫描或删除用户数据。"""
    return workspace_maintenance_report(WORKSPACE_ROOT)


@app.post("/api/workspace/maintenance/cleanup")
def run_workspace_maintenance(req: WorkspaceCleanupRequest):
    """预览或显式确认清理缓存/历史快照，正文与当前状态永不进入候选集。"""
    operation = "workspace_cleanup"
    acquired = False
    if not req.dry_run:
        acquired = try_acquire_workspace_operation(operation)
        if not acquired:
            raise HTTPException(status_code=409, detail="正在生成、备份、恢复或清理，请稍后再试")
    try:
        return cleanup_workspace(
            WORKSPACE_ROOT,
            categories=req.categories,
            dry_run=req.dry_run,
            confirm=req.confirm,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        if acquired:
            release_workspace_operation(operation)


@app.get("/api/data-backup/status")
def get_app_backup_status():
    from backend.app_backup import backup_status

    return {
        **backup_status(workspace_root=WORKSPACE_ROOT),
        "busy": (
            has_any_active_generation()
            or has_workspace_exclusive_operation()
            or _has_running_backup_job()
        ),
    }


def _run_export_backup_job(job_id: str, body: AppBackupExportRequest) -> None:
    path = ""
    try:
        from backend.app_backup import ARCHIVE_SUFFIX, create_backup_archive

        fd, path = tempfile.mkstemp(prefix="winknovel_backup_job_", suffix=ARCHIVE_SUFFIX)
        os.close(fd)
        _update_backup_job(job_id, _path=path)
        manifest = create_backup_archive(
            path,
            workspace_root=WORKSPACE_ROOT,
            include_history=body.include_history,
            include_secrets=body.include_secrets,
            password=body.password,
            browser_state=body.browser_state,
            selected_categories=body.selected_categories,
            progress_callback=lambda value, stage: _update_backup_job(
                job_id,
                progress=min(94, round(value * 0.94)),
                stage=stage,
            ),
        )
        filename = f"WinkNovel_Backup_{datetime.now().strftime('%Y%m%d_%H%M%S')}{ARCHIVE_SUFFIX}"
        _update_backup_job(
            job_id,
            status="done",
            progress=95,
            stage="备份已生成，等待下载",
            result={
                "filename": filename,
                "file_count": int((manifest.get("summary") or {}).get("file_count") or 0),
                "secrets_included": bool(manifest.get("secrets_included")),
                "selected_categories": manifest.get("selected_categories") or [],
            },
        )
    except Exception as exc:
        if path:
            try:
                os.remove(path)
            except OSError:
                pass
        _backup_job_error(job_id, exc)
    finally:
        release_workspace_operation("backup_export")


@app.post("/api/data-backup/export/start")
def start_app_backup_export(body: AppBackupExportRequest):
    if _has_running_backup_job():
        raise HTTPException(status_code=409, detail="已有备份或恢复任务正在执行")
    if not try_acquire_workspace_operation("backup_export"):
        raise HTTPException(status_code=409, detail="正在生成、备份、恢复或清理，请稍后再创建备份")
    job_id = ""
    try:
        job_id = _create_backup_job("export", stage="正在准备备份")
        threading.Thread(
            target=_run_export_backup_job,
            args=(job_id, body),
            daemon=True,
            name=f"backup-export-{job_id[:8]}",
        ).start()
    except Exception as exc:
        if job_id:
            _backup_job_error(job_id, exc)
        release_workspace_operation("backup_export")
        raise
    return {"job_id": job_id}


@app.get("/api/data-backup/jobs/{job_id}")
def get_app_backup_job(job_id: str):
    return _public_backup_job(job_id)


def _delete_export_job_file(job_id: str, path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass
    _update_backup_job(job_id, _path="", progress=100, stage="备份下载完成")


@app.get("/api/data-backup/export/{job_id}/download")
def download_app_backup(job_id: str):
    with _backup_jobs_lock:
        job = _backup_jobs.get(job_id)
        if not job or job.get("kind") != "export":
            raise HTTPException(status_code=404, detail="备份下载任务不存在")
        if job.get("status") != "done":
            raise HTTPException(status_code=409, detail="备份文件尚未生成完成")
        path = str(job.get("_path") or "")
        result = job.get("result") if isinstance(job.get("result"), dict) else {}
    if not path or not os.path.isfile(path):
        raise HTTPException(status_code=410, detail="备份文件已下载或已过期")
    return FileResponse(
        path,
        media_type="application/zip",
        filename=str(result.get("filename") or "WinkNovel_Backup.wnbackup"),
        headers={
            "X-Backup-File-Count": str(result.get("file_count") or 0),
            "X-Backup-Secrets": "1" if result.get("secrets_included") else "0",
        },
        background=BackgroundTask(lambda: _delete_export_job_file(job_id, path)),
    )


@app.post("/api/data-backup/export")
def export_app_backup(body: AppBackupExportRequest):
    from backend.app_backup import (
        ARCHIVE_SUFFIX,
        AppBackupError,
        create_backup_archive,
    )

    if _has_running_backup_job():
        raise HTTPException(status_code=409, detail="已有备份或恢复任务正在执行")
    if not try_acquire_workspace_operation("backup_export"):
        raise HTTPException(status_code=409, detail="正在生成、备份、恢复或清理，请稍后再创建备份")
    path = ""
    try:
        fd, path = tempfile.mkstemp(prefix="winknovel_backup_", suffix=ARCHIVE_SUFFIX)
        os.close(fd)
        manifest = create_backup_archive(
            path,
            workspace_root=WORKSPACE_ROOT,
            include_history=body.include_history,
            include_secrets=body.include_secrets,
            password=body.password,
            browser_state=body.browser_state,
            selected_categories=body.selected_categories,
        )
    except AppBackupError as exc:
        try:
            os.remove(path)
        except OSError:
            pass
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception:
        if path:
            try:
                os.remove(path)
            except OSError:
                pass
        raise
    finally:
        release_workspace_operation("backup_export")
    filename = f"WinkNovel_Backup_{datetime.now().strftime('%Y%m%d_%H%M%S')}{ARCHIVE_SUFFIX}"
    return FileResponse(
        path,
        media_type="application/zip",
        filename=filename,
        headers={
            "X-Backup-File-Count": str((manifest.get("summary") or {}).get("file_count") or 0),
            "X-Backup-Secrets": "1" if manifest.get("secrets_included") else "0",
        },
        background=BackgroundTask(lambda: os.path.exists(path) and os.remove(path)),
    )


@app.post("/api/data-backup/inspect")
async def inspect_app_backup(request: Request):
    from backend.app_backup import AppBackupError, inspect_backup_archive

    path = await _receive_backup_archive(request)
    try:
        password = _backup_password_from_request(request)
        return await asyncio.to_thread(inspect_backup_archive, path, password=password)
    except AppBackupError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        try:
            os.remove(path)
        except OSError:
            pass


def _run_restore_backup_job(job_id: str, path: str, password: str) -> None:
    try:
        from backend.app_backup import restore_backup_archive

        result = restore_backup_archive(
            path,
            workspace_root=WORKSPACE_ROOT,
            password=password,
            progress_callback=lambda value, stage: _update_backup_job(
                job_id,
                progress=value,
                stage=stage,
            ),
        )
        _update_backup_job(
            job_id,
            status="done",
            progress=100,
            stage="恢复完成，可用性复检通过",
            result=result,
        )
    except Exception as exc:
        _backup_job_error(job_id, exc)
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
        _update_backup_job(job_id, _path="")
        release_workspace_operation("backup_restore")


@app.post("/api/data-backup/restore/start")
async def start_app_backup_restore(request: Request):
    if _has_running_backup_job():
        raise HTTPException(status_code=409, detail="已有备份或恢复任务正在执行")
    password = _backup_password_from_request(request)
    path = await _receive_backup_archive(request)
    if not try_acquire_workspace_operation("backup_restore"):
        try:
            os.remove(path)
        except OSError:
            pass
        raise HTTPException(status_code=409, detail="正在生成、备份、恢复或清理，请稍后再恢复备份")
    job_id = ""
    try:
        job_id = _create_backup_job("restore", stage="备份文件已上传，准备恢复")
        _update_backup_job(job_id, _path=path)
        threading.Thread(
            target=_run_restore_backup_job,
            args=(job_id, path, password),
            daemon=True,
            name=f"backup-restore-{job_id[:8]}",
        ).start()
    except Exception as exc:
        if job_id:
            _backup_job_error(job_id, exc)
        release_workspace_operation("backup_restore")
        try:
            os.remove(path)
        except OSError:
            pass
        raise
    return {"job_id": job_id}


@app.post("/api/data-backup/restore")
async def restore_app_backup(request: Request):
    from backend.app_backup import AppBackupError, restore_backup_archive

    if _has_running_backup_job():
        raise HTTPException(status_code=409, detail="已有备份或恢复任务正在执行")
    path = await _receive_backup_archive(request)
    if not try_acquire_workspace_operation("backup_restore"):
        try:
            os.remove(path)
        except OSError:
            pass
        raise HTTPException(status_code=409, detail="正在生成、备份、恢复或清理，请稍后再恢复备份")
    try:
        password = _backup_password_from_request(request)
        return await asyncio.to_thread(
            restore_backup_archive,
            path,
            workspace_root=WORKSPACE_ROOT,
            password=password,
        )
    except AppBackupError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        release_workspace_operation("backup_restore")
        try:
            os.remove(path)
        except OSError:
            pass


# outline_draft 脑洞后台任务状态（按 draft_id 维护）
_outline_draft_jobs: Dict[str, Dict[str, Any]] = {}
_outline_draft_jobs_lock = threading.Lock()


def _agent_prompt_file(*parts: str) -> str:
    """
    兼容当前仓库目录层级（有时会出现重复 wink_novel 目录）。
    依次尝试：
    - backend/../agent_prompt/...
    - backend/../../agent_prompt/...
    """
    from utils.paths import get_agent_prompt_root
    prompt_root = get_agent_prompt_root()
    cand = os.path.abspath(os.path.join(prompt_root, *parts))
    return cand


def _novel_dir_for_llm_mapping(novel_name: str) -> Optional[str]:
    """将书架上的小说名解析为小说目录（用于读取该书 novel_config.json 的 llm.agent_models）。"""
    name = str(novel_name or "").strip()
    if not name:
        return None
    if nm.get_novel_info(name) is None:
        return None
    return nm.get_novel_dir(name)


# AI 脑洞共创维护字段白名单：17 个"开题卡 + 世界骨架"字段（14 个核心 + 叙事线模式/核心配角设定/金手指与系统设定）
# 必须与前端 frontend/src/components/QuestionnaireForm.jsx 的 AI_MANAGED_KEYS 保持一致
# 并与 agent_prompt/brainstorm_analysis_skill.md 的"维护字段白名单"保持一致
_AI_MANAGED_KEYS = {
    "一句话卖点", "故事起点", "故事终点",
    "主类型",
    "世界观背景", "核心世界观规则", "主角详细设定", "主角成长节奏",
    "核心配角设定", "金手指与系统设定",
    "目标章节数",
    "不想出现的元素",
    "故事主题类型", "读者欲望入口", "长篇结构模型", "叙事线模式", "完美结局画面",
}


def _pick_ai_managed_answers(answers: Any) -> Dict[str, Dict[str, Any]]:
    """仅保留白名单字段的 answers 子集，双保险防 AI 越权写入下游字段"""
    out: Dict[str, Dict[str, Any]] = {}
    if not isinstance(answers, dict):
        return out
    for section, fields in answers.items():
        if not isinstance(fields, dict):
            continue
        picked = {k: v for k, v in fields.items() if k in _AI_MANAGED_KEYS}
        if picked:
            out[section] = picked
    return out


class ConfirmOutlineRequest(BaseModel):
    novel_name: str
    outline: Dict[str, Any]
    # 向导链路会传 answers；实时大纲链路可不传（默认空对象）
    answers: Dict[str, Any] = {}
    conversations: Dict[str, Any] = {}
    tmp_dir: str = ""
    # 空=自动：大纲未齐 -> created；齐全 -> outline_done
    initial_status: str = ""


class BrainstormMessage(BaseModel):
    role: str
    content: str


class BrainstormRequest(BaseModel):
    idea: str = ""
    messages: List[BrainstormMessage] = []
    current_answers: Dict[str, Any] = {}
    context_summary: str = ""
    max_history: int = 12
    reference_materials: List[Dict[str, str]] = []
    # 可选：用于读取该书的 llm.agent_models（需与书架小说名一致）
    novel_name: str = ""


class BrainstormSessionSaveRequest(BaseModel):
    session_id: str
    messages: List[Dict[str, Any]] = []
    context_summary: str = ""
    last_fill: Dict[str, Any] = {}


class OutlineDraftChatSaveRequest(BaseModel):
    draft_id: str
    messages: List[Dict[str, Any]] = []
    context_summary: str = ""


class AgentModelMapRequest(BaseModel):
    agent_models: Dict[str, str] = {}


class CustomModelRequest(BaseModel):
    model: str = ""
    label: str = ""
    base_url: str = ""
    api_key: str = ""
    thinking_enabled: bool = False
    reasoning_effort: str = "high"


class CustomModelUpdateRequest(BaseModel):
    model: str = ""
    label: str = ""
    base_url: str = ""
    api_key: str = ""
    thinking_enabled: Optional[bool] = None
    reasoning_effort: str = ""
    clear_base_url: bool = False
    clear_api_key: bool = False


class PromptUpdateRequest(BaseModel):
    content: str = ""


class TraceAppendRequest(BaseModel):
    trace: Dict[str, Any] = {}


class StartGenerateRangeRequest(BaseModel):
    start_chapter: int
    end_chapter: int
    workflow_id: str = ""
    pipeline_mode: str = ""


class InterruptFinalizeRequest(BaseModel):
    content: str = ""
    chapter_name: str = ""
    force_logic_check: bool = False
    verify_issue_indices: Optional[List[int]] = None
    user_hint: str = ""
    workflow_id: str = ""


class CancelGenerateRequest(BaseModel):
    skip_rollback: bool = False
    run_kind: str = "auto"  # live | test | auto


class CreateBlankChapterRequest(BaseModel):
    chapter_number: Optional[int] = None
    title: str = ""


class WriteChapterRequest(BaseModel):
    user_hint: str = ""
    workflow_id: str = ""
    pipeline_mode: str = ""


class GenerateChapterRequest(BaseModel):
    workflow_id: str = ""


class WorkflowTestRunRequest(BaseModel):
    workflow: Dict[str, Any]


class ChapterWorkflowSaveRequest(BaseModel):
    workflow: Dict[str, Any]


class BindWorkflowTemplateRequest(BaseModel):
    template_id: str


class ChapterWorkflowModeRequest(BaseModel):
    mode: str = "traditional"


class CustomWorkflowTemplateRequest(BaseModel):
    workflow: Dict[str, Any]
    base_revision: Optional[int] = None


class WorkflowAssetRequest(BaseModel):
    id: Optional[str] = None
    name: str = ""
    nodeType: str = ""
    rootGroup: str = ""
    description: str = ""
    genre: str = "general"
    folderId: str = ""
    config: Dict[str, Any] = {}
    favorite: bool = False
    revision: Optional[int] = None
    base_revision: Optional[int] = None


class ImportLocalAssetsRequest(BaseModel):
    assets: List[Dict[str, Any]] = []


class WorkflowUserDataBootstrapRequest(BaseModel):
    sections: Dict[str, Any] = {}


class WorkflowUserDataSectionRequest(BaseModel):
    value: Any = None
    base_revision: Optional[int] = None


class WorkflowOperationEventRequest(BaseModel):
    event: Dict[str, Any] = {}


class WorkflowDataImportRequest(BaseModel):
    package: Dict[str, Any]
    conflict_mode: str = "copy"


class WorkflowPetConfigRequest(BaseModel):
    name: str = "小墨"
    show_task: bool = True
    size: str = "normal"
    interaction: Optional[dict] = None
    activity_preferences: Optional[dict] = None
    desktop_preferences: Optional[dict] = None  # legacy alias


class WorkflowPetImageRequest(BaseModel):
    data_url: str = ""


class WorkflowPetImageBatchRequest(BaseModel):
    images: Dict[str, str] = {}


class WorkflowPetAnimationRequest(BaseModel):
    data_url: str = ""
    source_data_url: str = ""
    frame_data_urls: List[str] = []
    crops: List[dict] = []
    columns: int = 1
    frames: int = 1
    fps: int = 6
    loop: bool = True


class WorkflowPetAnimationSettingsRequest(BaseModel):
    fps: Optional[int] = None
    loop: Optional[bool] = None
    direction: Optional[str] = None


class WorkflowPetPackRequest(BaseModel):
    name: str = ""


class WorkflowPetPackExportRequest(BaseModel):
    pack_ids: List[str] = []


class WorkflowPetPackImportRequest(BaseModel):
    # 完整 .winkpet.json 对象（format=wink-desktop-pet-packs）
    bundle: Dict[str, Any] = {}


class ChapterExportRequest(BaseModel):
    format: str = "txt"
    structure: str = "separate"
    from_chapter: Optional[int] = None
    to_chapter: Optional[int] = None
    include_titles: bool = True
    utf8_bom: bool = False


def _export_content_disposition(filename: str) -> str:
    safe = str(filename or "export").strip() or "export"
    ascii_fallback = re.sub(r'[^A-Za-z0-9._\-]+', "_", safe).strip("._-") or "export"
    encoded = quote(safe)
    return f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}"


def _trace_dir() -> str:
    path = os.path.join(WORKSPACE_ROOT, "Trace")
    os.makedirs(path, exist_ok=True)
    return path


def _trace_daily_file() -> str:
    day = datetime.now().strftime("%Y%m%d")
    return os.path.join(_trace_dir(), f"trace_{day}.jsonl")


def _trace_nonempty_files_newest_first() -> List[str]:
    """work_space/Trace 下非空的 trace_*.jsonl，按文件名（日期）从新到旧。"""
    d = _trace_dir()
    paths: List[str] = []
    try:
        names = os.listdir(d)
    except OSError:
        return []
    for fn in names:
        if not (fn.startswith("trace_") and fn.endswith(".jsonl")):
            continue
        fp = os.path.join(d, fn)
        try:
            if os.path.isfile(fp) and os.path.getsize(fp) > 0:
                paths.append(fp)
        except OSError:
            continue
    paths.sort(key=lambda p: os.path.basename(p), reverse=True)
    return paths


def _trace_file_for_read(day: Optional[str] = None) -> str:
    """
    选择要读取的 jsonl：
    - 若传入 day=YYYYMMDD 且对应文件存在非空，则读该文件；
    - 否则读 Trace 目录下「最新修改过且非空」的 trace_*.jsonl（避免跨天后当天文件为空导致列表一直空白）。
    - 若目录下无任何非空 trace 文件，则回退到当天路径（可能不存在）。
    """
    ds = (day or "").strip()
    if len(ds) == 8 and ds.isdigit():
        fp = os.path.join(_trace_dir(), f"trace_{ds}.jsonl")
        try:
            if os.path.isfile(fp) and os.path.getsize(fp) > 0:
                return fp
        except OSError:
            pass
    cands = _trace_nonempty_files_newest_first()
    if cands:
        return cands[0]
    return _trace_daily_file()


def _trace_files_for_read(day: Optional[str] = None) -> List[str]:
    """
    选择要读取的 jsonl 列表：
    - 若传入 day=YYYYMMDD，则只读该天；
    - 否则默认按日期从新到旧聚合所有非空 trace_*.jsonl。
    """
    ds = (day or "").strip()
    if len(ds) == 8 and ds.isdigit():
        fp = os.path.join(_trace_dir(), f"trace_{ds}.jsonl")
        if os.path.exists(fp) and os.path.isfile(fp):
            return [fp]
        return []
    return _trace_nonempty_files_newest_first()


def _tail_jsonl_lines(fp: str, limit: int) -> List[str]:
    """从单个 jsonl 文件尾部读取最多 limit 行非空文本。"""
    if limit <= 0:
        return []
    picked: List[str] = []
    with open(fp, "rb") as f:
        f.seek(0, os.SEEK_END)
        pos = f.tell()
        buf = b""
        chunk = 4096
        while pos > 0 and len(picked) < limit:
            read_size = chunk if pos >= chunk else pos
            pos -= read_size
            f.seek(pos, os.SEEK_SET)
            data = f.read(read_size)
            buf = data + buf
            parts = buf.split(b"\n")
            buf = parts[0]
            for ln in reversed(parts[1:]):
                if len(picked) >= limit:
                    break
                if ln.strip():
                    picked.append(ln.decode("utf-8", errors="ignore"))
        if len(picked) < limit and buf.strip():
            picked.append(buf.decode("utf-8", errors="ignore"))
    picked.reverse()
    return picked


def _delete_trace_by_id(trace_id: str) -> Dict[str, Any]:
    """
    删除单条 trace 记录（跨日期搜索），并清理其关联 blobs。
    返回删除统计信息。
    """
    tid = str(trace_id or "").strip()
    if not tid:
        raise HTTPException(status_code=400, detail="missing trace_id")

    files = _trace_nonempty_files_newest_first()
    deleted_from_file = ""
    deleted_trace: Optional[Dict[str, Any]] = None
    for fp in files:
        try:
            with open(fp, "r", encoding="utf-8") as f:
                lines = f.readlines()
        except OSError:
            continue
        kept: List[str] = []
        removed_here = False
        for ln in lines:
            s = (ln or "").strip()
            if not s:
                continue
            try:
                obj = json.loads(s)
                tr = obj.get("trace", {})
                if isinstance(tr, dict) and str(tr.get("id", "")) == tid:
                    deleted_trace = tr
                    removed_here = True
                    continue
            except Exception:
                pass
            kept.append(s)
        if removed_here:
            try:
                atomic_write_text(fp, "".join(f"{item}\n" for item in kept))
            except OSError as e:
                raise HTTPException(status_code=500, detail=f"删除 trace 失败：{e}")
            deleted_from_file = fp
            break

    if deleted_trace is None:
        raise HTTPException(status_code=404, detail="trace not found")

    # 清理 blobs（新格式相对路径 + 旧格式绝对路径 ref）
    removed_blobs = 0
    meta = deleted_trace.get("meta", {}) if isinstance(deleted_trace.get("meta", {}), dict) else {}
    rels: List[str] = []
    rb = meta.get("request_blob")
    sb = meta.get("response_blob")
    if isinstance(rb, str) and rb:
        rels.append(rb)
    if isinstance(sb, str) and sb:
        rels.append(sb)
    trace_root = os.path.abspath(_trace_dir())
    for rel in rels:
        norm = rel.replace("\\", "/").lstrip("/")
        if not norm.startswith("blobs/") or any(p == ".." for p in norm.split("/")):
            continue
        full = os.path.abspath(os.path.join(trace_root, *norm.split("/")))
        if not full.startswith(trace_root + os.sep):
            continue
        if os.path.isfile(full):
            try:
                os.remove(full)
                removed_blobs += 1
            except OSError:
                pass

    for old_ref_key in ("request_ref", "response_ref"):
        ref = meta.get(old_ref_key)
        if not isinstance(ref, dict):
            continue
        p = ref.get("path")
        if not p:
            continue
        full = os.path.abspath(str(p))
        if not full.startswith(trace_root + os.sep):
            continue
        if os.path.isfile(full):
            try:
                os.remove(full)
                removed_blobs += 1
            except OSError:
                pass

    return {
        "success": True,
        "trace_id": tid,
        "file": deleted_from_file,
        "deleted_blobs": removed_blobs,
    }


@app.post("/api/trace/append")
def append_trace(body: TraceAppendRequest):
    """前端上传 Trace（主要用于 Agent 通讯输入/输出）并落盘到 work_space/Trace 下。"""
    tr = body.trace if isinstance(body.trace, dict) else {}
    if not tr:
        return {"success": False, "error": "empty trace"}
    payload = {
        "saved_at": datetime.now().isoformat(timespec="seconds"),
        "trace": tr,
    }
    fp = _trace_daily_file()
    try:
        with open(fp, "a", encoding="utf-8") as f:
            f.write(json.dumps(payload, ensure_ascii=False) + "\n")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存 Trace 失败：{e}")
    return {"success": True}


@app.get("/api/trace/recent")
def recent_traces(limit: int = 200, day: Optional[str] = None):
    """读取最近 Trace（默认聚合所有日期 jsonl；可用 day 指定单日）。"""
    limit = int(limit or 200)
    limit = max(1, min(limit, 2000))
    fps = _trace_files_for_read(day)
    if not fps:
        return {
            "traces": [],
            "total": 0,
            "file": _trace_daily_file(),
            "source_basename": "",
            "source_files": [],
        }

    try:
        picked: List[str] = []
        remain = limit
        for fp in fps:
            if remain <= 0:
                break
            lines = _tail_jsonl_lines(fp, remain)
            picked.extend(lines)
            remain = limit - len(picked)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取 Trace 失败：{e}")
    out: List[Dict[str, Any]] = []
    for ln in picked:
        ln = (ln or "").strip()
        if not ln:
            continue
        try:
            obj = json.loads(ln)
            tr = obj.get("trace", {})
            if isinstance(tr, dict):
                out.append(tr)
        except Exception:
            continue
    out.sort(key=lambda t: str(t.get("ts", "")), reverse=True)
    source_files = [os.path.basename(p) for p in fps]
    return {
        "traces": out[:limit],
        "total": len(out),
        "file": fps[0],
        "source_basename": source_files[0] if source_files else "",
        "source_files": source_files,
    }


@app.get("/api/trace/record")
def get_trace_record(trace_id: str):
    """
    按 id 查找一条 Agent trace，并从 Trace/blobs 合并 request/response（JSONL 可为 slim 记录）。
    """
    tid = (trace_id or "").strip()
    if not tid:
        raise HTTPException(status_code=400, detail="missing trace_id")
    raw = find_agent_trace_by_id(WORKSPACE_ROOT, tid)
    if not raw:
        raise HTTPException(status_code=404, detail="trace not found")
    full = hydrate_agent_trace(WORKSPACE_ROOT, raw)
    return {"trace": full}


@app.delete("/api/trace/record")
def delete_trace_record(trace_id: str):
    """删除单条 trace（含关联 blob 文件）。"""
    return _delete_trace_by_id(trace_id)


@app.post("/api/trace/clear")
def clear_trace(scope: str = "all", day: Optional[str] = None, clear_blobs: bool = True):
    """清空 Trace：默认清空所有日期 jsonl，且清理 blobs。scope=day 时仅清单日。"""
    scope_norm = (scope or "all").strip().lower()
    files: List[str] = []
    if scope_norm == "day":
        ds = (day or datetime.now().strftime("%Y%m%d")).strip()
        fp = os.path.join(_trace_dir(), f"trace_{ds}.jsonl")
        files = [fp]
    else:
        files = _trace_nonempty_files_newest_first()
        today_fp = _trace_daily_file()
        if today_fp not in files:
            files.append(today_fp)
    cleared_files = 0
    try:
        for fp in files:
            os.makedirs(os.path.dirname(fp), exist_ok=True)
            atomic_write_text(fp, "")
            cleared_files += 1
        cleared_blobs = 0
        if clear_blobs:
            blob_dir = os.path.join(_trace_dir(), "blobs")
            if os.path.isdir(blob_dir):
                for fn in os.listdir(blob_dir):
                    p = os.path.join(blob_dir, fn)
                    if os.path.isfile(p):
                        os.remove(p)
                        cleared_blobs += 1
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"清空 Trace 失败：{e}")
    return {
        "success": True,
        "scope": scope_norm,
        "cleared_files": cleared_files,
        "cleared_blobs": cleared_blobs if clear_blobs else 0,
    }


@app.get("/api/llm/agent_models")
def get_global_llm_agent_models():
    """获取全局 agent->model_id 映射（保存在 config/generation_config.json 的 llm.agent_models）。"""
    return {"agent_models": load_agent_model_map(novel_dir=None)}


@app.put("/api/llm/agent_models")
def put_global_llm_agent_models(body: AgentModelMapRequest):
    """更新全局 agent->model_id 映射（保存在 config/generation_config.json 的 llm.agent_models）。"""
    try:
        saved = save_agent_model_map(body.agent_models or {}, novel_dir=None)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    reset_client_cache()
    return {"success": True, "agent_models": saved}


def _outline_draft_chat_dir() -> str:
    path = os.path.join(_brainstorm_session_dir(), "outline_draft_chats")
    os.makedirs(path, exist_ok=True)
    return path


def _outline_draft_outline_dir() -> str:
    path = os.path.join(_brainstorm_session_dir(), "outline_draft_outlines")
    os.makedirs(path, exist_ok=True)
    return path


def _safe_outline_draft_chat_file(draft_id: str) -> str:
    """聊天记录持久化到 work_space/brainstorm_sessions/outline_draft_chats 下，按 draft_id 分文件保存。"""
    did = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(draft_id or "draft")).strip("_") or "draft"
    return os.path.join(_outline_draft_chat_dir(), f"outline_draft_chat_{did}.json")


def _legacy_outline_draft_chat_file(draft_id: str) -> str:
    """向后兼容：旧版把聊天文件直接写在 brainstorm_sessions 根目录。"""
    did = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(draft_id or "draft")).strip("_") or "draft"
    return os.path.join(_brainstorm_session_dir(), f"outline_draft_chat_{did}.json")


def _outline_draft_reasoning_dir() -> str:
    path = os.path.join(_brainstorm_session_dir(), "outline_draft_reasonings")
    os.makedirs(path, exist_ok=True)
    return path


def _safe_outline_draft_reasoning_file(draft_id: str) -> str:
    did = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(draft_id or "draft")).strip("_") or "draft"
    return os.path.join(_outline_draft_reasoning_dir(), f"outline_draft_reasoning_{did}.json")


def _load_outline_draft_reasoning(draft_id: str) -> Dict[str, Any]:
    fp = _safe_outline_draft_reasoning_file(draft_id)
    if not os.path.exists(fp):
        return {"draft_id": draft_id, "items": [], "updated_at": ""}
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
            if not isinstance(data, dict):
                return {"draft_id": draft_id, "items": [], "updated_at": ""}
            items = data.get("items", []) if isinstance(data.get("items", []), list) else []
            return {
                "draft_id": draft_id,
                "items": items,
                "updated_at": str(data.get("updated_at", "") or ""),
            }
    except Exception:
        return {"draft_id": draft_id, "items": [], "updated_at": ""}


def _save_outline_draft_reasoning(draft_id: str, payload: Dict[str, Any]) -> str:
    fp = _safe_outline_draft_reasoning_file(draft_id)
    try:
        atomic_write_json(fp, payload)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存思考过程失败：{e}")
    return fp


def _append_outline_draft_reasoning(
    draft_id: str,
    *,
    role: str,
    text: str,
    stage: str = "",
    kind: str = "brainstorm",
) -> str:
    content = str(text or "").strip()
    if not content:
        return ""
    data = _load_outline_draft_reasoning(draft_id)
    items = data.get("items", []) if isinstance(data.get("items", []), list) else []
    items.append({
        "at": datetime.now().isoformat(),
        "role": str(role or "assistant"),
        "stage": str(stage or ""),
        "kind": str(kind or "brainstorm"),
        "reasoning": content,
    })
    payload = {
        "draft_id": draft_id,
        "items": items[-200:],
        "updated_at": datetime.now().isoformat(),
    }
    return _save_outline_draft_reasoning(draft_id, payload)


def _extract_draft_id_from_reasoning_filename(filename: str) -> str:
    name = str(filename or "")
    m = re.match(r"^outline_draft_reasoning_(.+)\.json$", name)
    return m.group(1) if m else ""


def _safe_outline_draft_outline_latest_file(draft_id: str) -> str:
    did = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(draft_id or "draft")).strip("_") or "draft"
    return os.path.join(_outline_draft_outline_dir(), f"outline_draft_outline_{did}_latest.json")


def _load_outline_draft_outline_latest(draft_id: str) -> Dict[str, Any]:
    """读取最新 outline 快照；不存在则用 template.json 初始化并写入 latest。"""
    fp = _safe_outline_draft_outline_latest_file(draft_id)
    if not os.path.exists(fp):
        # 初始化：如果还没创建 outline 文件，则用 template.json 作为初始结构
        template_fp = os.path.join(_brainstorm_session_dir(), "template.json")
        try:
            with open(template_fp, "r", encoding="utf-8") as f:
                tpl = json.load(f)
            if not isinstance(tpl, dict):
                tpl = {}
        except Exception:
            tpl = {}
        if isinstance(tpl, dict) and tpl:
            try:
                atomic_write_json(fp, tpl)
            except Exception:
                return tpl
            return tpl
        return {}
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_outline_draft_outline_snapshot(draft_id: str, outline: Dict[str, Any], at_iso: str) -> None:
    latest_fp = _safe_outline_draft_outline_latest_file(draft_id)
    payload = outline if isinstance(outline, dict) else {}
    try:
        atomic_write_json(latest_fp, payload)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存 outline 快照失败：{e}")



def _load_outline_draft_chat(draft_id: str) -> Dict[str, Any]:
    fp = _safe_outline_draft_chat_file(draft_id)
    legacy_fp = _legacy_outline_draft_chat_file(draft_id)
    if not os.path.exists(fp) and os.path.exists(legacy_fp):
        fp = legacy_fp
    if not os.path.exists(fp):
        return {"draft_id": draft_id, "messages": [], "context_summary": "", "updated_at": ""}
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
            if not isinstance(data, dict):
                return {"draft_id": draft_id, "messages": [], "context_summary": "", "updated_at": ""}
            return {
                "draft_id": draft_id,
                "messages": data.get("messages", []) if isinstance(data.get("messages", []), list) else [],
                "context_summary": str(data.get("context_summary", "") or ""),
                "updated_at": str(data.get("updated_at", "") or ""),
            }
    except Exception:
        return {"draft_id": draft_id, "messages": [], "context_summary": "", "updated_at": ""}


def _save_outline_draft_chat(draft_id: str, payload: Dict[str, Any]) -> str:
    fp = _safe_outline_draft_chat_file(draft_id)
    try:
        atomic_write_json(fp, payload)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存聊天记录失败：{e}")
    return fp


def _brainstorm_session_dir() -> str:
    path = os.path.join(WORKSPACE_ROOT, "brainstorm_sessions")
    os.makedirs(path, exist_ok=True)
    return path


def _extract_draft_id_from_outline_latest_filename(filename: str) -> str:
    """
    outline_draft_outline_<draftId>_latest.json -> <draftId>
    """
    name = str(filename or "")
    m = re.match(r"^outline_draft_outline_(.+)_latest\.json$", name)
    return m.group(1) if m else ""


def _extract_draft_id_from_chat_filename(filename: str) -> str:
    """
    outline_draft_chat_<draftId>.json -> <draftId>
    """
    name = str(filename or "")
    m = re.match(r"^outline_draft_chat_(.+)\.json$", name)
    return m.group(1) if m else ""


def _outline_draft_exists(draft_id: str) -> bool:
    """构思是否仍有可加载的本地文件（session / 大纲 / 聊天任一存在即视为存在）。"""
    did = str(draft_id or "").strip()
    if not did:
        return False
    try:
        if os.path.exists(_safe_outline_draft_file(did)):
            return True
        if os.path.exists(_safe_outline_draft_outline_latest_file(did)):
            return True
        if os.path.exists(_safe_outline_draft_chat_file(did)):
            return True
        if os.path.exists(_legacy_outline_draft_chat_file(did)):
            return True
        if os.path.exists(_safe_outline_draft_reasoning_file(did)):
            return True
    except Exception:
        return False
    return False


def _list_outline_draft_ids() -> List[str]:
    """扫描本地目录，仅返回仍存在的 draft_id（含孤儿 chat/outline 文件）。"""
    ids: set[str] = set()
    try:
        for fn in os.listdir(_outline_draft_outline_dir()):
            did = _extract_draft_id_from_outline_latest_filename(fn)
            if did:
                ids.add(did)
    except Exception:
        pass
    try:
        for fn in os.listdir(_outline_draft_chat_dir()):
            did = _extract_draft_id_from_chat_filename(fn)
            if did:
                ids.add(did)
    except Exception:
        pass
    try:
        for fn in os.listdir(_outline_draft_reasoning_dir()):
            did = _extract_draft_id_from_reasoning_filename(fn)
            if did:
                ids.add(did)
    except Exception:
        pass
    try:
        for fn in os.listdir(_outline_draft_session_dir()):
            m = re.match(r"^(.+)\.json$", fn)
            if m:
                ids.add(m.group(1))
    except Exception:
        pass
    return sorted(did for did in ids if _outline_draft_exists(did))


def _list_outline_draft_session_ids() -> List[str]:
    """仅返回存在 session 文件的 draft_id，供「切换构思」下拉使用。"""
    ids: List[str] = []
    try:
        for fn in os.listdir(_outline_draft_session_dir()):
            m = re.match(r"^(.+)\.json$", fn)
            if not m:
                continue
            did = str(m.group(1) or "").strip()
            if did and os.path.isfile(_safe_outline_draft_file(did)):
                ids.append(did)
    except Exception:
        pass
    ids.sort(key=lambda x: float(_draft_mtime(x) or 0.0), reverse=True)
    return ids


def _draft_mtime(draft_id: str) -> float:
    """
    Prefer outline latest mtime; fallback to chat mtime; then reasoning mtime.
    """
    try:
        fp = _safe_outline_draft_outline_latest_file(draft_id)
        if os.path.exists(fp):
            return os.path.getmtime(fp)
    except Exception:
        pass
    try:
        fp = _safe_outline_draft_chat_file(draft_id)
        if os.path.exists(fp):
            return os.path.getmtime(fp)
    except Exception:
        pass
    try:
        fp = _safe_outline_draft_reasoning_file(draft_id)
        if os.path.exists(fp):
            return os.path.getmtime(fp)
    except Exception:
        pass
    return 0.0


def _delete_outline_draft_files(draft_id: str) -> Dict[str, Any]:
    """
    Delete draft-related files:
    - outline_draft_sessions/<draft_id>.json
    - brainstorm_sessions/outline_draft_chats/outline_draft_chat_<draft_id>.json (+ legacy root location)
    - brainstorm_sessions/outline_draft_outlines/outline_draft_outline_<draft_id>_latest.json
    - brainstorm_sessions/outline_draft_reasonings/outline_draft_reasoning_<draft_id>.json
    """
    did = str(draft_id or "").strip()
    if not did:
        raise HTTPException(status_code=400, detail="draft_id 不能为空")

    deleted: List[str] = []
    missing: List[str] = []
    errors: List[str] = []

    targets = [
        _safe_outline_draft_file(did),
        _safe_outline_draft_chat_file(did),
        _legacy_outline_draft_chat_file(did),
        _safe_outline_draft_outline_latest_file(did),
        _safe_outline_draft_reasoning_file(did),
    ]
    for fp in targets:
        try:
            if os.path.exists(fp):
                os.remove(fp)
                deleted.append(fp)
            else:
                missing.append(fp)
        except Exception as e:
            errors.append(f"{fp}: {e}")

    if errors:
        raise HTTPException(status_code=500, detail=f"删除构思文件失败：{'; '.join(errors)}")
    return {"draft_id": did, "deleted": deleted, "missing": missing}


def _safe_session_file(session_id: str) -> str:
    sid = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(session_id or "default")).strip("_") or "default"
    return os.path.join(_brainstorm_session_dir(), f"{sid}.json")


# =========================
# Outline draft session (实时维护最终大纲)
# =========================

# 空模板：字段结构对齐 agent_prompt/outline_agent.md 的顶层输出
DEFAULT_OUTLINE_TEMPLATE: Dict[str, Any] = {
    "小说信息": {"书名": "", "类型": "", "主题": "", "总章节数": 0},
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

_outline_schema_template_cache: Optional[Dict[str, Any]] = None


def _load_outline_schema_template() -> Dict[str, Any]:
    """读取 template.json（含字段说明），供 AI 填写 / 抽卡引用。"""
    global _outline_schema_template_cache
    if isinstance(_outline_schema_template_cache, dict) and _outline_schema_template_cache:
        return _outline_schema_template_cache
    template_fp = os.path.join(_brainstorm_session_dir(), "template.json")
    try:
        with open(template_fp, "r", encoding="utf-8") as f:
            tpl = json.load(f)
        if isinstance(tpl, dict) and tpl:
            _outline_schema_template_cache = tpl
            return tpl
    except Exception:
        pass
    _outline_schema_template_cache = dict(DEFAULT_OUTLINE_TEMPLATE)
    return _outline_schema_template_cache


def _build_schema_slice_for_keys(allowed_keys: List[str]) -> Dict[str, Any]:
    """按允许顶层键切片 Schema，未指定时返回完整 template。"""
    full = _load_outline_schema_template()
    keys = [str(k).strip() for k in (allowed_keys or []) if str(k).strip()]
    if not keys:
        return full
    return {k: full[k] for k in keys if k in full}


def _template_hint_to_empty(value: Any, *, key: str = "") -> Any:
    """将 template.json 中的填写说明转为空结构占位（保留完整字段层级）。"""
    if isinstance(value, dict):
        return {k: _template_hint_to_empty(v, key=k) for k, v in value.items()}
    if isinstance(value, list):
        if not value:
            return []
        if all(isinstance(x, dict) for x in value):
            return [_template_hint_to_empty(value[0])]
        return []
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return 0
    if isinstance(value, float):
        return 0.0
    if isinstance(value, str):
        return ""
    return value


def _has_meaningful_context_value(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, dict):
        return any(_has_meaningful_context_value(v) for v in value.values())
    if isinstance(value, list):
        return len(value) > 0 and any(_has_meaningful_context_value(x) for x in value)
    return True


def _deep_merge_outline_context(base: Any, overlay: Any) -> Any:
    """将草案数据合并进 template 完整结构骨架；空对象/空数组不覆盖骨架。"""
    if isinstance(base, dict):
        overlay_dict = overlay if isinstance(overlay, dict) else {}
        out = dict(base)
        for k, v in overlay_dict.items():
            if k in out and isinstance(out[k], dict) and isinstance(v, dict):
                out[k] = _deep_merge_outline_context(out[k], v)
            elif _has_meaningful_context_value(v):
                out[k] = v
            elif k not in out:
                out[k] = v
        return out
    if _has_meaningful_context_value(overlay):
        return overlay
    return base


def _enrich_outline_for_ai_context(draft_outline: Any) -> Dict[str, Any]:
    """按 template.json 补全大纲草案结构，再叠加已有数据，供 user1 注入。"""
    skeleton = _template_hint_to_empty(_load_outline_schema_template())
    if not isinstance(skeleton, dict):
        skeleton = dict(DEFAULT_OUTLINE_TEMPLATE)
    if not isinstance(draft_outline, dict):
        return skeleton
    return _deep_merge_outline_context(skeleton, draft_outline)


def _outline_draft_session_dir() -> str:
    path = os.path.join(WORKSPACE_ROOT, "outline_draft_sessions")
    os.makedirs(path, exist_ok=True)
    return path


def _safe_outline_draft_file(draft_id: str) -> str:
    did = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(draft_id or "draft")).strip("_") or "draft"
    return os.path.join(_outline_draft_session_dir(), f"{did}.json")


def _new_draft_id() -> str:
    # 短且不易冲突，便于 URL 传参
    return f"d_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(4)}"


def _should_skip_patch_merge_value(key: str, value: Any, base_value: Any) -> bool:
    """增量 patch 合并时跳过空占位，避免 AI 局部修改抹掉已有字段。"""
    if value == "" or value is None:
        return True
    if key == "总章节数":
        try:
            patch_num = int(value or 0)
            base_num = int(base_value or 0)
        except Exception:
            patch_num, base_num = 0, 0
        return patch_num == 0 and base_num > 0
    return False


_CHARACTER_PRUNE_HINT = re.compile(
    r"只保留主角|仅保留主角|只留下主角|删除(?:全部|所有)(?:核心)?配角|不要(?:任何)?配角|精简(?:为)?(?:仅)?主角|清除(?:全部)?配角"
)
_CHARACTER_PRUNE_MSG = re.compile(
    r"删除了核心配角(?:数组|内容)?|只保留主角|精简为.*仅.*主角|移除了(?:全部|所有).*配角"
)
_SUPPORT_FULL_REPLACE_HINT = re.compile(
    r"重写(?:全部)?配角|配角(?:只|仅)保留|只要这些配角|替换(?:全部|所有)配角|核心配角(?:改为|换成)"
)


def _normalize_character_name(name: Any) -> str:
    return str(name or "").strip()


def _extract_delete_character_names(user_hint: str = "", ai_summary: str = "") -> set:
    names: set = set()
    for text in (str(user_hint or "").strip(), str(ai_summary or "").strip()):
        if not text:
            continue
        if _CHARACTER_PRUNE_HINT.search(text) or _CHARACTER_PRUNE_MSG.search(text):
            continue
        for m in re.finditer(
            r"(?:删除|去掉|移除|踢掉|不要)(?:了)?(?:配角|角色|人物)?[「『\"'\\s]*([\\u4e00-\\u9fa5A-Za-z0-9_·]{1,24})",
            text,
        ):
            n = _normalize_character_name(m.group(1))
            if n and n not in ("全部", "所有", "配角", "角色", "人物"):
                names.add(n)
        for m in re.finditer(
            r"(?:已删除|已移除|已去掉)[了「『\"'\\s]*([\\u4e00-\\u9fa5A-Za-z0-9_·]{1,24})",
            text,
        ):
            n = _normalize_character_name(m.group(1))
            if n:
                names.add(n)
    return names


def _should_full_replace_supports(*, user_hint: str = "", ai_summary: str = "") -> bool:
    hint = str(user_hint or "").strip()
    summary = str(ai_summary or "").strip()
    if _SUPPORT_FULL_REPLACE_HINT.search(hint) or _SUPPORT_FULL_REPLACE_HINT.search(summary):
        return True
    return bool(_CHARACTER_PRUNE_HINT.search(hint) or _CHARACTER_PRUNE_MSG.search(summary))


def _merge_supporting_characters_patch(
    base_list: Any,
    patch_list: Any,
    *,
    user_hint: str = "",
    ai_summary: str = "",
) -> List[Dict[str, Any]]:
    base = [dict(x) for x in base_list if isinstance(x, dict)] if isinstance(base_list, list) else []
    if not isinstance(patch_list, list):
        return base
    if not patch_list:
        return []
    if _should_full_replace_supports(user_hint=user_hint, ai_summary=ai_summary):
        return [_sanitize_supporting_character(c) for c in patch_list if isinstance(c, dict)]
    delete_names = _extract_delete_character_names(user_hint, ai_summary)
    by_name: Dict[str, Dict[str, Any]] = {}
    for c in base:
        n = _normalize_character_name(c.get("姓名"))
        if n and n not in delete_names:
            by_name[n] = dict(c)
    for c in patch_list:
        if not isinstance(c, dict):
            continue
        sanitized = _sanitize_supporting_character(c)
        n = _normalize_character_name(sanitized.get("姓名"))
        if not n:
            continue
        prev = by_name.get(n, {})
        merged = dict(prev)
        merged.update(sanitized)
        merged["姓名"] = sanitized.get("姓名") or prev.get("姓名") or n
        by_name[n] = merged
    return list(by_name.values())


def _merge_romance_targets_patch(
    base_list: Any,
    patch_list: Any,
    *,
    user_hint: str = "",
    ai_summary: str = "",
) -> List[Dict[str, Any]]:
    base = [dict(x) for x in base_list if isinstance(x, dict)] if isinstance(base_list, list) else []
    if not isinstance(patch_list, list):
        return base
    if not patch_list:
        return []
    if _should_full_replace_supports(user_hint=user_hint, ai_summary=ai_summary):
        return _sanitize_romance({"主要感情对象": patch_list}).get("主要感情对象") or []
    delete_names = _extract_delete_character_names(user_hint, ai_summary)
    by_name: Dict[str, Dict[str, Any]] = {}
    for c in base:
        n = _normalize_character_name(c.get("姓名"))
        if n and n not in delete_names:
            by_name[n] = dict(c)
    for c in patch_list:
        if not isinstance(c, dict):
            continue
        n = _normalize_character_name(c.get("姓名"))
        if not n:
            continue
        prev = by_name.get(n, {})
        merged = {
            "姓名": str(c.get("姓名") or prev.get("姓名") or n).strip(),
            "与主角关系发展": str(c.get("与主角关系发展", c.get("关系发展", prev.get("与主角关系发展", ""))) or "").strip(),
        }
        by_name[n] = merged
    return list(by_name.values())


def _expand_character_list_patch(
    outline: Any,
    patch: Dict[str, Any],
    *,
    user_hint: str = "",
    ai_summary: str = "",
) -> Dict[str, Any]:
    if not isinstance(patch, dict):
        return patch
    out = dict(patch)
    base_chars = _sanitize_characters((outline or {}).get("核心人物") if isinstance(outline, dict) else {})
    base_romance = _sanitize_romance((outline or {}).get("感情线") if isinstance(outline, dict) else {})
    chars = out.get("核心人物")
    if isinstance(chars, dict) and "核心配角" in chars:
        merged_chars = dict(chars)
        merged_chars["核心配角"] = _merge_supporting_characters_patch(
            base_chars.get("核心配角") if isinstance(base_chars, dict) else [],
            chars.get("核心配角"),
            user_hint=user_hint,
            ai_summary=ai_summary,
        )
        out["核心人物"] = merged_chars
    romance = out.get("感情线")
    if isinstance(romance, dict) and "主要感情对象" in romance:
        merged_romance = dict(romance)
        merged_romance["主要感情对象"] = _merge_romance_targets_patch(
            base_romance.get("主要感情对象") if isinstance(base_romance, dict) else [],
            romance.get("主要感情对象"),
            user_hint=user_hint,
            ai_summary=ai_summary,
        )
        out["感情线"] = merged_romance
    return out


def _apply_character_block_prune_intent(
    patch: Dict[str, Any],
    *,
    user_hint: str = "",
    ai_summary: str = "",
) -> Dict[str, Any]:
    """用户/AI 表达「只留主角」等删除意图时，补全 patch 中缺失的空数组字段。"""
    if not isinstance(patch, dict):
        return patch
    hint = str(user_hint or "").strip()
    summary = str(ai_summary or "").strip()
    if not _CHARACTER_PRUNE_HINT.search(hint) and not _CHARACTER_PRUNE_MSG.search(summary):
        return patch
    out = dict(patch)
    chars = out.get("核心人物")
    if isinstance(chars, dict):
        has_support = any(k in chars for k in ("核心配角", "配角", "核心配角列表", "配角列表"))
        if not has_support and isinstance(chars.get("主角"), dict):
            merged_chars = dict(chars)
            merged_chars["核心配角"] = []
            out["核心人物"] = merged_chars
    romance = out.get("感情线")
    if isinstance(romance, dict):
        type_none = str(romance.get("类型", romance.get("感情线类型", "")) or "").strip() == "无"
        if type_none and "主要感情对象" not in romance:
            merged_romance = dict(romance)
            merged_romance["主要感情对象"] = []
            out["感情线"] = merged_romance
    return out


def _deep_merge_outline_dict(base: Any, patch: Any) -> Any:
    """字典浅层递归合并：用于卷结构等多条目对象，避免 patch 覆盖未提及的子键。"""
    if not isinstance(patch, dict):
        return patch
    out = dict(base) if isinstance(base, dict) else {}
    for k, v in patch.items():
        if _should_skip_patch_merge_value(k, v, out.get(k)):
            continue
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge_outline_dict(out.get(k), v)
        else:
            out[k] = v
    return out


_OUTLINE_DICT_MERGE_TOP_KEYS = {
    "小说信息", "叙事骨架", "世界背景", "金手指设置", "系统设置",
    "力量体系", "核心人物", "感情线", "卷结构",
}


def _should_replace_volume_structure(vol_patch: Any, user_hint: str = "") -> bool:
    """判断卷结构 patch 是否应整表替换（如 7 卷缩 5 卷），而非与旧卷键合并。"""
    if not isinstance(vol_patch, dict) or len(vol_patch) < 3:
        return False
    hint = str(user_hint or "")
    replace_keywords = (
        "缩减", "压缩", "合并", "减为", "缩为", "改为", "调整为", "重新规划",
        "重写卷", "替换卷", "全书卷", "分卷调整", "卷结构调整", "卷数", "减卷",
    )
    if any(kw in hint for kw in replace_keywords):
        return True
    nums: List[int] = []
    for key in vol_patch.keys():
        m = re.match(r"^卷\s*(\d+)", str(key).strip())
        if m:
            nums.append(int(m.group(1)))
    if not nums:
        return False
    nums.sort()
    # 卷1..卷N 连续且 patch 内每键都能解析出卷号 → 视为完整新卷表
    return nums[0] == 1 and nums == list(range(1, len(nums) + 1)) and len(nums) == len(vol_patch)


def _replace_outline_top_fields(base: Any, patch: Any, *, user_hint: str = "") -> Any:
    """按顶层字段合并：对象型字段做子键合并；卷结构在整表重规划时整表替换。"""
    if not isinstance(base, dict):
        base = {}
    if not isinstance(patch, dict):
        return dict(base)
    out = dict(base)
    for k, v in patch.items():
        if k == "卷结构" and isinstance(v, dict):
            if _should_replace_volume_structure(v, user_hint):
                out[k] = _sanitize_volumes(v)
            else:
                out[k] = _deep_merge_outline_dict(out.get(k) or {}, v)
        elif k in _OUTLINE_DICT_MERGE_TOP_KEYS and isinstance(out.get(k), dict) and isinstance(v, dict):
            out[k] = _deep_merge_outline_dict(out.get(k), v)
        else:
            out[k] = v
    return out


def _infer_maintain_stage_from_hint(user_hint: str, stage: str) -> str:
    """当 user_hint 明确只涉及卷结构时，将误设的 stage=all 收敛为 volumes。"""
    stage_norm = _normalize_stage_id(stage)
    if stage_norm != "all":
        return stage_norm
    hint = str(user_hint or "")
    if not hint.strip():
        return stage_norm
    volume_markers = (
        "卷结构", "补齐卷", "补卷", "卷1", "卷2", "卷3", "卷4", "卷5", "卷6", "卷7",
        "卷一", "卷二", "卷三", "卷四", "卷五", "卷六", "卷七", "每卷", "卷末", "分卷",
    )
    other_block_markers = (
        "小说信息", "叙事骨架", "全书故事", "完美结局", "世界背景",
        "金手指", "系统设置", "力量体系", "核心人物", "感情线",
    )
    if any(m in hint for m in volume_markers) and not any(m in hint for m in other_block_markers):
        return "volumes"
    return stage_norm


# =========================
# 最终大纲 patch 规范化：把 AI 常见字段漂移回正到 outline_agent.md 的严格 schema
# =========================

_OUTLINE_TOP_WHITELIST = {
    "小说信息", "叙事骨架", "全书故事", "完美结局画面", "世界背景",
    "金手指设置", "力量体系", "核心人物", "感情线", "卷结构",
}

_OUTLINE_STAGE_KEYS: Dict[str, Optional[List[str]]] = {
    "basic": ["小说信息", "叙事骨架", "全书故事", "完美结局画面", "世界背景"],
    "block1": ["小说信息", "叙事骨架", "全书故事", "完美结局画面", "世界背景"],
    "cheat": ["金手指设置", "系统设置"],
    "power": ["力量体系"],
    "characters": ["核心人物", "感情线"],
    "romance": ["感情线"],
    "volumes": ["卷结构"],
    "all": None,
}

_OUTLINE_STAGE_ALIASES: Dict[str, str] = {
    "block1": "basic",
    "romance": "characters",
}

_OUTLINE_STAGE_ORDER = ["basic", "cheat", "power", "characters", "volumes"]

_OUTLINE_SECTION_KEYS: Dict[str, List[str]] = {
    "basic": ["小说信息", "叙事骨架", "全书故事", "完美结局画面", "世界背景"],
    "info": ["小说信息"],
    "skeleton": ["叙事骨架"],
    "story": ["全书故事"],
    "ending": ["完美结局画面"],
    "world": ["世界背景"],
    "cheat": ["金手指设置"],
    "power": ["力量体系"],
    "characters": ["核心人物", "感情线"],
    "romance": ["感情线"],
    "volumes": ["卷结构"],
}

_OUTLINE_SECTION_LABELS: Dict[str, str] = {
    "basic": "基本信息",
    "info": "小说信息",
    "skeleton": "叙事骨架",
    "story": "全书故事",
    "ending": "完美结局画面",
    "world": "世界背景",
    "cheat": "金手指设置",
    "power": "力量体系",
    "characters": "人物规划",
    "romance": "感情线",
    "volumes": "卷结构",
}

_OUTLINE_STAGE_SKILL_FILES: Dict[str, str] = {
    "basic": "outline_stage_block1.md",
    "block1": "outline_stage_block1.md",
    "cheat": "outline_stage_cheat.md",
    "power": "outline_stage_power.md",
    "characters": "outline_stage_characters.md",
    "romance": "outline_stage_characters.md",
    "volumes": "outline_stage_volumes.md",
}

_OUTLINE_BLOCK_LABELS: Dict[str, str] = {
    "basic": "基本信息",
    "cheat": "金手指设置",
    "power": "力量体系",
    "characters": "人物规划",
    "volumes": "卷结构",
}


def _normalize_stage_id(stage: str) -> str:
    stage_key = str(stage or "all").strip() or "all"
    return _OUTLINE_STAGE_ALIASES.get(stage_key, stage_key)


def _stage_allowed_keys(stage: str, section: str = "") -> List[str]:
    section_key = str(section or "").strip()
    if section_key in _OUTLINE_SECTION_KEYS:
        return list(_OUTLINE_SECTION_KEYS.get(section_key) or [])
    stage_key = _normalize_stage_id(stage)
    allowed = _OUTLINE_STAGE_KEYS.get(stage_key)
    return list(allowed) if allowed else []


def _clean_raw_ai_text(raw_text: str, max_len: int = 8000) -> str:
    text = re.sub(r"```json\s*\{[\s\S]*?\}\s*```", "", str(raw_text or ""), flags=re.IGNORECASE).strip()
    if not text:
        text = str(raw_text or "").strip()
    return text if len(text) <= max_len else text[: max_len - 1] + "…"


def _build_fallback_patch(stage: str, raw_text: str, section: str = "") -> Dict[str, Any]:
    """解析失败时：将 AI 原始输出写入当前块第一个顶层字段。"""
    keys = _stage_allowed_keys(stage, section)
    if not keys:
        return {}
    first_key = keys[0]
    clean_text = _clean_raw_ai_text(raw_text)
    if not clean_text:
        clean_text = "（AI 输出为空，待人工整理）"

    if first_key in ("全书故事", "完美结局画面"):
        return {first_key: clean_text}
    if first_key == "力量体系":
        return {first_key: [{"名称": "待整理", "描述": clean_text}]}
    if first_key == "卷结构":
        return {
            first_key: {
                "卷一": {
                    "对应章节": "",
                    "主欲望层": "",
                    "本卷故事": clean_text,
                    "主角等级变化": "",
                    "主角处境变化": "",
                    "卷末期待位": "",
                }
            }
        }
    if first_key == "核心人物":
        return {
            first_key: {
                "主角": {"姓名": "待整理", "动机": clean_text, "功能标签": "全局人物"},
                "核心配角": [],
            }
        }
    if first_key == "感情线":
        return {first_key: {"类型": "待整理", "主要感情对象": [], "备注": clean_text}}
    if first_key == "金手指设置":
        return {first_key: {"名称": "待整理", "作用": clean_text, "使用限制": ""}}
    if first_key == "小说信息":
        return {first_key: {"书名": "待整理", "类型": "", "主题": clean_text, "总章节数": 0}}
    if first_key == "叙事骨架":
        return {first_key: {"结构模型": "", "读者欲望入口": [], "选型依据": clean_text}}
    if first_key == "世界背景":
        return {
            first_key: {
                "世界运行规则": clean_text,
                "核心矛盾来源": "",
                "硬限制与代价": "",
                "认知层级": "",
            }
        }
    return {first_key: clean_text}


def _truncate_outline_value(value: Any, max_len: int = 600) -> Any:
    if isinstance(value, str):
        s = value.strip()
        return s if len(s) <= max_len else s[: max_len - 1] + "…"
    if isinstance(value, dict):
        return {k: _truncate_outline_value(v, max(120, max_len // max(1, len(value)))) for k, v in list(value.items())[:20]}
    if isinstance(value, list):
        return [_truncate_outline_value(x, max(80, max_len // 3)) for x in value[:8]]
    return value


def _build_maintain_scope(stage: str = "", section: str = "") -> Dict[str, Any]:
    """构建维护范围说明：输入全量大纲，输出仅允许 patch 的顶层键。"""
    section_key = str(section or "").strip()
    if section_key in _OUTLINE_SECTION_KEYS:
        allowed = _OUTLINE_SECTION_KEYS.get(section_key) or []
        return {
            "模式": "section_patch_only",
            "目标区块": _OUTLINE_SECTION_LABELS.get(section_key, section_key),
            "允许输出的顶层键": allowed,
            "说明": "可阅读完整「大纲草案」理解上下文；AI 填写时 message.outline 只能输出上述顶层键的 patch，禁止输出其它键。",
        }
    stage_key = _normalize_stage_id(stage)
    allowed = _OUTLINE_STAGE_KEYS.get(stage_key)
    if allowed:
        return {
            "模式": "stage_patch_only",
            "当前阶段": stage_key,
            "允许输出的顶层键": allowed,
            "说明": "可阅读完整「大纲草案」理解上下文；AI 填写时 message.outline 只能输出上述顶层键的 patch，禁止输出其它键。",
        }
    return {
        "模式": "full_maintain",
        "说明": "可阅读完整「大纲草案」；按需更新相关字段，避免无意义重复输出未修改内容。",
    }


def _filter_patch_by_section(patch: Dict[str, Any], section: str) -> Dict[str, Any]:
    """按 section 过滤 patch，仅保留当前区块允许的顶层字段。"""
    section_key = str(section or "").strip()
    allowed = _OUTLINE_SECTION_KEYS.get(section_key)
    if not allowed:
        return patch
    allow_set = set(allowed)
    return {k: v for k, v in patch.items() if k in allow_set}


def _filter_patch_by_stage(patch: Dict[str, Any], stage: str) -> Dict[str, Any]:
    """按 stage 过滤 patch，仅保留当前阶段允许的顶层字段。"""
    stage_key = _normalize_stage_id(stage)
    allowed = _OUTLINE_STAGE_KEYS.get(stage_key)
    if not allowed:
        return patch
    allow_set = set(allowed)
    return {k: v for k, v in patch.items() if k in allow_set}


def _is_meaningful_patch_value(key: str, value: Any) -> bool:
    if value is None:
        return False
    if key == "总章节数":
        try:
            return int(value or 0) > 0
        except Exception:
            return False
    if isinstance(value, list):
        return len(value) > 0
    if isinstance(value, dict):
        return len(value) > 0
    return str(value).strip() != ""


def _pick_partial_dict(raw: Any, field_keys: List[str]) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    out: Dict[str, Any] = {}
    for k in field_keys:
        if k not in raw:
            continue
        v = raw.get(k)
        if _is_meaningful_patch_value(k, v):
            out[k] = v
    return out


def _sanitize_novel_info_partial(value: Any) -> Dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    full = _sanitize_novel_info(value)
    out: Dict[str, Any] = {}
    for k in _NOVEL_INFO_KEYS:
        if k not in value:
            continue
        v = full.get(k)
        if _is_meaningful_patch_value(k, v):
            out[k] = v
    return out


def _sanitize_skeleton_partial(value: Any) -> Dict[str, Any]:
    return _pick_partial_dict(value if isinstance(value, dict) else {}, list(_SKELETON_KEYS))


def _sanitize_world_background_partial(value: Any) -> Dict[str, Any]:
    return _pick_partial_dict(value if isinstance(value, dict) else {}, list(_WORLD_BG_KEYS))


def _sanitize_cheat_partial(value: Any) -> Dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    out: Dict[str, Any] = {}
    if "名称" in value or "类型" in value:
        name = str(value.get("名称", value.get("类型", "")) or "").strip()
        if name:
            out["名称"] = name
    if "作用" in value or "触发与交互" in value:
        action = str(value.get("作用", value.get("触发与交互", "")) or "").strip()
        if action:
            out["作用"] = action
    if "使用限制" in value or "硬限制" in value:
        limits = value.get("使用限制", value.get("硬限制", ""))
        limits_str = str(limits or "").strip()
        if limits_str:
            out["使用限制"] = limits_str
    return out


def _sanitize_outline_patch_partial(patch: Any) -> Dict[str, Any]:
    """维护模式增量 patch：只保留 AI 实际给出的有意义子字段。"""
    if not isinstance(patch, dict):
        return {}
    out: Dict[str, Any] = {}
    for k, v in patch.items():
        if k not in _OUTLINE_TOP_WHITELIST:
            continue
        if k == "小说信息":
            partial = _sanitize_novel_info_partial(v)
            if partial:
                out[k] = partial
        elif k == "叙事骨架":
            partial = _sanitize_skeleton_partial(v)
            if partial:
                out[k] = partial
        elif k == "世界背景":
            partial = _sanitize_world_background_partial(v)
            if partial:
                out[k] = partial
        elif k in ("金手指设置", "系统设置"):
            partial = _sanitize_cheat_partial(v)
            if partial:
                out[k] = partial
        elif k == "核心人物" and isinstance(v, dict):
            partial: Dict[str, Any] = {}
            if "主角" in v and isinstance(v.get("主角"), dict):
                hero = _pick_partial_dict(v.get("主角"), list(v.get("主角", {}).keys()))
                if hero:
                    partial["主角"] = hero
            if "核心配角" in v or "配角" in v:
                supports = v.get("核心配角", v.get("配角"))
                if isinstance(supports, list):
                    partial["核心配角"] = supports
            if partial:
                out[k] = partial
        elif k == "感情线" and isinstance(v, dict):
            partial = {}
            if "类型" in v or "感情线类型" in v:
                t = str(v.get("类型", v.get("感情线类型", "")) or "").strip()
                if t:
                    partial["类型"] = t
            if "主要感情对象" in v or "对象" in v or "感情对象" in v:
                targets = v.get("主要感情对象", v.get("对象", v.get("感情对象")))
                if isinstance(targets, list):
                    partial["主要感情对象"] = targets
            if partial:
                out[k] = partial
        elif k == "卷结构" and isinstance(v, dict):
            vols: Dict[str, Any] = {}
            for vk, vv in v.items():
                if not isinstance(vv, dict):
                    continue
                item = _pick_partial_dict(vv, [
                    "对应章节", "主欲望层", "本卷故事", "主角等级变化", "主角处境变化", "卷末期待位",
                ])
                if item:
                    vols[str(vk)] = item
            if vols:
                out[k] = vols
        elif k in ("全书故事", "完美结局画面"):
            text = str(v or "").strip()
            if text:
                out[k] = text
        elif k == "力量体系" and isinstance(v, list) and v:
            out[k] = _sanitize_power_systems(v)
    return out


def _try_recover_outline_patch_from_text(
    text: str,
    *,
    stage: str = "",
    section: str = "",
) -> Dict[str, Any]:
    """尽力从模型输出中恢复 outline patch（JSON 轻微损坏时的兜底）。"""
    parsed = _extract_best_json_object(text, prefer_keys=["type", "message", "outline", "patch"])
    if isinstance(parsed, dict) and parsed:
        parsed = _normalize_work_envelope(parsed)
        msg = parsed.get("message", {}) if isinstance(parsed.get("message", {}), dict) else {}
        raw_outline = msg.get("outline") if isinstance(msg.get("outline"), dict) else parsed.get("outline")
        if isinstance(raw_outline, dict) and raw_outline:
            return _sanitize_outline_patch_partial(raw_outline)
        legacy_patch = parsed.get("patch") if isinstance(parsed.get("patch"), dict) else {}
        if legacy_patch:
            return _sanitize_outline_patch_partial(legacy_patch)
    # 括号平衡扫描：尝试提取内嵌的 小说信息 / 叙事骨架 等对象
    for key in ("小说信息", "叙事骨架", "世界背景", "金手指设置", "核心人物", "感情线", "卷结构"):
        m = re.search(rf'"{re.escape(key)}"\s*:\s*(\{{[\s\S]*?\}})', text)
        if not m:
            continue
        try:
            obj = json.loads(repair_json(m.group(1)))
            if isinstance(obj, dict) and obj:
                return _sanitize_outline_patch_partial({key: obj})
        except Exception:
            continue
    return {}


def _filter_outline_patch(
    patch: Dict[str, Any],
    stage: str = "",
    section: str = "",
    *,
    partial: bool = False,
) -> Dict[str, Any]:
    """统一 patch 过滤：优先 section，其次 stage。"""
    safe = _sanitize_outline_patch_partial(patch) if partial else _sanitize_outline_patch(patch)
    section_key = str(section or "").strip()
    if section_key in _OUTLINE_SECTION_KEYS:
        return _filter_patch_by_section(safe, section_key)
    return _filter_patch_by_stage(safe, stage)


def _is_staged_pipeline_request(req: "OutlineDraftBrainstormRequest") -> bool:
    return str(getattr(req, "pipeline_mode", "") or "").strip().lower() == "staged"


def _is_maintain_pipeline_request(req: "OutlineDraftBrainstormRequest") -> bool:
    """分步导入 / 单区块维护 / 分块维护：允许降级恢复，避免 JSON 小瑕疵直接报错。"""
    mode = str(getattr(req, "pipeline_mode", "") or "").strip().lower()
    if mode in ("staged", "section_maintain", "maintain_patch"):
        return True
    section_key = str(getattr(req, "section", "") or "").strip()
    return bool(section_key and section_key in _OUTLINE_SECTION_KEYS)


def _should_use_maintain_fallback(req: "OutlineDraftBrainstormRequest") -> bool:
    return _is_staged_pipeline_request(req) or _is_maintain_pipeline_request(req)


def _is_section_maintain_preview_only(req: "OutlineDraftBrainstormRequest") -> bool:
    """AI 填写面板：仅返回 patch 供前端预览，用户确认后再 merge。"""
    return str(getattr(req, "pipeline_mode", "") or "").strip().lower() == "section_maintain"


async def _merge_and_yield_work(
    req: "OutlineDraftBrainstormRequest",
    outline_patch: Dict[str, Any],
    message_text: str,
    full_reasoning: str,
    *,
    raw_text: str = "",
    fallback: bool = False,
    fallback_reason: str = "",
):
    """合并 patch 并 yield work 事件；维护/分步模式下 merge 失败会尝试降级 patch。"""
    stage_norm = _normalize_stage_id(req.stage)
    if len(outline_patch) == 0 and _should_use_maintain_fallback(req):
        recovered = _try_recover_outline_patch_from_text(
            raw_text or message_text, stage=req.stage, section=req.section,
        )
        if recovered:
            outline_patch = _filter_outline_patch(
                recovered, req.stage, req.section, partial=True,
            )
            if recovered and not outline_patch:
                fallback = True
                fallback_reason = fallback_reason or "已恢复部分字段，但未命中当前维护范围"
        if len(outline_patch) == 0:
            outline_patch = _build_fallback_patch(req.stage, raw_text or message_text, req.section)
            fallback = True
            fallback_reason = fallback_reason or "输出未命中允许字段，已降级保存"

    if len(outline_patch) == 0:
        yield _sse_payload({"type": "error", "message": "type=work 的 outline 字段结构不合法：未命中当前维护范围允许的白名单顶层字段，请严格按模板字段名输出"})
        return

    yield f"data: {json.dumps({'type': 'stage_progress', 'stage': stage_norm, 'fields_updated': list(outline_patch.keys())}, ensure_ascii=False)}\n\n"

    if _is_section_maintain_preview_only(req):
        work_evt: Dict[str, Any] = {
            "type": "work",
            "preview_only": True,
            "patch": outline_patch,
            "message": {"message": message_text, "outline": outline_patch},
            "reasoning_content": full_reasoning,
        }
        if fallback:
            work_evt["fallback"] = True
            work_evt["fallback_reason"] = fallback_reason
        yield f"data: {json.dumps(work_evt, ensure_ascii=False)}\n\n"
        return

    try:
        merged_resp = merge_outline_draft_session(
            req.draft_id,
            OutlineDraftMergeRequest(
                patch=outline_patch,
                source="brainstorm",
                message="brainstorm_work",
                user_hint=str(req.idea or ""),
            ),
        )
    except HTTPException as e:
        if _should_use_maintain_fallback(req):
            outline_patch = _build_fallback_patch(req.stage, raw_text or message_text or str(e.detail), req.section)
            fallback = True
            fallback_reason = f"合并失败，已降级保存：{e.detail}"
            try:
                merged_resp = merge_outline_draft_session(
                    req.draft_id,
                    OutlineDraftMergeRequest(
                        patch=outline_patch,
                        source="brainstorm_fallback",
                        message="brainstorm_fallback",
                        user_hint=str(req.idea or ""),
                    ),
                )
            except HTTPException as e2:
                yield _sse_payload({"type": "error", "message": e2.detail})
                return
        else:
            yield _sse_payload({"type": "error", "message": e.detail})
            return

    merged_outline = merged_resp.get("outline", {})
    updated_at = merged_resp.get("updated_at", "")
    block_label = _OUTLINE_BLOCK_LABELS.get(stage_norm, stage_norm)
    if fallback:
        first_field = _stage_allowed_keys(req.stage, req.section)
        field_name = first_field[0] if first_field else "本块"
        hint = f"【{block_label}】解析未完全符合模板，已将 AI 原始输出保存到「{field_name}」，可稍后手动整理。"
        if fallback_reason:
            hint = f"{hint}（{fallback_reason}）"
        if not message_text:
            message_text = hint
        elif fallback_reason and fallback_reason not in message_text:
            message_text = f"{message_text}\n{hint}"
    work_evt: Dict[str, Any] = {
        "type": "work",
        "message": {"message": message_text, "outline": merged_outline},
        "updated_at": updated_at,
        "reasoning_content": full_reasoning,
    }
    if fallback:
        work_evt["fallback"] = True
        work_evt["fallback_reason"] = fallback_reason
    yield f"data: {json.dumps(work_evt, ensure_ascii=False)}\n\n"

_NOVEL_INFO_KEYS = {"书名", "类型", "主题", "总章节数"}
_SKELETON_KEYS = {"结构模型", "读者欲望入口", "选型依据"}
_WORLD_BG_KEYS = {"世界运行规则", "核心矛盾来源", "硬限制与代价", "认知层级"}


def _split_level_string(s: str) -> List[str]:
    """把形如 '炼皮、炼骨、换血、金身、不灭' 或 '炼气→筑基→金丹' 的字符串拆成等级名列表。

    优先按『大境界分隔符』→/>/\\/|/空格 切分；若某段含括号标注子境界，则把括号内的子境界作为独立等级名展开。
    """
    if not s:
        return []
    raw = str(s).strip()
    # 先按大境界分隔符切分
    segments = re.split(r"[→\->/\\|\s]+", raw)
    levels: List[str] = []
    for seg in segments:
        seg = seg.strip()
        if not seg:
            continue
        # 提取括号外的主名与括号内的子境界
        m = re.match(r"^([^（(]+)[（(]([^)）]+)[)）]\s*$", seg)
        if m:
            main = m.group(1).strip()
            subs = [x.strip() for x in re.split(r"[、,，；;]+", m.group(2)) if x.strip()]
            # 若 main 自身还含有 '、'，说明是 A、B、C（括号注释） 形式，先展开 main
            main_parts = [x.strip() for x in re.split(r"[、,，；;]+", main) if x.strip()]
            if len(main_parts) > 1:
                # 展开前 N-1 个作为独立大境界，最后一个与 subs 组合
                levels.extend(main_parts[:-1])
                tail = main_parts[-1]
                if subs:
                    levels.extend([f"{tail}·{sub}" for sub in subs])
                else:
                    levels.append(tail)
            elif subs:
                levels.extend([f"{main}·{sub}" if main else sub for sub in subs])
            elif main:
                levels.append(main)
        elif re.search(r"[、,，；;]", seg):
            parts = [p.strip() for p in re.split(r"[、,，；;]+", seg) if p.strip()]
            levels.extend(parts)
        else:
            levels.append(seg)
    return [x for x in levels if x]


def _normalize_power_level_row(item: Dict[str, Any]) -> Dict[str, str]:
    """单条等级行：别名 → 等级名/核心能力/进阶条件/跨级战斗。"""
    return {
        "等级名": str(item.get("等级名") or item.get("名称") or item.get("境界") or item.get("等级") or "").strip(),
        "核心能力": str(item.get("核心能力") or item.get("能力") or item.get("描述") or "").strip(),
        "进阶条件": str(item.get("进阶条件") or item.get("进阶方式") or item.get("进阶") or "").strip(),
        "跨级战斗": str(item.get("跨级战斗") or item.get("跨级") or "").strip(),
    }


def _is_flat_power_level_row(item: Any) -> bool:
    """判断是否为「扁平境界行」（名称+能力/进阶/跨级，无 等级列表）。"""
    if not isinstance(item, dict):
        return False
    raw_levels = item.get("等级列表")
    if isinstance(raw_levels, list) and len(raw_levels) > 0:
        return False
    markers = ("核心能力", "能力", "进阶条件", "进阶方式", "进阶", "跨级战斗", "跨级", "描述")
    return any(str(item.get(k) or "").strip() for k in markers)


def _looks_like_flat_power_level_list(items: List[Any]) -> bool:
    if not isinstance(items, list) or not items:
        return False
    dict_items = [x for x in items if isinstance(x, dict)]
    if not dict_items:
        return False
    flat_rows = [x for x in dict_items if _is_flat_power_level_row(x)]
    return len(flat_rows) >= max(1, len(dict_items))


def _sanitize_power_systems(value: Any) -> Any:
    """力量体系字段规范化，严格对齐 template.json：[{名称, 来源, 等级列表, 通用限制}]。"""
    if not isinstance(value, list):
        return value if value is not None else []
    if not value:
        return []

    # 常见 AI 误输出：整个数组是扁平境界列表（每项 名称=炼气/筑基 + 能力/进阶方式/跨级）
    if _looks_like_flat_power_level_list(value):
        levels: List[Dict[str, str]] = []
        for item in value:
            if not isinstance(item, dict):
                continue
            row = _normalize_power_level_row(item)
            if any(row.values()):
                levels.append(row)
        system_name = ""
        for item in value:
            if isinstance(item, dict) and str(item.get("体系名称") or "").strip():
                system_name = str(item.get("体系名称")).strip()
                break
        first = value[0] if isinstance(value[0], dict) else {}
        return [{
            "名称": system_name or "修炼境界体系",
            "来源": str(first.get("来源", "") or "").strip(),
            "等级列表": levels,
            "通用限制": str(first.get("通用限制") or first.get("限制") or first.get("特点") or "").strip(),
        }]

    out: List[Dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        if _is_flat_power_level_row(item):
            row = _normalize_power_level_row(item)
            out.append({
                "名称": str(item.get("体系名称") or "").strip(),
                "来源": str(item.get("来源", "") or "").strip(),
                "等级列表": [row] if any(row.values()) else [],
                "通用限制": str(item.get("通用限制") or item.get("限制") or item.get("特点") or "").strip(),
            })
            continue

        sys_obj: Dict[str, Any] = {}
        name = item.get("名称") or item.get("体系名称") or item.get("名字") or ""
        sys_obj["名称"] = str(name).strip()
        sys_obj["来源"] = str(item.get("来源", "") or "").strip()
        raw_levels = item.get("等级列表")
        if isinstance(raw_levels, list):
            level_items = []
            for lv in raw_levels:
                if isinstance(lv, dict):
                    level_items.append(_normalize_power_level_row(lv))
                elif isinstance(lv, str) and lv.strip():
                    level_items.append({"等级名": lv.strip(), "核心能力": "", "进阶条件": "", "跨级战斗": ""})
            sys_obj["等级列表"] = level_items
        else:
            raw_flat = item.get("等级序列") or item.get("等级划分") or item.get("等级")
            if isinstance(raw_flat, list):
                sys_obj["等级列表"] = [
                    {"等级名": str(x).strip(), "核心能力": "", "进阶条件": "", "跨级战斗": ""}
                    for x in raw_flat if str(x).strip()
                ]
            elif isinstance(raw_flat, str):
                sys_obj["等级列表"] = [
                    {"等级名": x, "核心能力": "", "进阶条件": "", "跨级战斗": ""}
                    for x in _split_level_string(raw_flat)
                ]
            else:
                sys_obj["等级列表"] = []
        limit = item.get("通用限制") or item.get("限制") or item.get("特点") or ""
        sys_obj["通用限制"] = str(limit).strip()
        out.append(sys_obj)
    return out


_PROTAGONIST_FUNCTION_FALLBACK = ["全局人物"]


def _coerce_function_tags(value: Any, fallback: List[str]) -> List[str]:
    if isinstance(value, list):
        tags = [str(t).strip() for t in value if str(t or "").strip()]
        return tags or list(fallback)
    if isinstance(value, str) and value.strip():
        return [value.strip()]
    return list(fallback)


def _sanitize_protagonist(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    raw = dict(value)
    # 常见同义字段回正
    if "初始动机" in raw and not raw.get("动机"):
        raw["动机"] = raw.get("初始动机")
    if "成长弧线" in raw and not raw.get("等级路线"):
        raw["等级路线"] = raw.get("成长弧线")
    if "核心特质" in raw and not raw.get("性格"):
        raw["性格"] = raw.get("核心特质")
    raw.pop("定位", None)

    out: Dict[str, Any] = {}
    # 对齐提示词 schema：固定字段集合 + 结构化子对象
    out["姓名"] = str(raw.get("姓名", "") or "").strip()
    out["功能标签"] = _coerce_function_tags(raw.get("功能标签"), _PROTAGONIST_FUNCTION_FALLBACK)
    if "全局人物" not in out["功能标签"]:
        out["功能标签"] = ["全局人物"] + out["功能标签"]
    out["核心能力"] = str(raw.get("核心能力", "") or "").strip()
    out["动机"] = str(raw.get("动机", "") or "").strip()
    out["性格"] = str(raw.get("性格", "") or "").strip()
    out["等级路线"] = str(raw.get("等级路线", "") or "").strip()

    init = raw.get("初始状态")
    if isinstance(init, dict):
        out["初始状态"] = {
            "身份": str(init.get("身份", "")).strip(),
            "等级": str(init.get("等级", "")).strip(),
            "处境": str(init.get("处境", "")).strip(),
            "已知能力": str(init.get("已知能力", "")).strip(),
        }
    else:
        out["初始状态"] = {"身份": "", "等级": "", "处境": "", "已知能力": ""}

    term = raw.get("设定终态")
    if isinstance(term, dict):
        out["设定终态"] = {
            "身份": str(term.get("身份", "")).strip(),
            "等级": str(term.get("等级", "")).strip(),
        }
    else:
        out["设定终态"] = {"身份": "", "等级": ""}
    return out


def _sanitize_supporting_character(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    raw = dict(value)
    # 作用 → 与主角关系
    if "作用" in raw and not raw.get("与主角关系"):
        raw["与主角关系"] = raw.get("作用")

    out: Dict[str, Any] = {}
    out["姓名"] = str(raw.get("姓名", "") or "").strip()
    out["功能标签"] = _coerce_function_tags(raw.get("功能标签"), [])
    out["与主角关系"] = str(raw.get("与主角关系", "") or "").strip()

    base = str(raw.get("基础设定", "") or "").strip()
    extras: List[str] = []
    for k in ("角色", "定位", "核心特质"):
        v = raw.get(k)
        if isinstance(v, str) and v.strip():
            extras.append(v.strip())
    if not base and extras:
        base = "；".join(extras)
    elif base and extras:
        base = base + "；" + "；".join(extras)
    out["基础设定"] = base
    return out


def _sanitize_characters(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    out: Dict[str, Any] = {}
    if "主角" in value:
        out["主角"] = _sanitize_protagonist(value.get("主角"))
    supports = value.get("核心配角")
    if supports is None:
        supports = value.get("配角")
    if isinstance(supports, dict):
        supports = [
            {**({"姓名": str(k).strip()} if isinstance(v, dict) else {}), **(v if isinstance(v, dict) else {"基础设定": str(v)})}
            for k, v in supports.items()
        ]
    if isinstance(supports, list):
        out["核心配角"] = [_sanitize_supporting_character(c) for c in supports if isinstance(c, dict)]
    elif supports is not None:
        out["核心配角"] = supports
    # 其它键（如 反派/阵营）一律丢弃——outline_agent.md 不支持，下沉到 note_for_outline
    return out


def _sanitize_romance(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    out = dict(value)
    out["类型"] = str(out.get("类型", "无") or "无").strip() or "无"
    raw = out.get("主要感情对象", [])
    normalized: List[Dict[str, str]] = []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict):
                normalized.append({
                    "姓名": str(item.get("姓名", "") or "").strip(),
                    "与主角关系发展": str(item.get("与主角关系发展", item.get("关系发展", "") or "")).strip(),
                })
            elif isinstance(item, str) and item.strip():
                normalized.append({"姓名": item.strip(), "与主角关系发展": ""})
    out["主要感情对象"] = normalized
    return out


_VOLUME_SYNONYM_MAP = {
    "卷标题": "__drop",       # 卷名应该作为 key，不进入 value
    "卷名": "__drop",
    "卷简介": "本卷故事",
    "核心情节": "本卷故事",
    "章节范围": "对应章节",
    "对应章节数": "对应章节",
    "章节区间": "对应章节",
    "章节": "对应章节",
    "章节跨度": "对应章节",
    "高潮设计": "__note",
    "角色成长": "主角等级变化",
    "欲望层": "主欲望层",
    "欲望等级": "主欲望层",
    "本卷主欲望层": "主欲望层",
    "卷末钩子": "卷末期待位",
    "卷末承接": "卷末期待位",
    "期待位": "卷末期待位",
    "本卷期待位": "卷末期待位",
    "本卷处境变化": "主角处境变化",
    "本卷等级变化": "主角等级变化",
}

_CN_NUM_MAP = {
    "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
    "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
}


def _cn_to_arabic(token: str) -> str:
    s = token.strip()
    if not s:
        return s
    if s.isdigit():
        return s
    if all(c in _CN_NUM_MAP or c in "百千" for c in s):
        total, segment = 0, 0
        for c in s:
            if c == "十":
                segment = (segment or 1) * 10
            elif c == "百":
                segment = (segment or 1) * 100
            elif c == "千":
                segment = (segment or 1) * 1000
            else:
                segment += _CN_NUM_MAP.get(c, 0)
        total += segment
        return str(total) if total > 0 else s
    return s


def _sanitize_volume_item(data: Any) -> Dict[str, Any]:
    if not isinstance(data, dict):
        return data if data is not None else {}
    out: Dict[str, Any] = {}
    extra_notes: List[str] = []
    for k, v in data.items():
        if k in ("对应章节", "主欲望层", "本卷故事", "主角等级变化", "主角处境变化", "卷末期待位"):
            out[k] = v
            continue
        mapped = _VOLUME_SYNONYM_MAP.get(k)
        if mapped == "__drop":
            continue
        if mapped == "__note":
            if isinstance(v, str) and v.strip():
                extra_notes.append(f"[{k}] {v.strip()}")
        elif mapped and not out.get(mapped):
            out[mapped] = v
        # 其它不合法字段丢弃
    if extra_notes:
        base = str(out.get("本卷故事", "") or "").strip()
        if base:
            out["本卷故事"] = base + "（" + "；".join(extra_notes) + "）"
        else:
            out["本卷故事"] = "；".join(extra_notes)
    return out


def _normalize_volume_key(key: str, value: Any) -> str:
    """把形如 '第一卷：入界' / '卷1·入界（1-50章）' 归一为 '卷1·入界' 的顶层 key。

    若 value 中含 卷标题/卷名 而 key 无显式名字部分，则把它并入 key 做补充。
    """
    raw = str(key or "").strip()
    # 从 value 里取 卷标题/卷名 作为备用名字（优先使用 key 自带的名字）
    fallback_name = ""
    if isinstance(value, dict):
        fallback_name = str(value.get("卷标题", value.get("卷名", "")) or "").strip()

    if not raw:
        return raw
    cleaned = re.sub(r"[（(][^)）]*[)）]", "", raw).strip()
    # '第N卷：XXX' → '卷N·XXX'
    m = re.match(r"^第?\s*([一二三四五六七八九十百零〇两\d]+)\s*卷[·：:\s]*(.*)$", cleaned)
    if m:
        num_token, name = m.group(1), m.group(2).strip()
        num = _cn_to_arabic(num_token) or num_token
        name = name or fallback_name
        return f"卷{num}·{name}" if name else f"卷{num}"
    # '卷N·XXX' 直接去空格
    m2 = re.match(r"^卷\s*([一二三四五六七八九十百零〇两\d]+)[·：:\s]*(.*)$", cleaned)
    if m2:
        num_token, name = m2.group(1), m2.group(2).strip()
        num = _cn_to_arabic(num_token) or num_token
        name = name or fallback_name
        return f"卷{num}·{name}" if name else f"卷{num}"
    return cleaned


def _sanitize_volumes(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    out: Dict[str, Any] = {}
    for k, v in value.items():
        new_key = _normalize_volume_key(k, v)
        item = _sanitize_volume_item(v)
        if isinstance(item, dict):
            for req_k in ("对应章节", "主欲望层", "本卷故事", "主角等级变化", "主角处境变化", "卷末期待位"):
                if req_k not in item:
                    item[req_k] = ""
        out[new_key] = item
    return out


def _sanitize_novel_info(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    out: Dict[str, Any] = {k: value.get(k, "") for k in _NOVEL_INFO_KEYS}
    try:
        out["总章节数"] = int(out.get("总章节数") or 0)
    except Exception:
        out["总章节数"] = 0
    out["书名"] = str(out.get("书名", "") or "").strip()
    out["类型"] = str(out.get("类型", "") or "").strip()
    out["主题"] = str(out.get("主题", "") or "").strip()
    return out


def _sanitize_skeleton(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    out: Dict[str, Any] = {
        "结构模型": value.get("结构模型", ""),
        "读者欲望入口": value.get("读者欲望入口", []),
        "选型依据": value.get("选型依据", ""),
    }
    out["结构模型"] = str(out.get("结构模型", "") or "").strip()
    out["选型依据"] = str(out.get("选型依据", "") or "").strip()
    entry = out.get("读者欲望入口", [])
    if isinstance(entry, str):
        entry = [x.strip() for x in re.split(r"[、,，；;]+", entry) if x.strip()]
    if isinstance(entry, list):
        out["读者欲望入口"] = [str(x).strip() for x in entry if str(x).strip()]
    else:
        out["读者欲望入口"] = []
    return out


def _sanitize_world_background(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    out: Dict[str, Any] = {}
    for k in _WORLD_BG_KEYS:
        out[k] = str(value.get(k, "") or "").strip()
    return out


def _sanitize_cheat(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    name = value.get("名称", value.get("类型", ""))
    action = value.get("作用", value.get("触发与交互", ""))
    limits = value.get("使用限制", value.get("硬限制", ""))
    return {
        "名称": str(name or "").strip(),
        "作用": str(action or "").strip(),
        "使用限制": str(limits or "").strip(),
    }


def _sanitize_outline_patch(patch: Any) -> Dict[str, Any]:
    """把 AI patch 中的常见字段漂移回正到 outline_agent.md 严格 schema。

    规则：
    - 丢弃非白名单顶层键；
    - 力量体系 / 核心人物 / 感情线 / 卷结构 做结构化归一；
    - 其它顶层字段原样透传（prompt 已强约束）。
    """
    if not isinstance(patch, dict):
        return {}
    out: Dict[str, Any] = {}
    for k, v in patch.items():
        if k not in _OUTLINE_TOP_WHITELIST:
            continue
        if k == "小说信息":
            out[k] = _sanitize_novel_info(v)
        elif k == "叙事骨架":
            out[k] = _sanitize_skeleton(v)
        elif k == "世界背景":
            out[k] = _sanitize_world_background(v)
        elif k == "金手指设置":
            out[k] = _sanitize_cheat(v)
        elif k == "力量体系":
            out[k] = _sanitize_power_systems(v)
        elif k == "核心人物":
            out[k] = _sanitize_characters(v)
        elif k == "感情线":
            out[k] = _sanitize_romance(v)
        elif k == "卷结构":
            out[k] = _sanitize_volumes(v)
        else:
            out[k] = v
    return out


class OutlineDraftMergeRequest(BaseModel):
    patch: Dict[str, Any] = {}
    source: str = "unknown"  # wizard|brainstorm|deconstruct|user
    message: str = ""
    user_hint: str = ""  # 用于判断卷结构整表替换 vs 增量合并


def _load_outline_draft_session(draft_id: str) -> Dict[str, Any]:
    fp = _safe_outline_draft_file(draft_id)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="draft session 不存在")
    try:
        with open(fp, "r", encoding="utf-8") as f:
            return json.load(f)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取 draft session 失败：{e}")


def _save_outline_draft_session(draft_id: str, payload: Dict[str, Any]) -> str:
    fp = _safe_outline_draft_file(draft_id)
    try:
        atomic_write_json(fp, payload)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存 draft session 失败：{e}")
    return fp


@app.post("/api/outline_draft/session/create")
def create_outline_draft_session():
    draft_id = _new_draft_id()
    now = datetime.now().isoformat()
    payload = {
        "draft_id": draft_id,
        "locks": {},
        "history": [],
        "created_at": now,
        "updated_at": now,
    }
    _save_outline_draft_session(draft_id, payload)
    # outline 正文由 brainstorm_sessions/outline_draft_outlines/<draft_id>_latest.json 维护
    try:
        _save_outline_draft_outline_snapshot(draft_id, DEFAULT_OUTLINE_TEMPLATE, now)
    except HTTPException:
        raise
    return {"draft_id": draft_id, "outline": DEFAULT_OUTLINE_TEMPLATE, "updated_at": payload["updated_at"]}


@app.get("/api/outline_draft/sessions")
def list_outline_draft_sessions():
    """
    列出本机所有「实时大纲」构思（draft 会话）。
    仅返回存在 session 文件的构思，避免下拉出现无法加载的孤儿记录。
    """
    ids = _list_outline_draft_session_ids()
    items: List[Dict[str, Any]] = []
    for did in ids:
        outline = _load_outline_draft_outline_latest(did) or {}
        raw_name = ""
        try:
            raw_name = (outline.get("小说信息", {}) or {}).get("书名", "") or outline.get("书名", "") or ""
        except Exception:
            raw_name = ""
        novel_name = str(raw_name or "").replace("《", "").replace("》", "").strip()
        items.append({"draft_id": did, "novel_name": novel_name, "mtime": _draft_mtime(did)})
    items.sort(key=lambda x: float(x.get("mtime") or 0.0), reverse=True)
    return {"drafts": items}


@app.get("/api/outline_draft/session/{draft_id}")
def get_outline_draft_session(draft_id: str):
    data = _load_outline_draft_session(draft_id)
    # 兼容：旧版 session 里存过 outline；新版只以 outline_latest 为准
    latest = _load_outline_draft_outline_latest(draft_id)
    outline = latest if isinstance(latest, dict) and latest else data.get("outline", {})
    return {"draft_id": data.get("draft_id", draft_id), "outline": outline, "updated_at": data.get("updated_at", "")}


@app.delete("/api/outline_draft/session/{draft_id}")
def delete_outline_draft_session(draft_id: str):
    """
    删除指定构思（draft_id）对应的本地持久化文件。
    注意：这是本地开发/单机工作流接口，不做回收站。
    """
    return {"success": True, **_delete_outline_draft_files(draft_id)}


@app.get("/api/outline_draft/session/{draft_id}/chat")
def get_outline_draft_chat(draft_id: str):
    return _load_outline_draft_chat(draft_id)


@app.get("/api/outline_draft/session/{draft_id}/reasoning")
def get_outline_draft_reasoning(draft_id: str):
    return _load_outline_draft_reasoning(draft_id)


@app.get("/api/outline_draft/session/{draft_id}/outline_latest")
def get_outline_draft_outline_latest(draft_id: str):
    """从本地文件读取最新 outline（优先 latest 文件；不存在则回退 session outline）。"""
    data = _load_outline_draft_outline_latest(draft_id)
    if isinstance(data, dict) and data:
        return {"draft_id": draft_id, "outline": data}
    session = _load_outline_draft_session(draft_id)
    return {"draft_id": session.get("draft_id", draft_id), "outline": session.get("outline", {})}


@app.post("/api/outline_draft/session/{draft_id}/chat/save")
def save_outline_draft_chat(draft_id: str, body: OutlineDraftChatSaveRequest):
    if str(body.draft_id or "").strip() and body.draft_id != draft_id:
        raise HTTPException(status_code=400, detail="draft_id 不一致")
    msgs = body.messages if isinstance(body.messages, list) else []
    cleaned: List[Dict[str, Any]] = []
    for m in msgs[-200:]:
        if not isinstance(m, dict):
            continue
        kind = str(m.get("kind", "") or "").strip()
        if kind == "maintain_stream":
            cleaned.append({
                "kind": "maintain_stream",
                "id": str(m.get("id", "") or "")[:80],
                "stage": str(m.get("stage", "all") or "all")[:40],
                "stageLabel": str(m.get("stageLabel", "") or "")[:80],
                "userHint": str(m.get("userHint", "") or "")[:2000],
                "thinking": str(m.get("thinking", "") or "")[:6000],
                "streamText": str(m.get("streamText", "") or "")[:16000],
                "summary": str(m.get("summary", "") or "")[:8000],
                "applied": bool(m.get("applied")),
                "running": False,
            })
            continue
        role = str(m.get("role", "") or "").strip()
        if role not in ("user", "assistant"):
            continue
        content = str(m.get("content", "") or "")
        item: Dict[str, Any] = {"role": role, "content": content[:8000]}
        if m.get("id"):
            item["id"] = str(m.get("id"))[:80]
        if m.get("status"):
            item["status"] = str(m.get("status"))[:20]
        cleaned.append(item)
    payload = {
        "draft_id": draft_id,
        "messages": cleaned,
        "context_summary": str(body.context_summary or "")[:1000],
        "updated_at": datetime.now().isoformat(),
    }
    _save_outline_draft_chat(draft_id, payload)
    return {"success": True, "draft_id": draft_id, "updated_at": payload["updated_at"]}


@app.post("/api/outline_draft/session/{draft_id}/merge")
def merge_outline_draft_session(draft_id: str, body: OutlineDraftMergeRequest):
    data = _load_outline_draft_session(draft_id)
    # outline 正文以 outline_latest 为准；旧版可能还存在 session.outline，作为兼容回退
    latest = _load_outline_draft_outline_latest(draft_id)
    outline = latest if isinstance(latest, dict) and latest else data.get("outline", DEFAULT_OUTLINE_TEMPLATE)
    locks = data.get("locks", {}) if isinstance(data.get("locks", {}), dict) else {}
    patch = body.patch or {}
    if isinstance(patch, dict) and str(body.source or "") != "import_clear_preview":
        hint_text = str(body.user_hint or body.message or "")
        patch = _apply_character_block_prune_intent(
            patch,
            user_hint=hint_text,
            ai_summary=hint_text,
        )
        patch = _expand_character_list_patch(
            outline,
            patch,
            user_hint=hint_text,
            ai_summary=hint_text,
        )
        patch = _sanitize_outline_patch_partial(patch)
    # 锁仅支持顶层字段（后续可扩展到 jsonpath）
    blocked = [k for k in patch.keys() if locks.get(k)]
    if blocked:
        raise HTTPException(status_code=400, detail=f"字段已锁定，禁止覆盖：{', '.join(blocked)}")
    if str(body.source or "") == "import_clear_preview":
        merged = json.loads(json.dumps(DEFAULT_OUTLINE_TEMPLATE, ensure_ascii=False))
        if isinstance(patch, dict):
            for k, v in patch.items():
                if k in merged:
                    merged[k] = v
    else:
        merged = _replace_outline_top_fields(outline, patch, user_hint=str(body.user_hint or body.message or ""))
    hist = data.get("history", [])
    if not isinstance(hist, list):
        hist = []
    hist.append({
        "at": datetime.now().isoformat(),
        "source": body.source,
        "message": body.message,
        "patch": patch,
    })
    data["history"] = hist[-50:]
    data["updated_at"] = datetime.now().isoformat()
    _save_outline_draft_session(draft_id, data)
    # 持久化一份“原始 outline JSON”快照到 brainstorm_sessions/outline_draft_outlines
    try:
        _save_outline_draft_outline_snapshot(draft_id, merged, data["updated_at"])
    except HTTPException:
        raise
    return {"draft_id": draft_id, "outline": merged, "updated_at": data["updated_at"]}


def _extract_first_json_object(text: str) -> Dict[str, Any]:
    raw = (text or "").strip()
    if not raw:
        return {}
    def _coerce_dict(x: Any) -> Dict[str, Any]:
        """兼容模型把 JSON 再包一层引号：\"{...}\" 或双层包裹。"""
        cur: Any = x
        for _ in range(2):
            if isinstance(cur, dict):
                return cur
            if isinstance(cur, str):
                s = cur.strip()
                if not s:
                    return {}
                try:
                    cur = json.loads(s)
                    continue
                except Exception:
                    return {}
            return {}
        return cur if isinstance(cur, dict) else {}
    # 优先解析完整文本
    try:
        obj = json.loads(raw)
        return _coerce_dict(obj)
    except Exception:
        pass
    # 兼容 ```json ... ``` 包裹
    fence = re.search(r"```(?:json)?\s*(\{[\s\S]*\})\s*```", raw, flags=re.IGNORECASE)
    if fence:
        try:
            obj = json.loads(fence.group(1))
            return _coerce_dict(obj)
        except Exception:
            pass
    # 兜底：截取首个大括号对象
    start = raw.find("{")
    end = raw.rfind("}")
    if start >= 0 and end > start:
        try:
            obj = json.loads(raw[start:end + 1])
            return _coerce_dict(obj)
        except Exception:
            return {}
    return {}


def _extract_last_fenced_json(text: str) -> Dict[str, Any]:
    raw = (text or "").strip()
    if not raw:
        return {}
    matches = list(re.finditer(r"```json\s*(\{[\s\S]*?\})\s*```", raw, flags=re.IGNORECASE))
    if not matches:
        return {}
    block = matches[-1].group(1)
    try:
        obj = json.loads(block)
        if isinstance(obj, dict):
            return obj
        # 兼容 fenced 里还是字符串：```json "{...}" ```
        if isinstance(obj, str):
            try:
                obj2 = json.loads(obj.strip())
                return obj2 if isinstance(obj2, dict) else {}
            except Exception:
                return {}
        return {}
    except Exception:
        return {}


def _extract_best_json_object(text: str, prefer_keys: Optional[List[str]] = None) -> Dict[str, Any]:
    """更鲁棒的 JSON 提取：
    - 允许前后夹杂文本
    - 允许多段 ```json ... ```
    - 允许 JSON 被引号包裹成字符串（最多解包两层）
    - 允许输出里出现多个 JSON 对象：优先选择包含 prefer_keys 的对象
    """
    raw = (text or "").strip()
    if not raw:
        return {}
    prefer = [k for k in (prefer_keys or []) if isinstance(k, str) and k.strip()]

    def _loads_lenient(s: str) -> Any:
        """尽量把 LLM 输出解析为 Python 对象：
        1) 标准 JSON
        2) JSON5（允许尾逗号/单引号等）
        3) json_repair 自动修复（返回可解析 JSON 字符串）
        """
        raw_s = (s or "").strip()
        if not raw_s:
            raise ValueError("empty")
        try:
            return json.loads(raw_s)
        except Exception:
            pass
        try:
            return json5.loads(raw_s)
        except Exception:
            pass
        # repair_json 返回的是 JSON 字符串
        fixed = repair_json(raw_s)
        return json.loads(fixed)

    def _unwrap_dict(x: Any) -> Dict[str, Any]:
        cur: Any = x
        for _ in range(2):
            if isinstance(cur, dict):
                return cur
            if isinstance(cur, str):
                s = cur.strip()
                if not s:
                    return {}
                try:
                    cur = _loads_lenient(s)
                    continue
                except Exception:
                    return {}
            return {}
        return cur if isinstance(cur, dict) else {}

    def _score(d: Dict[str, Any]) -> int:
        if not isinstance(d, dict) or not d:
            return 0
        if not prefer:
            return 1
        return sum(1 for k in prefer if k in d)

    candidates: List[Dict[str, Any]] = []

    # 1) 全文直接 parse
    try:
        obj = _loads_lenient(raw)
        d = _unwrap_dict(obj)
        if d:
            candidates.append(d)
    except Exception:
        pass

    # 2) 提取所有 fenced json 段
    for m in re.finditer(r"```json\s*([\s\S]*?)\s*```", raw, flags=re.IGNORECASE):
        block = (m.group(1) or "").strip()
        if not block:
            continue
        try:
            obj = _loads_lenient(block)
            d = _unwrap_dict(obj)
            if d:
                candidates.append(d)
        except Exception:
            # 有些模型会把 fenced 内容写成“...{...}...”，再走兜底括号提取
            pass

    # 3) 大括号平衡扫描：提取所有“平衡的 { ... }”子串逐个尝试 json.loads
    starts: List[int] = []
    depth = 0
    for i, ch in enumerate(raw):
        if ch == "{":
            if depth == 0:
                starts.append(i)
            depth += 1
        elif ch == "}":
            if depth > 0:
                depth -= 1
                if depth == 0 and starts:
                    start = starts.pop()
                    snippet = raw[start:i + 1]
                    if len(snippet) < 2:
                        continue
                    try:
                        obj = _loads_lenient(snippet)
                        d = _unwrap_dict(obj)
                        if d:
                            candidates.append(d)
                    except Exception:
                        continue

    if not candidates:
        return {}
    # 优先选择带 type 的 envelope（避免误选 message 子对象）
    def _pick_key(d: Dict[str, Any]) -> tuple[int, int, int]:
        has_type = 1 if isinstance(d, dict) and "type" in d else 0
        score = _score(d)
        size = len(json.dumps(d, ensure_ascii=False))
        return (has_type, score, size)
    best = max(candidates, key=_pick_key)
    return best


def _normalize_work_envelope(parsed: Dict[str, Any]) -> Dict[str, Any]:
    """把常见结构漂移修正到统一 envelope：
    {type, message:{message, outline}}
    - 允许 message 是字符串
    - 允许 outline 放在顶层
    """
    if not isinstance(parsed, dict):
        return {}
    out = dict(parsed)
    msg = out.get("message", {})
    if isinstance(msg, str):
        msg = {"message": msg}
    elif not isinstance(msg, dict):
        msg = {}
    # outline 容错：message.outline 优先；否则用顶层 outline
    if not isinstance(msg.get("outline", None), dict):
        top_outline = out.get("outline", None)
        if isinstance(top_outline, dict):
            msg["outline"] = top_outline
    out["message"] = msg
    return out


def _build_brainstorm_messages(req: BrainstormRequest) -> List[Dict[str, str]]:
    max_history = max(4, min(int(req.max_history or 12), 30))
    trimmed = req.messages[-max_history:]
    chat_lines = []
    for m in trimmed:
        role = "用户" if m.role == "user" else "助手"
        content = str(m.content or "").strip()
        if content:
            chat_lines.append(f"{role}: {content}")

    skill_path = _agent_prompt_file("brainstorm_analysis_skill.md")
    system_prompt = ""
    try:
        with open(skill_path, "r", encoding="utf-8") as f:
            system_prompt = f.read().strip()
    except Exception:
        system_prompt = (
            "你是“网文创作问卷共创助手”。"
            "请先给出结构化分析，再给出可执行建议，语言直接、口语化、面向网文创作。"
            "你必须输出两部分："
            "第一部分是可读的 Markdown（分小标题和列表）。"
            "第二部分是一个 ```json 代码块，字段必须包含："
            "should_apply、draft_fill、note_for_outline、context_summary、confidence、analysis_points、missing_questions。"
            "除这两部分外不要输出其它内容。"
        )
    refs: List[Dict[str, str]] = []
    for item in req.reference_materials or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name", "") or "").strip()[:120]
        content = str(item.get("content", "") or "").strip()
        if not content:
            continue
        refs.append({
            "name": name or "未命名参考文本",
            "content": content[:6000]
        })
    filtered_answers = _pick_ai_managed_answers(req.current_answers)
    user_prompt = {
        "任务说明": [
            "结合上下文理解用户真实诉求，给出可直接回填问卷的答案。",
            "严格遵守系统提示里的「维护字段白名单」——只在 17 个开题卡/世界骨架字段里做 draft_fill；白名单外的细节一律写入 note_for_outline。",
            "若信息不足，先尽量填充高置信字段，低置信字段留空字符串。",
            "Markdown正文请至少包含：『需求拆解』『建议配置』『待确认问题』三个小节。",
            "若提供了参考文本，先做“拆书分析（结构/节奏/爽点机制）”，再做“创新迁移”，禁止复写原文措辞。"
        ],
        "上下文摘要": req.context_summary,
        "历史对话": chat_lines,
        "参考文本": refs,
        "当前问卷（仅 AI 维护的 17 字段，下游 Agent 会处理其它字段）": filtered_answers,
        "JSON字段要求": {
            "should_apply": "布尔值。若当前信息足够形成可执行问卷草案则为 true，否则 false。",
            "draft_fill": "对象。仅允许 17 个白名单键（按问卷节分组）；白名单外的键请丢弃并改写入 note_for_outline；未 should_apply 或无变更则返回空对象 {}。",
            "note_for_outline": "字符串。白名单外的创作洞察（代价机制、分层投放、伏笔密度、反派层次、钩子排布等）全部沉淀到这里，由下游大纲/卷纲/块纲 Agent 自决。",
            "context_summary": "下一轮使用的压缩摘要，<= 150 字",
            "confidence": "high|medium|low",
            "analysis_points": ["最多5条关键判断"],
            "missing_questions": ["最多3个关键追问"],
            "deconstruction_cards": [
                {
                    "id": "card_1",
                    "title": "拆书观察点",
                    "insight": "参考文本里的结构洞察",
                    "migration": "迁移到当前项目的创新写法",
                    "suggested_fill": {"八、叙事骨架选型": {"长篇结构模型": "递进阶梯拼图式"}}
                }
            ]
        },
        "本轮新增想法": req.idea,
    }
    ctx, fmt_rules, _task = split_payload_for_direct(
        user_prompt,
        context_keys=[
            "任务说明", "上下文摘要", "历史对话", "参考文本",
            "当前问卷（仅 AI 维护的 17 字段，下游 Agent 会处理其它字段）",
        ],
        task_keys=["本轮新增想法"],
    )
    idea = str(req.idea or "").strip()
    user_task = idea
    if idea:
        user_task = f"【本轮新增想法】\n{idea}\n\n请结合上文上下文给出分析与可回填问卷草案。"
    return build_direct_llm_messages(
        system_skill=system_prompt,
        context_data=ctx,
        format_rules=fmt_rules,
        user_task=user_task,
    )


@app.get("/api/questionnaire")
def get_questionnaire():
    return {"content": nm.get_questionnaire()}


@app.get("/api/questionnaire/brainstorm/session/{session_id}")
def load_brainstorm_session(session_id: str):
    fp = _safe_session_file(session_id)
    if not os.path.exists(fp):
        return {"session_id": session_id, "messages": [], "context_summary": "", "last_fill": {}}
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取脑洞会话失败：{e}")
    return {
        "session_id": session_id,
        "messages": data.get("messages", []),
        "context_summary": data.get("context_summary", ""),
        "last_fill": data.get("last_fill", {}),
        "updated_at": data.get("updated_at", ""),
    }


@app.post("/api/questionnaire/brainstorm/session/save")
def save_brainstorm_session(body: BrainstormSessionSaveRequest):
    fp = _safe_session_file(body.session_id)
    payload = {
        "session_id": body.session_id,
        "messages": body.messages,
        "context_summary": body.context_summary,
        "last_fill": body.last_fill if isinstance(body.last_fill, dict) else {},
        "updated_at": datetime.now().isoformat(),
    }
    try:
        atomic_write_json(fp, payload)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存脑洞会话失败：{e}")
    return {"success": True, "path": fp}


@app.delete("/api/questionnaire/brainstorm/session/{session_id}")
def delete_brainstorm_session(session_id: str):
    fp = _safe_session_file(session_id)
    try:
        if os.path.exists(fp):
            os.remove(fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"删除脑洞会话失败：{e}")
    return {"success": True}


@app.post("/api/questionnaire/brainstorm")
def brainstorm_questionnaire(req: BrainstormRequest):
    messages = _build_brainstorm_messages(req)
    try:
        router = DeepSeekRouterClient(novel_dir=None)
        client = router._get_client_for_agent("questionnaire_brainstorm")
        raw = client._complete_sync(messages)
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=format_llm_exception_message(
                e, context="global", agent_name="questionnaire_brainstorm",
            ),
        )

    parsed = _extract_last_fenced_json(raw) or _extract_first_json_object(raw)
    clean_reply = re.sub(r"```json\s*\{[\s\S]*?\}\s*```", "", raw, flags=re.IGNORECASE).strip()
    if not parsed:
        return {
            "assistant_reply": clean_reply or "我先记录了你的想法。你可以再补一句“主角起点 + 世界规则 + 终局目标”，我就能一键回填。",
            "should_apply": False,
            "draft_fill": {},
            "note_for_outline": "",
            "context_summary": req.context_summary,
            "confidence": "low",
            "analysis_points": [],
            "missing_questions": [],
            "deconstruction_cards": [],
        }

    # 三保险：模型可能逃逸白名单，后端再过滤一遍
    safe_draft = _pick_ai_managed_answers(parsed.get("draft_fill", {}))
    raw_cards = parsed.get("deconstruction_cards", []) or []
    safe_cards = []
    if isinstance(raw_cards, list):
        for c in raw_cards:
            if not isinstance(c, dict):
                continue
            filtered = _pick_ai_managed_answers(c.get("suggested_fill", {}))
            safe_cards.append({**c, "suggested_fill": filtered})
    return {
        "assistant_reply": clean_reply,
        "should_apply": bool(parsed.get("should_apply", False)) and bool(safe_draft),
        "draft_fill": safe_draft,
        "note_for_outline": str(parsed.get("note_for_outline", "") or "").strip(),
        "context_summary": str(parsed.get("context_summary", req.context_summary) or "").strip(),
        "confidence": str(parsed.get("confidence", "medium") or "medium"),
        "analysis_points": parsed.get("analysis_points", []),
        "missing_questions": parsed.get("missing_questions", []),
        "deconstruction_cards": safe_cards,
    }


@app.post("/api/questionnaire/brainstorm/stream")
def brainstorm_questionnaire_stream(req: BrainstormRequest):
    messages = _build_brainstorm_messages(req)
    novel_dir = _novel_dir_for_llm_mapping(req.novel_name)

    async def stream():
        yield f"data: {json.dumps({'type': 'thinking', 'message': 'AI 正在分析你的需求...'}, ensure_ascii=False)}\n\n"
        full_parts: List[str] = []
        reasoning_parts: List[str] = []
        t0 = datetime.now()
        request_started = False
        try:
            router = DeepSeekRouterClient(novel_dir=None)
            client = router._get_client_for_agent("questionnaire_brainstorm")
            request_started = True
            async for piece in _iterate_blocking_stream(
                lambda: client.iter_stream_text_parts(messages),
            ):
                reasoning = piece.get("reasoning") or ""
                if reasoning:
                    reasoning_parts.append(reasoning)
                    yield f"data: {json.dumps({'type': 'thinking_delta', 'delta': reasoning}, ensure_ascii=False)}\n\n"
                delta = piece.get("content") or ""
                if not delta:
                    continue
                full_parts.append(delta)
                yield f"data: {json.dumps({'type': 'delta', 'delta': delta}, ensure_ascii=False)}\n\n"
        except Exception as e:
            detail = format_llm_exception_message(
                e, context="global", agent_name="questionnaire_brainstorm",
            )
            yield _sse_payload({"type": "error", "message": detail})
            return

        full_text = "".join(full_parts).strip()
        parsed = _extract_last_fenced_json(full_text) or _extract_first_json_object(full_text)
        assistant_reply = re.sub(r"```json\s*\{[\s\S]*?\}\s*```", "", full_text, flags=re.IGNORECASE).strip()
        # 三保险：模型可能逃逸白名单，后端再过滤一遍
        raw_draft = parsed.get("draft_fill", {}) if isinstance(parsed, dict) else {}
        safe_draft = _pick_ai_managed_answers(raw_draft)
        raw_cards = (parsed.get("deconstruction_cards", []) or []) if isinstance(parsed, dict) else []
        safe_cards: List[Dict[str, Any]] = []
        if isinstance(raw_cards, list):
            for c in raw_cards:
                if not isinstance(c, dict):
                    continue
                filtered = _pick_ai_managed_answers(c.get("suggested_fill", {}))
                safe_cards.append({**c, "suggested_fill": filtered})
        result = {
            "type": "result",
            "assistant_reply": assistant_reply,
            "should_apply": (bool(parsed.get("should_apply", False)) if isinstance(parsed, dict) else False) and bool(safe_draft),
            "draft_fill": safe_draft,
            "note_for_outline": str(parsed.get("note_for_outline", "") or "").strip() if isinstance(parsed, dict) else "",
            "context_summary": (parsed.get("context_summary", req.context_summary) if isinstance(parsed, dict) else req.context_summary) or req.context_summary,
            "confidence": (parsed.get("confidence", "medium") if isinstance(parsed, dict) else "medium") or "medium",
            "analysis_points": parsed.get("analysis_points", []) if isinstance(parsed, dict) else [],
            "missing_questions": parsed.get("missing_questions", []) if isinstance(parsed, dict) else [],
            "deconstruction_cards": safe_cards,
            "reasoning_content": "".join(reasoning_parts).strip(),
        }
        yield _sse_payload(result)

    return _sse_stream(stream())


class OutlineDraftBrainstormRequest(BaseModel):
    draft_id: str
    idea: str = ""
    messages: List[BrainstormMessage] = []
    context_summary: str = ""
    max_history: int = 12
    reference_materials: List[Dict[str, str]] = []
    stage: str = "all"  # block1|cheat|power|characters|romance|volumes|all
    section: str = ""  # info|skeleton|story|ending|world|cheat|power|characters|romance|volumes
    novel_name: str = ""
    pipeline_mode: str = ""  # staged|section_maintain|maintain_patch
    pipeline_context: str = ""  # 分步工作流：问卷/导入原文，每步注入


def _normalize_outline_reference_materials(
    materials: Optional[List[Dict[str, str]]],
    *,
    max_content: int = 6000,
) -> List[Dict[str, str]]:
    refs: List[Dict[str, str]] = []
    for item in materials or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name", "") or "").strip()[:120]
        content = str(item.get("content", "") or "").strip()
        if not content:
            continue
        refs.append({"name": name or "未命名参考文本", "content": content[:max_content]})
    return refs


def _build_pipeline_source_context(
    req: "OutlineDraftBrainstormRequest",
    refs: List[Dict[str, str]],
) -> Dict[str, Any]:
    """问卷 / 导入原文 / 上传参考（user2 原始参考材料）。"""
    pipeline_ctx = str(getattr(req, "pipeline_context", "") or "").strip()
    if not pipeline_ctx:
        idea = str(req.idea or "").strip()
        if "【原始参考材料" in idea:
            pipeline_ctx = idea
    ctx_summary = str(req.context_summary or "").strip()
    out: Dict[str, Any] = {}
    if pipeline_ctx:
        out["问卷或导入原文"] = pipeline_ctx[:12000] + ("…" if len(pipeline_ctx) > 12000 else "")
    if ctx_summary:
        out["上下文摘要"] = ctx_summary[:1000]
    if refs:
        out["参考文本"] = refs
    return out


def _format_outline_schema_reference(allowed_keys: List[str], *, patch_target: str = "message.outline") -> str:
    """生成 template.json 字段结构说明段。"""
    schema_slice = _build_schema_slice_for_keys(allowed_keys)
    if not schema_slice:
        return ""
    schema_text = json.dumps(schema_slice, ensure_ascii=False, indent=2)
    return (
        "【字段结构参考（template.json）】\n"
        f"{patch_target} 中 patch 的子字段名、嵌套层级、含义须与下列 Schema 一致；"
        "模板文字是填写说明与示例，不要原样照抄占位说明。\n"
        f"{schema_text}"
    ).strip()


def _format_outline_system2_rules(
    maintain_scope: Dict[str, Any],
    *,
    title: str,
    output_structure: str,
    allowed_keys: Optional[List[str]] = None,
    include_schema: bool = True,
) -> str:
    """system2：维护范围说明 + Schema 模板 + 输出结构约束。"""
    scope_text = json.dumps(maintain_scope, ensure_ascii=False, indent=2)
    parts = [
        f"{title}\n\n",
        f"【维护范围】\n{scope_text}\n",
    ]
    keys = allowed_keys if allowed_keys is not None else list(maintain_scope.get("允许输出的顶层键") or [])
    if include_schema and keys:
        schema_block = _format_outline_schema_reference(keys, patch_target="message.outline")
        if schema_block:
            parts.append(f"\n{schema_block}\n")
    parts.append(f"\n【输出结构】\n{output_structure.strip()}")
    return "".join(parts).strip()


def _format_outline_draw_rules(
    *,
    section_label: str,
    allowed_keys: List[str],
) -> str:
    """抽卡专用 system2：与 AI 填写的 message.outline 约束分离，强调一次输出 3 张卡。"""
    keys = [str(k).strip() for k in (allowed_keys or []) if str(k).strip()]
    allowed_text = "、".join(keys) if keys else "见下方 Schema"
    schema_block = _format_outline_schema_reference(keys, patch_target="cards[].patch")
    return (
        "【抽卡 · 输出约束】\n\n"
        f"目标区块：{section_label}\n"
        f"每张卡片的 patch 只允许包含顶层键：{allowed_text}\n"
        "可阅读 user1「大纲草案」理解全书上下文；禁止输出其它顶层键。\n"
        "禁止 type:work / type:chating；禁止只输出单个 patch 或单张卡。\n\n"
        f"{schema_block}\n\n"
        "【输出结构 · 一次回复必须含 3 张卡】\n"
        "只输出一个 JSON，type 固定为 cards，cards 数组长度必须为 3：\n"
        '{"type":"cards","cards":[\n'
        '  {"id":"a","title":"方向A（互异钩子）","summary":"1-2句","patch":{仅允许顶层键及其子字段}},\n'
        '  {"id":"b","title":"方向B（与A明显不同）","summary":"1-2句","patch":{...}},\n'
        '  {"id":"c","title":"方向C（与A/B均不同）","summary":"1-2句","patch":{...}}\n'
        "]}\n\n"
        "硬性要求：\n"
        "1) 一次输出同时给出 a、b、c 三张卡，禁止分次、禁止仅 1 张；\n"
        "2) 三卡 title / summary / patch 须互异（如：保守迭代 / 强化爽点 / 反差创新）；\n"
        "3) 每个 patch 是非空对象，字段名与 Schema 一致；\n"
        "4) 除 JSON 外不要输出任何其它文字。"
    ).strip()


def _load_outline_draw_system_skill() -> str:
    skill_path = _agent_prompt_file("outline_draw_skill.md")
    try:
        with open(skill_path, "r", encoding="utf-8") as f:
            return f.read().strip()
    except Exception:
        return (
            "你是网文大纲创意抽卡助手。基于当前大纲草案，为指定结构块一次生成 3 个互异方向。\n"
            "只输出 type:cards，cards 长度必须为 3，每张含 id/title/summary/patch。"
        )


def _build_outline_user2_payload(
    req: "OutlineDraftBrainstormRequest",
    *,
    refs: List[Dict[str, str]],
    history: Optional[List[Dict[str, str]]] = None,
    include_history: bool = False,
    state_snapshot: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """user2：用户指令、问卷/上传材料、hint 等本轮输入。"""
    payload: Dict[str, Any] = {}
    user_msg = str(req.idea or "").strip()
    if user_msg:
        payload["用户指令"] = user_msg
    source_ctx = _build_pipeline_source_context(req, refs)
    if source_ctx:
        payload["原始参考材料"] = source_ctx
    if include_history and history:
        payload["会话历史"] = history
    if state_snapshot:
        payload["状态快照"] = state_snapshot
    return payload


def _load_outline_stage_system_skill(stage_norm: str, fallback: str = "") -> str:
    """system1：阶段 skill（人设 / 负责内容 / 创作指导）。"""
    skill_file = _OUTLINE_STAGE_SKILL_FILES.get(stage_norm)
    if skill_file:
        skill_path = _agent_prompt_file(skill_file)
        try:
            with open(skill_path, "r", encoding="utf-8") as f:
                return f.read().strip()
        except Exception:
            pass
    return fallback


def _outline_draft_job_snapshot(draft_id: str) -> Dict[str, Any]:
    with _outline_draft_jobs_lock:
        cur = _outline_draft_jobs.get(draft_id) or {}
        return dict(cur)


def _outline_draft_job_update(draft_id: str, patch: Dict[str, Any]) -> Dict[str, Any]:
    with _outline_draft_jobs_lock:
        cur = dict(_outline_draft_jobs.get(draft_id) or {})
        cur.update(patch or {})
        _outline_draft_jobs[draft_id] = cur
        return dict(cur)


def _outline_draft_job_append_event(draft_id: str, evt: Dict[str, Any]) -> Dict[str, Any]:
    with _outline_draft_jobs_lock:
        cur = dict(_outline_draft_jobs.get(draft_id) or {})
        seq = int(cur.get("seq", 0) or 0) + 1
        event = {"seq": seq, **(evt if isinstance(evt, dict) else {"type": "delta", "delta": str(evt)})}
        events = list(cur.get("events", [])) if isinstance(cur.get("events", []), list) else []
        events.append(event)
        if len(events) > 400:
            events = events[-400:]
        cur["seq"] = seq
        cur["last_event"] = event
        cur["events"] = events
        _outline_draft_jobs[draft_id] = cur
        return dict(cur)


def _build_outline_draft_brainstorm_messages(req: OutlineDraftBrainstormRequest) -> tuple[List[Dict[str, str]], Dict[str, Any]]:
    """构建大纲共创分层 messages，并返回当前 draft outline 供 merge 使用。"""
    # 读取当前 draft
    data = _load_outline_draft_session(req.draft_id)
    current_outline = data.get("outline", DEFAULT_OUTLINE_TEMPLATE)

    # history 从本地持久化聊天文件读取（而不是用前端临时 messages）
    saved_chat = _load_outline_draft_chat(req.draft_id)
    raw_msgs = saved_chat.get("messages", []) if isinstance(saved_chat.get("messages", []), list) else []
    max_history = max(4, min(int(req.max_history or 12), 200))
    trimmed_msgs = raw_msgs[-max_history:]
    history: List[Dict[str, str]] = []
    for m in trimmed_msgs:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role", "") or "").strip()
        if role not in ("user", "assistant"):
            continue
        content = str(m.get("content", "") or "").strip()
        if not content:
            continue
        history.append({"role": role, "content": content})

    skill_path = _agent_prompt_file("outline_draft_brainstorm_skill.md")
    stage_key = str(req.stage or "all").strip() or "all"
    hint_for_infer = str(req.idea or "").strip()
    stage_norm = _infer_maintain_stage_from_hint(hint_for_infer, _normalize_stage_id(stage_key))
    section_key = str(req.section or "").strip()
    pipeline_mode = str(req.pipeline_mode or "").strip().lower()
    is_staged_pipeline = pipeline_mode == "staged" and stage_norm in _OUTLINE_STAGE_SKILL_FILES
    is_section_maintain = pipeline_mode == "section_maintain" and section_key in _OUTLINE_SECTION_KEYS
    is_maintain_patch = pipeline_mode == "maintain_patch" and stage_norm in _OUTLINE_STAGE_KEYS and stage_norm != "all"

    if is_staged_pipeline:
        skill_path = _agent_prompt_file(_OUTLINE_STAGE_SKILL_FILES[stage_norm])
    elif is_section_maintain or is_maintain_patch:
        skill_path = _agent_prompt_file("outline_section_maintain_skill.md")

    system_prompt = ""
    try:
        with open(skill_path, "r", encoding="utf-8") as f:
            system_prompt = f.read().strip()
    except Exception:
        system_prompt = (
            "你是“网文大纲动态维护助手”。你要基于用户输入与当前大纲草案，决定本轮是闲聊答疑还是更新大纲。"
            "你只允许输出一个 JSON 对象：{type:'chating', message:{message}} 或 {type:'work', message:{message, outline}}。"
            "除 JSON 外不要输出任何其它内容。"
        )

    refs = _normalize_outline_reference_materials(req.reference_materials)

    total_chapters = 0
    try:
        total_chapters = int((current_outline.get("小说信息") or {}).get("总章节数") or 0)
    except Exception:
        total_chapters = 0
    volume_count = 0
    try:
        volume_count = len((current_outline.get("卷结构") or {}).keys())
    except Exception:
        volume_count = 0
    has_full_story = bool(str(current_outline.get("全书故事") or "").strip())
    has_structure_model = bool(((current_outline.get("叙事骨架") or {}).get("结构模型") or "").strip())

    # stage 决定分块维护范围；pipeline_mode=staged 时使用阶段 skill + 精简上下文
    volume_trigger_hit = (has_full_story or bool((req.idea or "").strip())) and volume_count == 0 and (
        total_chapters > 0 or has_structure_model
    )

    outline_raw = _load_outline_draft_outline_latest(req.draft_id) or current_outline
    outline_json = _enrich_outline_for_ai_context(outline_raw)

    maintain_scope = _build_maintain_scope(stage_norm, section_key if is_section_maintain else "")
    allowed_keys = maintain_scope.get("允许输出的顶层键") or []
    allowed_keys_text = "、".join(allowed_keys) if allowed_keys else "无"

    # user1：仅当前大纲草案
    user_context = {"大纲草案": outline_json}

    patch_output_rules = (
        f"只允许在 message.outline 中输出以下顶层键：{allowed_keys_text}。\n"
        "outline 必须是 patch（仅目标字段），禁止输出完整大纲或未修改的其它区块内容。\n"
        "对象型字段（如 小说信息/叙事骨架/世界背景/金手指/核心人物/感情线/卷结构）只输出用户要求修改的子字段；"
        "未修改的子字段不要出现在 JSON 中，禁止用空字符串、0、空数组占位。\n"
        "输出一个 JSON：{type:'chating', message:{message}} 或 {type:'work', message:{message, outline}}；除 JSON 外不要输出其它内容。"
    )
    section_panel_output_rules = (
        f"只允许在 message.outline 中输出以下顶层键：{allowed_keys_text}。\n"
        "outline 必须是 patch（仅目标字段），禁止输出完整大纲或未修改的其它区块内容。\n"
        "对象型字段只输出用户要求修改的子字段；未修改子字段不要出现，禁止空字符串/0/空数组占位。\n"
        "【AI 填写面板】用户有修改/优化意图时，必须 type:work 直接给出 patch，禁止 chating 追问。"
        "若用户未给具体目标值（如只说「改书名」），须阅读 user1 大纲草案自行推断合理新值后写回，message 中简述依据。\n"
        "仅当用户纯答疑、不要求改字段时，才可用 type:chating。\n"
        "输出一个 JSON：{type:'chating', message:{message}} 或 {type:'work', message:{message, outline}}；除 JSON 外不要输出其它内容。"
    )
    general_output_rules = (
        "根据 user2 中的用户指令更新大纲草案；字段名须与标准大纲结构一致，禁止自创字段。\n"
        "按需输出 patch，避免无意义重复未修改内容。\n"
        "输出一个 JSON：{type:'chating', message:{message}} 或 {type:'work', message:{message, outline}}；除 JSON 外不要输出其它内容。"
    )

    state_snapshot = {
        "stage": stage_key,
        "total_chapters": total_chapters,
        "has_structure_model": has_structure_model,
        "has_full_story": has_full_story,
        "volume_count": volume_count,
        "volume_trigger_hit": volume_trigger_hit,
    }

    allowed_keys_list = list(maintain_scope.get("允许输出的顶层键") or [])

    if is_staged_pipeline:
        format_rules = _format_outline_system2_rules(
            maintain_scope,
            title="【分步工作流 · 维护与输出约束】",
            output_structure=(
                "可阅读 user1 大纲草案与 user2 原始参考材料理解全书上下文；本步输出仍只能是本块 patch。\n"
                + patch_output_rules
            ),
            allowed_keys=allowed_keys_list,
        )
        user2 = _build_outline_user2_payload(req, refs=refs)
    elif is_section_maintain:
        format_rules = _format_outline_system2_rules(
            maintain_scope,
            title="【单区块维护 · AI 填写面板（单次提交）】",
            output_structure=(
                "可阅读 user1 大纲草案与 user2 原始参考材料理解上下文；禁止输出维护范围外的顶层键。\n"
                + section_panel_output_rules
            ),
            allowed_keys=allowed_keys_list,
        )
        user2 = _build_outline_user2_payload(req, refs=refs)
    elif is_maintain_patch:
        format_rules = _format_outline_system2_rules(
            maintain_scope,
            title="【分块维护 · 维护与输出约束】",
            output_structure=patch_output_rules,
            allowed_keys=allowed_keys_list,
        )
        user2 = _build_outline_user2_payload(
            req,
            refs=refs,
            history=history,
            include_history=True,
            state_snapshot=state_snapshot,
        )
    else:
        format_rules = _format_outline_system2_rules(
            maintain_scope,
            title="【大纲维护 · 输出约束】",
            output_structure=general_output_rules,
        )
        user2 = _build_outline_user2_payload(
            req,
            refs=refs,
            history=history,
            include_history=True,
            state_snapshot=state_snapshot,
        )

    messages = build_direct_llm_messages(
        system_skill=system_prompt,
        context_data=user_context,
        format_rules=format_rules,
        user_task=json_context(user2),
    )
    return messages, current_outline


@app.post("/api/outline_draft/brainstorm/start")
def start_outline_draft_brainstorm(req: OutlineDraftBrainstormRequest):
    draft_id = str(req.draft_id or "").strip()
    if not draft_id:
        raise HTTPException(status_code=400, detail="draft_id 不能为空")
    cur = _outline_draft_job_snapshot(draft_id)
    if cur.get("running"):
        raise HTTPException(status_code=409, detail="该草案已有脑洞任务在执行，请稍后")

    started_at = datetime.now().isoformat()
    _outline_draft_job_update(draft_id, {
        "draft_id": draft_id,
        "running": True,
        "started_at": started_at,
        "finished_at": "",
        "seq": 0,
        "last_event": {"seq": 0, "type": "thinking", "message": "AI 正在维护大纲草案..."},
        "events": [],
        "error": "",
    })

    def _worker():
        try:
            resp = outline_draft_brainstorm_stream(req)
            stream_iter = getattr(resp, "body_iterator", None)
            if stream_iter is None:
                raise RuntimeError("brainstorm stream 初始化失败")

            async def _consume():
                buf = ""
                async for chunk in stream_iter:
                    try:
                        text = chunk.decode("utf-8", errors="ignore") if isinstance(chunk, (bytes, bytearray)) else str(chunk)
                    except Exception:
                        text = str(chunk)
                    buf += str(text or "")
                    lines = buf.split("\n")
                    buf = lines.pop() if lines else ""
                    for line in lines:
                        if not line.startswith("data: "):
                            continue
                        payload = line[6:].strip()
                        if not payload:
                            continue
                        try:
                            evt = json.loads(payload)
                        except Exception:
                            continue
                        _outline_draft_job_append_event(draft_id, evt)
                if buf.startswith("data: "):
                    payload = buf[6:].strip()
                    if payload:
                        try:
                            evt = json.loads(payload)
                            _outline_draft_job_append_event(draft_id, evt)
                        except Exception:
                            pass

            import asyncio
            asyncio.run(_consume())
        except Exception as e:
            detail = format_agent_pipeline_error(
                e, agent_name="outline_draft_brainstorm", context="global",
            )
            _outline_draft_job_update(draft_id, {
                "last_event": {"type": "error", "message": f"脑洞后台任务失败：{detail}"},
                "error": detail,
            })
        finally:
            _outline_draft_job_update(draft_id, {
                "running": False,
                "finished_at": datetime.now().isoformat(),
            })

    threading.Thread(target=_worker, name=f"outline-draft-brainstorm-{draft_id}", daemon=True).start()
    return {"started": True, "draft_id": draft_id, "started_at": started_at}


@app.get("/api/outline_draft/brainstorm/status/{draft_id}")
def get_outline_draft_brainstorm_status(draft_id: str, from_seq: int = 0):
    did = str(draft_id or "").strip()
    if not did:
        raise HTTPException(status_code=400, detail="draft_id 不能为空")
    cur = _outline_draft_job_snapshot(did)
    if not cur:
        return {"draft_id": did, "running": False, "seq": 0, "last_event": {}, "events": [], "error": ""}
    events = cur.get("events", []) if isinstance(cur.get("events", []), list) else []
    try:
        fs = max(0, int(from_seq or 0))
    except Exception:
        fs = 0
    delta_events = [e for e in events if int(e.get("seq", 0) or 0) > fs]
    out = dict(cur)
    out["events"] = delta_events
    return out


@app.post("/api/outline_draft/brainstorm/stream")
def outline_draft_brainstorm_stream(req: OutlineDraftBrainstormRequest):
    try:
        messages, _ = _build_outline_draft_brainstorm_messages(req)
    except HTTPException as e:
        return _sse_stream(iter([_sse_payload({"type": "error", "message": e.detail})]))

    novel_dir = _novel_dir_for_llm_mapping(req.novel_name)
    # Trace 只复用已经交给模型的消息，不重新构建提示词，也不影响流式请求。
    system_prompt = "\n\n".join(
        str(message.get("content") or "")
        for message in messages
        if isinstance(message, dict) and message.get("role") == "system"
    )
    user_text = next(
        (
            str(message.get("content") or "")
            for message in reversed(messages)
            if isinstance(message, dict) and message.get("role") == "user"
        ),
        "",
    )

    async def stream():
        yield f"data: {json.dumps({'type': 'thinking', 'message': 'AI 正在维护大纲草案...'}, ensure_ascii=False)}\n\n"
        full_parts: List[str] = []
        reasoning_parts: List[str] = []
        t0 = datetime.now()
        request_started = False
        model_meta: Dict[str, Any] = {}
        try:
            router = DeepSeekRouterClient(novel_dir=None)
            client = router._get_client_for_agent("outline_draft_brainstorm")
            request_started = True
            model_meta = {
                "model": getattr(client, "model", ""),
                "timeout": getattr(client, "timeout", None),
                "max_tokens": getattr(client, "max_tokens", None),
                "model_series": getattr(client, "model_series", "openai_compat"),
                "use_max_completion_tokens": getattr(client, "use_max_completion_tokens", False),
                "temperature": getattr(client, "temperature", None),
                "stream": True,
                "thinking": getattr(client, "thinking", {}),
            }
            async for piece in _iterate_blocking_stream(
                lambda: client.iter_stream_text_parts(messages),
            ):
                reasoning = piece.get("reasoning") or ""
                if reasoning:
                    reasoning_parts.append(reasoning)
                    yield f"data: {json.dumps({'type': 'thinking_delta', 'delta': reasoning}, ensure_ascii=False)}\n\n"
                delta = piece.get("content") or ""
                if not delta:
                    continue
                full_parts.append(delta)
                yield f"data: {json.dumps({'type': 'delta', 'delta': delta}, ensure_ascii=False)}\n\n"
        except Exception as e:
            detail = format_agent_pipeline_error(
                e, step="", agent_name="outline_draft_brainstorm", context="global",
            )
            yield _sse_payload({"type": "error", "message": f"{detail}，请重新尝试"})
            if request_started:
                try:
                    dt = (datetime.now() - t0).total_seconds() * 1000
                    append_agent_trace(
                        WORKSPACE_ROOT,
                        agent="brainstorm",
                        kind="outline_draft_brainstorm_stream",
                        novel_name=req.novel_name or "",
                        chapter_number=None,
                        request={
                            "system_prompt": system_prompt,
                            "user_text": user_text,
                            "draft_id": req.draft_id,
                            "stage": req.stage,
                            "idea": req.idea,
                            "messages": [m.dict() if hasattr(m, "dict") else m for m in (req.messages or [])],
                            "context_summary": req.context_summary,
                            "max_history": req.max_history,
                            "reference_materials": req.reference_materials,
                        },
                        response={"error": str(e), "reasoning_content": "".join(reasoning_parts).strip()},
                        status="error",
                        duration_ms=dt,
                        error=str(e),
                        extra_meta=model_meta,
                    )
                except Exception:
                    pass
            return

        full_text = "".join(full_parts).strip()
        full_reasoning = "".join(reasoning_parts).strip()
        staged = _is_staged_pipeline_request(req)
        maintain_resilient = _is_maintain_pipeline_request(req)
        use_resilient_merge = staged or maintain_resilient
        use_partial_patch = maintain_resilient
        parsed = _extract_best_json_object(full_text, prefer_keys=["type", "message", "outline", "patch", "needs_input"])
        if not isinstance(parsed, dict):
            if use_resilient_merge:
                async for evt in _merge_and_yield_work(
                    req, {}, "", full_reasoning, raw_text=full_text,
                    fallback=True, fallback_reason="模型输出未包含可解析 JSON",
                ):
                    yield evt
                return
            yield _sse_payload({"type": "error", "message": "模型输出未包含可解析 JSON 对象"})
            return
        # 更清晰的报错：模型输出里看似有 JSON，但格式错误导致解析失败（parsed 会是 {}）
        if parsed == {} and re.search(r"\"type\"\s*:", full_text):
            if use_resilient_merge:
                recovered = _try_recover_outline_patch_from_text(full_text, stage=req.stage, section=req.section)
                if recovered:
                    patch = _filter_outline_patch(recovered, req.stage, req.section, partial=use_partial_patch)
                    async for evt in _merge_and_yield_work(
                        req, patch, "", full_reasoning, raw_text=full_text,
                        fallback=len(patch) == 0,
                        fallback_reason="JSON 部分损坏，已尽力恢复" if patch else "JSON 格式错误无法解析",
                    ):
                        yield evt
                    return
                async for evt in _merge_and_yield_work(
                    req, {}, "", full_reasoning, raw_text=full_text,
                    fallback=True, fallback_reason="JSON 格式错误无法解析",
                ):
                    yield evt
                return
            yield _sse_payload({"type": "error", "message": "模型输出包含 JSON 但无法解析（常见原因：多余/缺失括号、逗号位置错误、字段层级错位）。请确保只输出一个合法 JSON 对象。"})
            return

        parsed = _normalize_work_envelope(parsed)

        msg_type = str(parsed.get("type", "") or "").strip()
        msg = parsed.get("message", {}) if isinstance(parsed.get("message", {}), dict) else {}
        message_text = str(msg.get("message", "") or "").strip()

        # 兼容旧协议：模型仍输出 {patch, note_for_outline,...} 或 Markdown+```json patch```
        if not msg_type and isinstance(parsed.get("patch", None), dict):
            raw_patch = parsed.get("patch", {}) if isinstance(parsed.get("patch", {}), dict) else {}
            patch = _filter_outline_patch(raw_patch, req.stage, req.section, partial=use_partial_patch)
            legacy_reply = re.sub(r"```json\s*\{[\s\S]*?\}\s*```", "", full_text, flags=re.IGNORECASE).strip()
            message_text = legacy_reply or "已根据你的输入更新大纲。"
            async for evt in _merge_and_yield_work(
                req, patch, message_text, full_reasoning, raw_text=full_text,
                fallback=use_resilient_merge and len(patch) == 0,
                fallback_reason="legacy patch 未命中允许字段" if use_resilient_merge else "",
            ):
                yield evt
            if full_reasoning:
                try:
                    _append_outline_draft_reasoning(
                        req.draft_id, role="assistant", text=full_reasoning,
                        stage=req.stage, kind="brainstorm",
                    )
                except Exception:
                    pass
            return

        if msg_type == "chating":
            if staged:
                async for evt in _merge_and_yield_work(
                    req, {}, message_text, full_reasoning, raw_text=full_text,
                    fallback=True, fallback_reason="模型返回闲聊而非 work",
                ):
                    yield evt
                return
            yield f"data: {json.dumps({'type': 'chating', 'message': {'message': message_text}, 'reasoning_content': full_reasoning}, ensure_ascii=False)}\n\n"
            if full_reasoning:
                try:
                    _append_outline_draft_reasoning(
                        req.draft_id,
                        role="assistant",
                        text=full_reasoning,
                        stage=req.stage,
                        kind="brainstorm",
                    )
                except Exception:
                    pass
            if request_started:
                try:
                    dt = (datetime.now() - t0).total_seconds() * 1000
                    append_agent_trace(
                        WORKSPACE_ROOT,
                        agent="brainstorm",
                        kind="outline_draft_brainstorm_stream",
                        novel_name=req.novel_name or "",
                        chapter_number=None,
                        request={
                            "system_prompt": system_prompt,
                            "user_text": user_text,
                            "draft_id": req.draft_id,
                            "stage": req.stage,
                            "idea": req.idea,
                            "messages": [m.dict() if hasattr(m, "dict") else m for m in (req.messages or [])],
                            "context_summary": req.context_summary,
                            "max_history": req.max_history,
                            "reference_materials": req.reference_materials,
                        },
                        response={"type": "chating", "message": {"message": message_text}, "full_text": full_text, "reasoning_content": full_reasoning},
                        status="success",
                        duration_ms=dt,
                        extra_meta=model_meta,
                    )
                except Exception:
                    pass
            return

        if msg_type != "work":
            if staged:
                async for evt in _merge_and_yield_work(
                    req, {}, message_text, full_reasoning, raw_text=full_text,
                    fallback=True, fallback_reason=f"未知输出类型：{msg_type or '空'}",
                ):
                    yield evt
                return
            if maintain_resilient and message_text:
                yield f"data: {json.dumps({'type': 'chating', 'message': {'message': message_text}, 'reasoning_content': full_reasoning}, ensure_ascii=False)}\n\n"
                return
            yield _sse_payload({"type": "error", "message": "模型输出有误，请重新尝试"})
            return

        raw_outline = msg.get("outline", None)
        if not isinstance(raw_outline, dict):
            raw_outline = parsed.get("outline", None)
        if not isinstance(raw_outline, dict) or len(raw_outline) == 0:
            if use_resilient_merge:
                recovered = _try_recover_outline_patch_from_text(full_text, stage=req.stage, section=req.section)
                if recovered:
                    outline_patch = _filter_outline_patch(recovered, req.stage, req.section, partial=use_partial_patch)
                    async for evt in _merge_and_yield_work(
                        req, outline_patch, message_text, full_reasoning, raw_text=full_text,
                        fallback=len(outline_patch) == 0,
                        fallback_reason="work.outline 为空，已从输出中恢复部分字段" if outline_patch else "work 缺少 outline 对象",
                    ):
                        yield evt
                    if full_reasoning:
                        try:
                            _append_outline_draft_reasoning(
                                req.draft_id, role="assistant", text=full_reasoning,
                                stage=req.stage, kind="brainstorm",
                            )
                        except Exception:
                            pass
                    return
                async for evt in _merge_and_yield_work(
                    req, {}, message_text, full_reasoning, raw_text=full_text,
                    fallback=True, fallback_reason="work 缺少 outline 对象",
                ):
                    yield evt
                return
            yield _sse_payload({"type": "error", "message": "type=work 必须在 message.outline（或顶层 outline）中给出非空对象（完整大纲 JSON）"})
            return
        outline_patch = _filter_outline_patch(raw_outline, req.stage, req.section, partial=use_partial_patch)
        async for evt in _merge_and_yield_work(
            req, outline_patch, message_text, full_reasoning, raw_text=full_text,
            fallback=use_resilient_merge and len(outline_patch) == 0,
            fallback_reason="outline 未命中当前块允许字段" if use_resilient_merge else "",
        ):
            yield evt
        if full_reasoning:
            try:
                _append_outline_draft_reasoning(
                    req.draft_id, role="assistant", text=full_reasoning,
                    stage=req.stage, kind="brainstorm",
                )
            except Exception:
                pass
        return

    return _sse_stream(stream())


class OutlineDraftExecuteRequest(BaseModel):
    draft_id: str
    system_action: Dict[str, Any] = {}
    context_summary: str = ""
    reference_materials: List[Dict[str, str]] = []
    pipeline_context: str = ""
    novel_name: str = ""


@app.post("/api/outline_draft/execute/stream")
def outline_draft_execute_stream(req: OutlineDraftExecuteRequest):
    """执行层：将 Agent 确认的 system_action 转为大纲维护流（默认 stage=all）。"""
    draft_id = str(req.draft_id or "").strip()
    if not draft_id:
        raise HTTPException(status_code=400, detail="draft_id 不能为空")
    sa = req.system_action if isinstance(req.system_action, dict) else {}
    params = sa.get("params") if isinstance(sa.get("params"), dict) else {}
    stage = str(params.get("stage") or "all").strip() or "all"
    section = str(params.get("section") or "").strip()
    user_hint = str(params.get("user_hint") or sa.get("user_hint") or "").strip()
    if not user_hint:
        raise HTTPException(status_code=400, detail="system_action.params.user_hint 不能为空")
    stage = _infer_maintain_stage_from_hint(user_hint, stage)
    pipeline_mode = str(params.get("pipeline_mode") or "").strip().lower()
    if not pipeline_mode:
        if section:
            pipeline_mode = "section_maintain"
        elif stage != "all":
            pipeline_mode = "maintain_patch"
    brainstorm_req = OutlineDraftBrainstormRequest(
        draft_id=draft_id,
        idea=user_hint,
        stage=stage,
        section=section,
        pipeline_mode=pipeline_mode,
        messages=[],
        context_summary=req.context_summary,
        reference_materials=req.reference_materials,
        pipeline_context=str(req.pipeline_context or "").strip(),
        novel_name=req.novel_name,
    )
    return outline_draft_brainstorm_stream(brainstorm_req)


class OutlineDraftAgentChatRequest(BaseModel):
    draft_id: str
    message: str
    history: List[Dict[str, str]] = []
    context_summary: str = ""
    max_history: int = 12
    novel_name: str = ""


def _outline_draft_outline_summary(outline: Dict[str, Any]) -> Dict[str, Any]:
    """聊天层轻量上下文：字段填充概况 + 关键文本摘要。"""
    o = outline if isinstance(outline, dict) else {}
    sk = o.get("叙事骨架") if isinstance(o.get("叙事骨架"), dict) else {}
    vols = o.get("卷结构") if isinstance(o.get("卷结构"), dict) else {}
    return {
        "书名": str((o.get("小说信息") or {}).get("书名") or "").strip(),
        "类型": str((o.get("小说信息") or {}).get("类型") or "").strip(),
        "结构模型": str(sk.get("结构模型") or "").strip(),
        "全书故事_摘要": str(o.get("全书故事") or "").strip()[:400],
        "卷数": len(vols.keys()),
        "已填块": {
            "block1": bool(str(o.get("全书故事") or "").strip() and str(sk.get("结构模型") or "").strip()),
            "cheat": bool(str(o.get("金手指设置") or o.get("系统设置") or "").strip()),
            "power": bool(o.get("力量体系")),
            "characters": bool(o.get("核心人物")),
            "romance": bool(o.get("感情线")),
            "volumes": len(vols.keys()) >= 3,
        },
    }


def _decode_partial_json_string(raw: str) -> str:
    """解码流式 JSON 中可能尚未闭合的字符串值。"""
    out: List[str] = []
    i = 0
    while i < len(raw):
        ch = raw[i]
        if ch == "\\" and i + 1 < len(raw):
            n = raw[i + 1]
            if n == "n":
                out.append("\n")
            elif n == "t":
                out.append("\t")
            elif n == "r":
                out.append("\r")
            elif n == '"':
                out.append('"')
            elif n == "\\":
                out.append("\\")
            elif n == "/":
                out.append("/")
            elif n == "u" and i + 5 < len(raw):
                try:
                    out.append(chr(int(raw[i + 2 : i + 6], 16)))
                    i += 5
                except Exception:
                    out.append(n)
            else:
                out.append(n)
            i += 2
            continue
        if ch == '"':
            break
        out.append(ch)
        i += 1
    return "".join(out)


def _extract_streaming_json_string_field(full_text: str, field: str, prev_len: int = 0) -> tuple[str, int]:
    """从流式 JSON 文本中提取某字符串字段的新增可见内容。"""
    text = str(full_text or "")
    m = re.search(rf'"{re.escape(field)}"\s*:\s*"', text)
    if not m:
        return "", prev_len
    decoded = _decode_partial_json_string(text[m.end() :])
    if len(decoded) <= prev_len:
        return "", prev_len
    return decoded[prev_len:], len(decoded)


def _parse_outline_draft_agent_response(full_text: str) -> tuple[str, Dict[str, Any]]:
    parsed = _extract_best_json_object(full_text, prefer_keys=["message", "system_action", "phase"]) or {}
    display = str(parsed.get("message") or "").strip()
    if not display:
        display = re.sub(r"```json\s*\{[\s\S]*?\}\s*```", "", full_text, flags=re.IGNORECASE).strip()
    if not display:
        display = str(full_text or "").strip() or "（无回复内容）"

    system_action = None
    sa = parsed.get("system_action")
    if isinstance(sa, dict):
        action = str(sa.get("action") or "").strip()
        if action == "maintain_outline":
            params = sa.get("params") if isinstance(sa.get("params"), dict) else {}
            stage = str(params.get("stage") or "all").strip() or "all"
            user_hint = str(params.get("user_hint") or "").strip()
            mode = str(params.get("mode") or "maintain").strip() or "maintain"
            if user_hint:
                system_action = {
                    "action": "maintain_outline",
                    "params": {"stage": stage, "user_hint": user_hint, "mode": mode},
                }

    phase = str(parsed.get("phase") or "").strip().lower()
    aa = parsed.get("agent_action") if isinstance(parsed.get("agent_action"), dict) else {}
    questions = aa.get("questions") if isinstance(aa.get("questions"), list) else []
    questions = [str(q).strip() for q in questions if str(q).strip()]

    if system_action and phase != "ready":
        phase = "ready"

    meta: Dict[str, Any] = {
        "phase": phase or ("ready" if system_action else "clarifying"),
        "intent_reason": str(parsed.get("intent_reason") or "").strip(),
        "system_action": system_action,
        "agent_action": {
            "confirm_title": str(aa.get("confirm_title") or ("维护大纲" if system_action else "")).strip(),
            "confirm_summary": str(aa.get("confirm_summary") or "").strip(),
            "questions": questions,
            "status": "ready" if system_action else ("awaiting_input" if questions else "clarifying"),
        },
        "questions": questions,
    }
    return display, meta


def _build_outline_draft_agent_messages(req: OutlineDraftAgentChatRequest) -> List[Dict[str, str]]:
    draft_id = str(req.draft_id or "").strip()
    outline_json = DEFAULT_OUTLINE_TEMPLATE
    if draft_id and _outline_draft_exists(draft_id):
        try:
            data = _load_outline_draft_session(draft_id)
            current_outline = data.get("outline", DEFAULT_OUTLINE_TEMPLATE)
        except HTTPException:
            current_outline = DEFAULT_OUTLINE_TEMPLATE
        outline_json = _load_outline_draft_outline_latest(draft_id) or current_outline

    history: List[Dict[str, str]] = []
    for m in (req.history or [])[-max(4, min(int(req.max_history or 12), 200)):]:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "").strip()
        if role not in ("user", "assistant"):
            continue
        content = str(m.get("content") or "").strip()
        if content:
            history.append({"role": role, "content": content})

    skill_path = _agent_prompt_file("outline_draft_agent_skill.md")
    system_prompt = ""
    try:
        with open(skill_path, "r", encoding="utf-8") as f:
            system_prompt = f.read().strip()
    except Exception:
        system_prompt = (
            "你是大纲共创 Agent。只输出一个 JSON：message + phase + 可选 system_action(maintain_outline)。"
            "不要直接输出 outline patch。"
        )

    # user1：完整大纲草案（template.json 结构 + 已有数据）
    user_context = {"大纲草案": _enrich_outline_for_ai_context(outline_json)}

    # system2：输出结构 + 辅助上下文（不放 user2，避免挤占用户输入）
    aux_lines: List[str] = [
        "只输出一个 JSON 对象（字段见 system skill）。",
        "message 必须为 Markdown：先基于 user1「大纲草案」做简要现状分析（已完成块、关键缺口、逻辑风险），"
        "再给出建议、追问或执行计划；风格对标章节工作台 Agent（分析 + 指导，避免空泛寒暄）。",
        "默认 stage=all；仅当用户明确指定块时才改 stage。",
        "闲聊/追问时 phase=clarifying，不输出 system_action。",
    ]
    block_summary = _outline_draft_outline_summary(outline_json)
    if block_summary:
        aux_lines.append("【结构块完成度】\n" + json.dumps(block_summary, ensure_ascii=False, indent=2))
    ctx_summary = str(req.context_summary or "").strip()
    if ctx_summary:
        aux_lines.append(f"【上下文摘要】\n{ctx_summary}")
    if history:
        aux_lines.append("【会话历史】\n" + json.dumps(history, ensure_ascii=False, indent=2))

    format_rules = _format_outline_system2_rules(
        {
            "模式": "agent_intent_only",
            "说明": "只输出意图 JSON，禁止在回复中直接输出 outline/patch；维护由执行层完成。",
        },
        title="【Agent 输出约束】",
        output_structure="\n\n".join(aux_lines),
    )

    # user2：仅本轮用户输入
    user_msg = str(req.message or "").strip()

    messages = build_direct_llm_messages(
        system_skill=system_prompt,
        context_data=user_context,
        format_rules=format_rules,
        user_task=user_msg,
    )
    return messages


@app.post("/api/outline_draft/agent/chat/stream")
def outline_draft_agent_chat_stream(req: OutlineDraftAgentChatRequest):
    user_msg = str(req.message or "").strip()
    if not user_msg:
        raise HTTPException(status_code=400, detail="message 不能为空")
    draft_id = str(req.draft_id or "").strip()
    if not draft_id:
        raise HTTPException(status_code=400, detail="draft_id 不能为空")

    try:
        messages = _build_outline_draft_agent_messages(req)
    except HTTPException as e:
        return _sse_stream(iter([_sse_payload({"type": "error", "message": e.detail})]))

    async def stream():
        yield f"data: {json.dumps({'type': 'thinking', 'message': 'Agent 正在理解你的意图…'}, ensure_ascii=False)}\n\n"
        full_parts: List[str] = []
        reasoning_parts: List[str] = []
        display_len = 0
        last_display_parse_at = 0.0
        try:
            router = DeepSeekRouterClient(novel_dir=None)
            client = router._get_client_for_agent("outline_draft_brainstorm")
            async for piece in _iterate_blocking_stream(
                lambda: client.iter_stream_text_parts(messages),
            ):
                reasoning = piece.get("reasoning") or ""
                if reasoning:
                    reasoning_parts.append(reasoning)
                    yield f"data: {json.dumps({'type': 'thinking_delta', 'delta': reasoning}, ensure_ascii=False)}\n\n"
                delta = piece.get("content") or ""
                if not delta:
                    continue
                full_parts.append(delta)
                yield f"data: {json.dumps({'type': 'delta', 'delta': delta}, ensure_ascii=False)}\n\n"
                now = time.monotonic()
                if now - last_display_parse_at >= 0.05:
                    last_display_parse_at = now
                    full_so_far = "".join(full_parts)
                    display_delta, display_len = _extract_streaming_json_string_field(
                        full_so_far, "message", display_len,
                    )
                    if display_delta:
                        yield f"data: {json.dumps({'type': 'display_delta', 'delta': display_delta}, ensure_ascii=False)}\n\n"
        except Exception as e:
            detail = format_agent_pipeline_error(
                e, step="", agent_name="outline_draft_agent", context="global",
            )
            yield _sse_payload({"type": "error", "message": f"{detail}，请重新尝试"})
            return

        full_text = "".join(full_parts).strip()
        display, meta = _parse_outline_draft_agent_response(full_text)
        payload: Dict[str, Any] = {
            "type": "message",
            "message": display,
            "phase": meta.get("phase"),
            "intent_reason": meta.get("intent_reason"),
            "agent_action": meta.get("agent_action"),
            "questions": meta.get("questions") or [],
            "reasoning_content": "".join(reasoning_parts).strip(),
        }
        if meta.get("system_action"):
            payload["system_action"] = meta["system_action"]
            yield f"data: {json.dumps({'type': 'task', 'task': meta}, ensure_ascii=False)}\n\n"
        yield _sse_payload(payload)

    return _sse_stream(stream())


class OutlineDraftDrawRequest(BaseModel):
    draft_id: str
    stage: str = "block1"
    section: str = ""
    user_hint: str = ""
    context_summary: str = ""
    reference_materials: List[Dict[str, str]] = []
    pipeline_context: str = ""
    novel_name: str = ""


def _normalize_draw_cards_from_parsed(
    parsed: Dict[str, Any],
    *,
    stage: str = "",
    section: str = "",
) -> List[Dict[str, Any]]:
    """从模型输出中尽量提取可合并的抽卡卡片。"""
    if not isinstance(parsed, dict):
        return []
    cards_raw: List[Any] = []
    if isinstance(parsed.get("cards"), list):
        cards_raw = parsed.get("cards") or []
    elif parsed.get("type") == "work":
        msg = parsed.get("message", {}) if isinstance(parsed.get("message", {}), dict) else {}
        outline = msg.get("outline") if isinstance(msg.get("outline"), dict) else parsed.get("outline")
        if isinstance(outline, dict) and outline:
            cards_raw = [{
                "id": "a",
                "title": "AI 方案",
                "summary": str(msg.get("message") or "模型返回单方案").strip(),
                "patch": outline,
            }]
    safe: List[Dict[str, Any]] = []
    for i, c in enumerate(cards_raw):
        if not isinstance(c, dict):
            continue
        patch = c.get("patch") if isinstance(c.get("patch"), dict) else {}
        if not patch and isinstance(c.get("outline"), dict):
            patch = c.get("outline")
        patch = _filter_outline_patch(patch, stage, section, partial=True)
        if not patch:
            continue
        safe.append({
            "id": str(c.get("id") or chr(97 + len(safe))),
            "title": str(c.get("title") or f"方向{len(safe) + 1}").strip() or f"方向{len(safe) + 1}",
            "summary": str(c.get("summary") or c.get("message") or "").strip(),
            "patch": patch,
        })
        if len(safe) >= 3:
            break
    return safe


def _try_recover_draw_cards_from_text(
    text: str,
    *,
    stage: str = "",
    section: str = "",
) -> List[Dict[str, Any]]:
    parsed = _extract_best_json_object(text, prefer_keys=["type", "cards", "patch", "outline"]) or {}
    cards = _normalize_draw_cards_from_parsed(parsed, stage=stage, section=section)
    if cards:
        return cards
    for key in ("小说信息", "叙事骨架", "全书故事", "完美结局画面", "世界背景", "金手指设置", "力量体系", "核心人物", "感情线", "卷结构"):
        m = re.search(rf'"{re.escape(key)}"\s*:\s*(\{{[\s\S]*?\}}|\[[\s\S]*?\]|"[^"]*")', text)
        if not m:
            continue
        try:
            snippet = repair_json(m.group(0).split(":", 1)[1].strip())
            val = json.loads(snippet)
            patch = _filter_outline_patch({key: val}, stage, section, partial=True)
            if patch:
                return [{
                    "id": "a",
                    "title": f"{key} 方向",
                    "summary": "从输出中恢复的候选方案",
                    "patch": patch,
                }]
        except Exception:
            continue
    return []


_OUTLINE_DRAW_STAGE_HINTS = {
    "basic": "基本信息（小说信息/叙事骨架/全书故事/完美结局/世界背景）",
    "block1": "基本信息（小说信息/叙事骨架/全书故事/完美结局/世界背景）",
    "cheat": "金手指设置",
    "power": "力量体系",
    "characters": "人物规划（核心人物/感情线）",
    "romance": "感情线",
    "volumes": "卷结构（≥3卷）",
}


@app.post("/api/outline_draft/draw/stream")
def outline_draft_draw_stream(req: OutlineDraftDrawRequest):
    """为指定结构块生成 3 个互异方向卡片（抽卡）。"""
    draft_id = str(req.draft_id or "").strip()
    if not draft_id:
        raise HTTPException(status_code=400, detail="draft_id 不能为空")
    stage = str(req.stage or "basic").strip() or "basic"
    stage_norm = _normalize_stage_id(stage)
    section = str(req.section or "").strip()
    if section in _OUTLINE_SECTION_LABELS:
        stage_label = _OUTLINE_SECTION_LABELS[section]
        allowed_keys = _OUTLINE_SECTION_KEYS.get(section) or []
    else:
        stage_label = _OUTLINE_DRAW_STAGE_HINTS.get(stage_norm, stage_norm)
        allowed_keys = _OUTLINE_STAGE_KEYS.get(stage_norm) or []
    data = _load_outline_draft_session(draft_id)
    outline_raw = _load_outline_draft_outline_latest(draft_id) or data.get("outline", DEFAULT_OUTLINE_TEMPLATE)
    outline_json = _enrich_outline_for_ai_context(outline_raw)
    user_hint = str(req.user_hint or "").strip()
    refs = _normalize_outline_reference_materials(req.reference_materials)
    system_prompt = _load_outline_draw_system_skill()

    user_context = {"大纲草案": outline_json}
    format_rules = _format_outline_draw_rules(
        section_label=stage_label,
        allowed_keys=allowed_keys,
    )
    draw_req = OutlineDraftBrainstormRequest(
        draft_id=draft_id,
        idea=user_hint or f"为【{stage_label}】一次性生成 3 个互异方向（type:cards，id 为 a/b/c）。",
        stage=stage,
        section=section,
        pipeline_mode="section_maintain" if section else "",
        context_summary=str(req.context_summary or "").strip(),
        reference_materials=refs,
        pipeline_context=str(req.pipeline_context or "").strip(),
    )
    user2 = _build_outline_user2_payload(draw_req, refs=refs)
    messages = build_direct_llm_messages(
        system_skill=system_prompt,
        context_data=user_context,
        format_rules=format_rules,
        user_task=json_context(user2),
    )

    async def stream():
        yield f"data: {json.dumps({'type': 'thinking', 'message': '正在抽卡…'}, ensure_ascii=False)}\n\n"
        full_parts: List[str] = []
        try:
            router = DeepSeekRouterClient(novel_dir=None)
            client = router._get_client_for_agent("outline_draft_brainstorm")
            async for piece in _iterate_blocking_stream(
                lambda: client.iter_stream_text_parts(messages),
            ):
                delta = piece.get("content") or ""
                if not delta:
                    continue
                full_parts.append(delta)
                yield f"data: {json.dumps({'type': 'delta', 'delta': delta}, ensure_ascii=False)}\n\n"
        except Exception as e:
            yield _sse_payload({"type": "error", "message": str(e)})
            return

        full_text = "".join(full_parts).strip()
        parsed = _extract_best_json_object(full_text, prefer_keys=["type", "cards", "patch", "outline"]) or {}
        safe_cards = _normalize_draw_cards_from_parsed(parsed, stage=stage_norm, section=section)
        if len(safe_cards) < 3:
            recovered = _try_recover_draw_cards_from_text(full_text, stage=stage_norm, section=section)
            for card in recovered:
                if len(safe_cards) >= 3:
                    break
                dup = any(existing.get("patch") == card.get("patch") for existing in safe_cards)
                if not dup:
                    card["id"] = chr(97 + len(safe_cards))
                    safe_cards.append(card)
        if len(safe_cards) == 0:
            yield _sse_payload({"type": "error", "message": "未能解析抽卡结果，请重试或简化填写要求"})
            return
        cards_evt: Dict[str, Any] = {"type": "cards", "stage": stage, "cards": safe_cards[:3]}
        if len(safe_cards) < 3:
            cards_evt["warning"] = f"仅解析到 {len(safe_cards)} 个有效方向，可先选用或重新抽卡"
        yield f"data: {json.dumps(cards_evt, ensure_ascii=False)}\n\n"

    return _sse_stream(stream())


class OutlineDraftDeconstructRequest(BaseModel):
    draft_id: str
    context_summary: str = ""
    reference_materials: List[Dict[str, str]] = []
    novel_name: str = ""


def _build_outline_draft_deconstruct_messages(req: OutlineDraftDeconstructRequest) -> tuple[List[Dict[str, str]], Dict[str, Any]]:
    data = _load_outline_draft_session(req.draft_id)
    current_outline = data.get("outline", DEFAULT_OUTLINE_TEMPLATE)

    skill_path = _agent_prompt_file("outline_draft_deconstruct_skill.md")
    system_prompt = ""
    try:
        with open(skill_path, "r", encoding="utf-8") as f:
            system_prompt = f.read().strip()
    except Exception:
        system_prompt = (
            "你是“网文拆书→大纲维护助手”。基于参考文本做拆书分析与创新迁移，并输出可合并 patch 更新最终大纲 JSON。"
            "你必须输出两部分：第一部分为可读 Markdown；第二部分为一个 ```json 代码块。"
            "JSON 必须包含：patch、note_for_outline、context_summary、confidence、missing_questions、deconstruction_cards。"
            "除这两部分外不要输出其它内容。"
        )

    refs: List[Dict[str, str]] = []
    for item in req.reference_materials or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name", "") or "").strip()[:120]
        content = str(item.get("content", "") or "").strip()
        if not content:
            continue
        refs.append({"name": name or "未命名参考文本", "content": content[:9000]})

    user_prompt = {
        "任务说明": [
            "你要把参考文本拆解成可迁移的『结构能力』（节奏、爽点机制、冲突闭环、信息差投放、代价体系、人物功能分工），并迁移到当前项目。",
            "你维护的是『最终大纲 JSON』——字段结构、键名、嵌套层级必须 100% 对齐 outline_agent.md 的输出结构。",
            "所有观察必须服务于 outline_agent 的两大核心产出：",
            "  1) 全书故事：帮助本项目打磨更稳的全书因果句（起点→推动→阻碍→终局兑现完美结局画面）。",
            "  2) 卷结构：帮助本项目的每卷 6 字段（对应章节/主欲望层/本卷故事/主角等级变化/主角处境变化/卷末期待位），确保相邻卷主欲望层不同、章节合计=总章节数。",
            "本轮请输出一个可合并 patch（只包含需要变更的字段/子字段），禁止输出整份大纲覆盖用户精修。",
            "禁止复写参考文本的具体措辞与专有名词；用抽象规律 + 可执行约束来迁移。",
        ],
        "上下文摘要": req.context_summary,
        "参考文本": refs,
        "当前大纲草案（最终大纲 JSON）": current_outline,
        "Schema模板（patch 字段名必须与此一致）": DEFAULT_OUTLINE_TEMPLATE,
        "禁用同义字段（严禁出现）": {
            "力量体系": ["体系名称", "等级序列", "等级划分", "特点", "代表角色"],
            "核心人物.主角": ["定位", "核心特质", "成长弧线", "初始动机"],
            "核心人物.核心配角": ["定位", "核心特质", "作用"],
            "感情线.主要感情对象": ["纯字符串数组"],
            "卷结构[卷X·卷名]": ["卷标题", "卷简介", "章节范围", "核心情节", "高潮设计", "角色成长"],
        },
        "JSON字段要求": {
            "patch": "对象。仅包含需要变更的字段，用于与当前大纲草案 merge。字段名必须严格对齐 Schema 模板。",
            "deconstruction_cards": [
                {
                    "id": "card_1",
                    "title": "拆书观察点",
                    "insight": "参考文本里的结构洞察（抽象规律）",
                    "migration": "迁移到当前项目的具体字段改动（写明 JSON 路径）",
                }
            ],
            "note_for_outline": "字符串。补充约束/洞察（钩子排布、代价机制、投放节奏、功能人物供给）。",
            "context_summary": "下一轮使用的压缩摘要，<= 150 字",
            "confidence": "high|medium|low",
            "missing_questions": ["最多3个关键追问"],
        },
    }
    ctx, fmt_rules, _task = split_payload_for_direct(
        user_prompt,
        context_keys=["任务说明", "上下文摘要", "参考文本", "当前大纲草案（最终大纲 JSON）"],
        format_keys=[
            "Schema模板（patch 字段名必须与此一致）",
            "禁用同义字段（严禁出现）",
            "JSON字段要求",
        ],
        task_keys=[],
    )
    messages = build_direct_llm_messages(
        system_skill=system_prompt,
        context_data=ctx,
        format_rules=fmt_rules,
        user_task="请基于参考文本完成拆书分析，输出 Markdown + JSON patch。",
    )
    return messages, current_outline


@app.post("/api/outline_draft/deconstruct/stream")
def outline_draft_deconstruct_stream(req: OutlineDraftDeconstructRequest):
    try:
        messages, _ = _build_outline_draft_deconstruct_messages(req)
    except HTTPException as e:
        return _sse_stream(iter([_sse_payload({"type": "error", "message": e.detail})]))

    novel_dir = _novel_dir_for_llm_mapping(req.novel_name)

    async def stream():
        yield f"data: {json.dumps({'type': 'thinking', 'message': 'AI 正在拆书并维护大纲草案...'}, ensure_ascii=False)}\n\n"
        full_parts: List[str] = []
        t0 = datetime.now()
        request_started = False
        try:
            router = DeepSeekRouterClient(novel_dir=novel_dir)
            client = router._get_client_for_agent("outline_draft_deconstruct")
            kwargs: Dict[str, Any] = {
                "model": client.model,
                "messages": messages,
                "stream": True,
                "timeout": client.timeout,
            }
            kwargs.update(client._token_limit_kwargs())
            kwargs.update(client._thinking_request_kwargs())
            if client.temperature is not None and not client.thinking.get("enabled"):
                kwargs["temperature"] = client.temperature
            request_started = True
            async for chunk in _iterate_blocking_stream(
                lambda: client._client.chat.completions.create(**kwargs),
            ):
                try:
                    delta = chunk.choices[0].delta.content
                except Exception:
                    delta = ""
                if not delta:
                    continue
                full_parts.append(delta)
                yield f"data: {json.dumps({'type': 'delta', 'delta': delta}, ensure_ascii=False)}\n\n"
        except Exception as e:
            detail = format_agent_pipeline_error(
                e, agent_name="outline_draft_deconstruct", context="global",
            )
            yield _sse_payload({"type": "error", "message": detail})
            return

        full_text = "".join(full_parts).strip()
        parsed = _extract_best_json_object(full_text, prefer_keys=["type", "message", "outline", "patch"])
        if not isinstance(parsed, dict):
            yield _sse_payload({"type": "error", "message": "模型输出未包含可解析 JSON 对象"})
            return
        if parsed == {} and re.search(r"\"type\"\s*:", full_text):
            yield _sse_payload({"type": "error", "message": "模型输出包含 JSON 但无法解析（常见原因：多余/缺失括号、逗号位置错误、字段层级错位）。请确保只输出一个合法 JSON 对象。"})
            return

        parsed = _normalize_work_envelope(parsed)

        msg_type = str(parsed.get("type", "") or "").strip()
        msg = parsed.get("message", {}) if isinstance(parsed.get("message", {}), dict) else {}
        message_text = str(msg.get("message", "") or "").strip()

        # 兼容旧协议：模型仍输出 {patch, note_for_outline,...}
        if not msg_type and isinstance(parsed.get("patch", None), dict):
            raw_patch = parsed.get("patch", {}) if isinstance(parsed.get("patch", {}), dict) else {}
            patch = _sanitize_outline_patch(raw_patch)
            legacy_reply = re.sub(r"```json\s*\{[\s\S]*?\}\s*```", "", full_text, flags=re.IGNORECASE).strip()
            message_text = legacy_reply or "已根据参考文本更新大纲。"
            try:
                merged_resp = merge_outline_draft_session(
                    req.draft_id,
                    OutlineDraftMergeRequest(patch=patch, source="deconstruct", message="deconstruct_legacy_patch"),
                )
            except HTTPException as e:
                yield _sse_payload({"type": "error", "message": e.detail})
                return
            merged_outline = merged_resp.get("outline", {})
            updated_at = merged_resp.get("updated_at", "")
            yield f"data: {json.dumps({'type': 'work', 'message': {'message': message_text, 'outline': merged_outline}, 'updated_at': updated_at}, ensure_ascii=False)}\n\n"
            return

        if msg_type == "chating":
            yield f"data: {json.dumps({'type': 'chating', 'message': {'message': message_text}}, ensure_ascii=False)}\n\n"
            return

        if msg_type != "work":
            yield _sse_payload({"type": "error", "message": "模型输出有误，请重新尝试"})
            return

        # 容错：有时模型会把 outline 放在顶层，而不是 message.outline
        raw_outline = msg.get("outline", None)
        if not isinstance(raw_outline, dict):
            raw_outline = parsed.get("outline", None)
        if not isinstance(raw_outline, dict) or len(raw_outline) == 0:
            yield _sse_payload({"type": "error", "message": "type=work 必须在 message.outline（或顶层 outline）中给出非空对象（完整大纲 JSON）"})
            return
        outline_patch = _sanitize_outline_patch(raw_outline)
        if len(outline_patch) == 0:
            yield _sse_payload({"type": "error", "message": "type=work 的 outline 字段结构不合法：未命中任何白名单顶层字段，请严格按模板字段名输出"})
            return
        try:
            merged_resp = merge_outline_draft_session(
                req.draft_id,
                OutlineDraftMergeRequest(patch=outline_patch, source="deconstruct", message="deconstruct_work"),
            )
        except HTTPException as e:
            yield _sse_payload({"type": "error", "message": e.detail})
            return
        merged_outline = merged_resp.get("outline", {})
        updated_at = merged_resp.get("updated_at", "")
        yield f"data: {json.dumps({'type': 'work', 'message': {'message': message_text, 'outline': merged_outline}, 'updated_at': updated_at}, ensure_ascii=False)}\n\n"

    return _sse_stream(stream())


@app.post("/api/outline/generate")
async def generate_outline_api(body: Dict[str, Any]):
    answers = body.get("answers", {})
    async def stream():
        async for event in runner.run_generate_outline(answers):
            yield _sse_payload(event)
    return _sse_stream(stream())


@app.post("/api/novels")
def confirm_and_create(req: ConfirmOutlineRequest):
    try:
        nm.create_novel_workspace(req.novel_name, req.answers, req.outline, req.conversations,
                                  tmp_dir=req.tmp_dir or "", initial_status=req.initial_status or "")
        return {"success": True, "name": req.novel_name}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/novels")
def list_novels():
    return {"novels": nm.list_novels()}


class RefineProjectCreateRequest(BaseModel):
    name: str
    writing_style: str = "默认"


class RefineProjectConfigUpdateRequest(BaseModel):
    writing_style: str


class ExternalChapterCreateRequest(BaseModel):
    chapter_number: int
    title: str


class ExternalChapterTitleUpdateRequest(BaseModel):
    title: str


class RefineChapterRequest(BaseModel):
    user_requirements: str = ""


@app.get("/api/refine-projects")
def list_refine_projects():
    """外书润色项目列表（work_space/novels/ 下 source=external_refine）。"""
    return {"projects": nm.list_refine_projects()}


@app.post("/api/refine-projects")
def create_refine_project(body: RefineProjectCreateRequest):
    try:
        meta = nm.create_external_refine_project(body.name, body.writing_style)
        return {"success": True, "project": meta}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/refine-projects/{project_name}")
def get_refine_project(project_name: str):
    try:
        meta = nm.require_external_refine_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    cfg = nm.get_novel_config(project_name) or {}
    writing_style = (cfg.get("generation") or {}).get("writing_style") or "默认"
    return {
        **meta,
        "writing_style": writing_style,
    }


@app.delete("/api/refine-projects/{project_name}")
def delete_refine_project(project_name: str):
    try:
        nm.require_external_refine_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    try:
        nm.delete_novel(project_name)
        return {"success": True}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.patch("/api/refine-projects/{project_name}/config")
def patch_refine_project_config(project_name: str, body: RefineProjectConfigUpdateRequest):
    try:
        nm.update_external_refine_writing_style(project_name, body.writing_style)
        return {"success": True, "writing_style": body.writing_style}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/refine-projects/{project_name}/chapters")
def list_refine_project_chapters(project_name: str):
    try:
        nm.require_external_refine_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    chapters = nm.list_chapters(project_name)
    return {"chapters": chapters or []}


@app.post("/api/refine-projects/{project_name}/chapters")
def create_refine_project_chapter(project_name: str, body: ExternalChapterCreateRequest):
    try:
        row = nm.register_external_chapter(
            project_name, body.chapter_number, body.title
        )
        return {"success": True, **row}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.patch("/api/refine-projects/{project_name}/chapters/{chapter_number}")
def update_refine_project_chapter_title(
    project_name: str, chapter_number: int, body: ExternalChapterTitleUpdateRequest
):
    try:
        row = nm.update_external_chapter_title(
            project_name, chapter_number, body.title
        )
        return {"success": True, **row}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/refine-projects/{project_name}/chapters/{chapter_number}")
def delete_refine_project_chapter(project_name: str, chapter_number: int):
    try:
        nm.delete_external_chapter(project_name, chapter_number)
        return {"success": True, "chapter_number": chapter_number}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


# ── 拆书续写项目 ───────────────────────────────────────────────────────────────

CONTINUE_IMPORT_MAX_FILES = 500
CONTINUE_IMPORT_MAX_FILE_BYTES = 20 * 1024 * 1024
CONTINUE_IMPORT_MAX_TOTAL_BYTES = 50 * 1024 * 1024
CONTINUE_IMPORT_MAX_CHAPTERS = 20_000


def _continue_router(project_name: str) -> DeepSeekRouterClient:
    novel_dir = nm.get_novel_dir(project_name)
    override = build_continue_agent_override(
        nm.get_continue_agent_models(project_name),
        novel_dir,
    )
    return DeepSeekRouterClient(
        novel_dir=novel_dir,
        agent_map_override=override,
        config_context="continue",
    )


def _continue_agents_configured(project_name: str) -> bool:
    novel_dir = nm.get_novel_dir(project_name)
    return continue_agents_fully_configured(
        nm.get_continue_agent_models(project_name),
        novel_dir=novel_dir,
    )


def _continue_readiness_payload(project_name: str) -> Dict[str, Any]:
    return nm.compute_continue_readiness(
        project_name,
        agents_configured=_continue_agents_configured(project_name),
    )


def _assert_continue_workspace_ready(project_name: str) -> None:
    try:
        nm.assert_continue_ready_for_generation(project_name)
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


def _acquire_continue_prepare_task(project_name: str, task_kind: str) -> str:
    job_id = try_acquire_continue_prepare(project_name, task_kind)
    if job_id:
        return job_id
    active = get_continue_prepare_job(project_name)
    if active:
        current = str(active.get("kind") or "准备任务")
        raise HTTPException(
            status_code=409,
            detail=f"当前项目正在执行「{current}」，请等待完成或先取消",
        )
    if is_running(project_name) or is_test_running(project_name):
        raise HTTPException(
            status_code=409,
            detail="当前项目正在执行正文生成或试运行，请完成或停止后再操作",
        )
    raise HTTPException(status_code=409, detail="当前工作区正忙，请稍后重试")


def _guard_novel_mutation(task_kind: str):
    """让快速小说写操作与生成、试运行及其它同书写操作原子互斥。"""
    def decorate(func):
        @wraps(func)
        def wrapped(novel_name: str, *args, **kwargs):
            job_id = _acquire_continue_prepare_task(novel_name, task_kind)
            try:
                return func(novel_name, *args, **kwargs)
            finally:
                release_continue_prepare(novel_name, task_kind, job_id)
        return wrapped
    return decorate


def _assert_continue_mutation_idle(project_name: str) -> None:
    if is_running(project_name) or is_test_running(project_name):
        raise HTTPException(
            status_code=409,
            detail="正文生成或试运行期间不能修改源数据，请先停止当前任务",
        )
    active = get_continue_prepare_job(project_name)
    if not active:
        return
    current = str(active.get("kind") or "准备任务")
    raise HTTPException(
        status_code=409,
        detail=f"「{current}」运行期间不能修改源数据，请先取消或等待完成",
    )


def _continue_cancelled_event(task_kind: str) -> str:
    return _sse_payload({
        "type": "cancelled",
        "message": f"「{task_kind}」已取消",
    })


def _validate_continue_import_payload(
    *,
    text: str = "",
    chapters: Optional[List[Dict[str, Any]]] = None,
    files: Optional[List[Any]] = None,
) -> None:
    chapter_rows = chapters or []
    file_rows = files or []
    if len(chapter_rows) > CONTINUE_IMPORT_MAX_CHAPTERS:
        raise HTTPException(
            status_code=413,
            detail=f"一次最多导入 {CONTINUE_IMPORT_MAX_CHAPTERS} 章",
        )
    if len(file_rows) > CONTINUE_IMPORT_MAX_FILES:
        raise HTTPException(
            status_code=413,
            detail=f"一次最多选择 {CONTINUE_IMPORT_MAX_FILES} 个 TXT 文件",
        )

    chunks = [str(text or "")]
    chunks.extend(str((row or {}).get("content") or "") for row in chapter_rows if isinstance(row, dict))
    chunks.extend(str(row.text or "") for row in file_rows)
    byte_sizes = [len(chunk.encode("utf-8")) for chunk in chunks]
    if any(size > CONTINUE_IMPORT_MAX_FILE_BYTES for size in byte_sizes):
        raise HTTPException(status_code=413, detail="单个文件或章节内容过大，请拆分后再导入")
    if sum(byte_sizes) > CONTINUE_IMPORT_MAX_TOTAL_BYTES:
        raise HTTPException(status_code=413, detail="本次导入内容过大，请分批导入")


def _continue_next_import_number(project_name: str) -> int:
    existing = nm.list_chapters(project_name) or []
    return max(
        (int(row.get("chapter_number") or 0) for row in existing),
        default=0,
    ) + 1


def _continue_chapter_samples(project_name: str, max_chars: int = 12000) -> List[Dict[str, str]]:
    chapters = nm.list_chapters(project_name) or []
    imported_numbers = set(nm.list_imported_chapter_numbers(project_name))
    samples: List[Dict[str, str]] = []
    total = 0
    for row in chapters:
        num = int(row.get("chapter_number") or 0)
        if num < 1 or num not in imported_numbers:
            continue
        text = nm.get_chapter_content(project_name, num, "final") or ""
        text = str(text).strip()
        if not text:
            continue
        title = str(row.get("title") or f"第{num}章")
        chunk = text[: min(4000, max_chars - total)]
        if not chunk:
            break
        samples.append({"name": title, "content": chunk})
        total += len(chunk)
        if total >= max_chars:
            break
    return samples


class ContinueProjectCreateRequest(BaseModel):
    name: str
    writing_style: str = "默认"


class ContinueImportChaptersRequest(BaseModel):
    text: str = ""
    chapters: List[Dict[str, Any]] = Field(default_factory=list)
    replace: bool = False
    filename: str = ""


class ContinueImportFileItem(BaseModel):
    filename: str
    text: str


class ContinueImportBatchParseRequest(BaseModel):
    files: List[ContinueImportFileItem] = Field(default_factory=list)


class ContinueAgentModelsRequest(BaseModel):
    agent_models: Dict[str, str] = Field(default_factory=dict)


class ContinueOutlineMergeRequest(BaseModel):
    patch: Dict[str, Any] = Field(default_factory=dict)


class ContinueOutlineTextRequest(BaseModel):
    raw_text: str = ""
    message: str = ""
    context_summary: str = ""
    batch_size: int = 3


class ContinueDeconstructBatchRequest(BaseModel):
    batch_size: int = 3


class ContinueOutlineBrainstormRequest(BaseModel):
    message: str
    context_summary: str = ""
    max_history: int = 12
    history: List[Dict[str, str]] = Field(default_factory=list)


class ContinueOutlineChatSaveRequest(BaseModel):
    messages: List[Dict[str, str]] = Field(default_factory=list)


class ChapterPlanChatRequest(BaseModel):
    vol_key: str
    block_index: int = 0
    message: str = ""
    max_history: int = 12
    history: List[Dict[str, str]] = []
    window_label: str = ""


class ChapterPlanApproveRequest(BaseModel):
    vol_key: str
    block_index: int = 0
    window_label: str = ""


class ChapterPlanClearRequest(BaseModel):
    vol_key: str
    block_index: int = 0
    window_label: str = ""
    clear_all_in_block: bool = False


class ChapterPlanDeleteRequest(BaseModel):
    scope: str  # volume | block | chapter
    vol_key: str
    block_index: int = 0
    chapter_num: Optional[int] = None


class ChapterPlanChatSaveRequest(BaseModel):
    messages: List[Dict[str, str]] = []


class ChapterPlanManualPatchRequest(BaseModel):
    vol_key: str
    block_index: int = 0
    scope: str  # volume | block | chapter
    field: str = ""  # block: 块故事|主角修为锚点|转线类型|块标题
    value: str = ""
    chapter_num: Optional[int] = None
    fields: Optional[Dict[str, Any]] = None
    volume_outline: Optional[Dict[str, Any]] = None


class NeighborContextConfig(BaseModel):
    prev_span: int = 0
    next_span: int = 0
    include_plan: bool = True
    include_traces: bool = True


class ChapterPlanGenerateSingleRequest(BaseModel):
    vol_key: str
    block_index: int = 0
    chapter_num: int
    user_hint: str = ""
    base_plan: Optional[Dict[str, Any]] = None
    loaded_plan_context: Optional[Dict[str, Any]] = None
    neighbor_context_config: Optional[NeighborContextConfig] = None


class ChapterPlanDrawCardsRequest(BaseModel):
    vol_key: str
    block_index: int = 0
    chapter_num: int
    user_hint: str = ""
    base_plan: Optional[Dict[str, Any]] = None
    loaded_plan_context: Optional[Dict[str, Any]] = None


class PlanContextLoadRequest(BaseModel):
    chapter_num: int
    vol_key: str = ""
    prev_span: int = 3
    next_span: int = 2
    include: List[str] = ["plan_cards", "state_traces"]


class WorkbenchChatRequest(BaseModel):
    """通用工作台对话请求，按 scope 注入不同上下文。

    scope:
        chapter: 正文助手（润色 / 逻辑检查 / 改写章节）
        plan:    剧情规划助手（卷/块/章规划）
        state:   状态追踪助手
        memory:  记忆系统助手（实体维护）
    """
    scope: str = "chapter"
    message: str = ""
    history: List[Dict[str, str]] = []
    max_history: int = 12
    task_hint: str = ""
    # 可选定位
    chapter_num: Optional[int] = None
    vol_key: Optional[str] = None
    block_index: Optional[int] = None
    entity_id: Optional[str] = None
    entity_type: Optional[str] = None
    extra: Optional[Dict[str, Any]] = None


class WorkbenchChapterChatSaveRequest(BaseModel):
    chapter_num: int
    scope: str = "chapter"
    messages: List[Dict[str, Any]] = []
    session: Optional[Dict[str, Any]] = None


class WorkbenchPlanChatSaveRequest(BaseModel):
    session_level: str = "volume"
    vol_key: str = ""
    block_index: Optional[int] = None
    messages: List[Dict[str, Any]] = []
    session: Optional[Dict[str, Any]] = None


class WorkbenchStateChatSaveRequest(BaseModel):
    vol_key: str = ""
    messages: List[Dict[str, Any]] = []
    session: Optional[Dict[str, Any]] = None


class TracePatchRequest(BaseModel):
    chapter_num: int
    trace_suggestions: List[Dict[str, Any]] = []
    user_hint: str = ""


class TraceReviewRequest(BaseModel):
    chapter_num: int
    content: str = ""
    chapter_name: str = ""
    user_hint: str = ""


class TracePatchSuggestRequest(BaseModel):
    chapter_num: int
    content: str = ""
    chapter_name: str = ""
    user_hint: str = ""


class EntityPatchRequest(BaseModel):
    entity_id: str = ""
    entity_type: str = "characters"
    entity_fields: Dict[str, Any] = {}
    user_hint: str = ""


class EntityEnrichRequest(BaseModel):
    entity_id: str = ""
    entity_type: str = "characters"
    prev_span: int = 2
    user_hint: str = ""


class WorkbenchMemoryChatSaveRequest(BaseModel):
    messages: List[Dict[str, Any]] = []
    session: Optional[Dict[str, Any]] = None


class OutlineManualPatchRequest(BaseModel):
    path: str
    value: str = ""


@app.get("/api/continue-projects")
def list_continue_projects():
    return {"projects": nm.list_continue_projects()}


@app.post("/api/continue-projects")
def create_continue_project(body: ContinueProjectCreateRequest):
    try:
        meta = nm.create_continue_project(body.name, body.writing_style)
        return {"success": True, "project": meta}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/continue-projects/{project_name}")
def get_continue_project(project_name: str):
    try:
        meta = nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    cfg = nm.get_novel_config(project_name) or {}
    writing_style = (cfg.get("generation") or {}).get("writing_style") or "默认"
    workspace_path = os.path.join(WORKSPACE_ROOT, "novels", project_name)
    return {**meta, "writing_style": writing_style, "workspace_path": workspace_path}


@app.delete("/api/continue-projects/{project_name}")
def delete_continue_project(project_name: str):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    if (
        is_running(project_name)
        or is_test_running(project_name)
        or is_continue_prepare_running(project_name)
    ):
        raise HTTPException(status_code=409, detail="项目仍有任务运行，请先停止或取消任务后再删除")
    try:
        nm.delete_novel(project_name)
        return {"success": True}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.get("/api/continue-projects/{project_name}/readiness")
def get_continue_readiness(project_name: str):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return _continue_readiness_payload(project_name)


@app.get("/api/continue-projects/{project_name}/prepare-task")
def get_continue_prepare_task(project_name: str):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    job = get_continue_prepare_job(project_name)
    return {"running": bool(job), "task": job}


@app.post("/api/continue-projects/{project_name}/prepare-task/cancel")
def cancel_continue_prepare_task(project_name: str):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    job = request_cancel_continue_prepare(project_name)
    if not job:
        return {"success": True, "running": False, "message": "当前没有可取消的准备任务"}
    return {
        "success": True,
        "running": True,
        "task": job,
        "message": "已发送取消请求，当前步骤结束后将停止",
    }


@app.get("/api/continue-projects/{project_name}/continue_agent_models")
def get_continue_agent_models(project_name: str):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    models = normalize_continue_agent_models(nm.get_continue_agent_models(project_name))
    novel_dir = nm.get_novel_dir(project_name)
    return {
        "agent_models": models,
        "schema": [{"key": k, "label": v} for k, v in CONTINUE_AGENT_SCHEMA],
        "required_keys": CONTINUE_REQUIRED_AGENT_KEYS,
        "configured": continue_agents_fully_configured(models, novel_dir=novel_dir),
        "book_agents_configured": book_agents_fully_configured(
            novel_dir,
            continue_raw=nm.get_continue_agent_models(project_name),
        ),
    }


@app.put("/api/continue-projects/{project_name}/continue_agent_models")
def save_continue_agent_models(project_name: str, body: ContinueAgentModelsRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    job_id = _acquire_continue_prepare_task(project_name, "保存续写模型配置")
    try:
        try:
            saved = normalize_continue_agent_models(
                nm.save_continue_agent_models(project_name, body.agent_models or {})
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        reset_client_cache()
        novel_dir = nm.get_novel_dir(project_name)
        readiness = _continue_readiness_payload(project_name)
        return {
            "success": True,
            "agent_models": saved,
            "configured": continue_agents_fully_configured(saved, novel_dir=novel_dir),
            "readiness": readiness,
        }
    finally:
        release_continue_prepare(project_name, "保存续写模型配置", job_id)


@app.post("/api/continue-projects/{project_name}/import/parse")
def parse_continue_import_text(project_name: str, body: ContinueImportChaptersRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    _validate_continue_import_payload(text=body.text, chapters=body.chapters)
    if body.chapters:
        return {"chapters": body.chapters}
    fallback_start = _continue_next_import_number(project_name)
    try:
        if body.filename:
            parsed = nm.split_chapters_from_file(
                body.filename,
                body.text,
                fallback_start=fallback_start,
            )
        else:
            parsed = nm.split_chapters_from_text(body.text, fallback_start=fallback_start)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    _validate_continue_import_payload(chapters=parsed)
    return {"chapters": parsed}


@app.post("/api/continue-projects/{project_name}/import/parse/batch")
def parse_continue_import_batch(project_name: str, body: ContinueImportBatchParseRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    files = body.files or []
    _validate_continue_import_payload(files=files)
    if not files:
        return {"chapters": []}
    if len(files) == 1:
        item = files[0]
        filename = str(item.filename or "").strip() or "chapter.txt"
        text = str(item.text or "")
        try:
            parsed = nm.split_chapters_from_file(
                filename,
                text,
                fallback_start=_continue_next_import_number(project_name),
            )
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        _validate_continue_import_payload(chapters=parsed)
        return {"chapters": parsed}
    existing = nm.list_chapters(project_name) or []
    start_after = max(
        (int(c.get("chapter_number") or 0) for c in existing),
        default=0,
    )
    payload = [
        {"filename": str(item.filename or "").strip() or "chapter.txt", "text": str(item.text or "")}
        for item in files
    ]
    try:
        merged = nm.parse_continue_import_files_batch(payload, start_after=start_after)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    _validate_continue_import_payload(chapters=merged)
    return {"chapters": merged}


@app.post("/api/continue-projects/{project_name}/import/blank-chapter")
def create_continue_prep_blank_chapter(project_name: str, body: CreateBlankChapterRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    task_kind = "新增来源空白章"
    job_id = _acquire_continue_prepare_task(project_name, task_kind)
    try:
        try:
            row = nm.create_continue_prep_chapter(
                project_name,
                body.chapter_number,
                body.title or "",
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        readiness = _continue_readiness_payload(project_name)
        return {"success": True, **row, "readiness": readiness}
    finally:
        release_continue_prepare(project_name, task_kind, job_id)


@app.post("/api/continue-projects/{project_name}/import/chapters")
def import_continue_chapters(project_name: str, body: ContinueImportChaptersRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    _validate_continue_import_payload(text=body.text, chapters=body.chapters)
    chapters = body.chapters or []
    if not chapters and body.text:
        fallback_start = _continue_next_import_number(project_name)
        try:
            if body.filename:
                chapters = nm.split_chapters_from_file(
                    body.filename,
                    body.text,
                    fallback_start=fallback_start,
                )
            else:
                chapters = nm.split_chapters_from_text(
                    body.text,
                    fallback_start=fallback_start,
                )
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
    task_kind = "导入来源正文"
    job_id = _acquire_continue_prepare_task(project_name, task_kind)
    try:
        try:
            result = nm.import_continue_chapters(project_name, chapters, replace=bool(body.replace))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        readiness = _continue_readiness_payload(project_name)
        return {"success": True, **result, "readiness": readiness}
    finally:
        release_continue_prepare(project_name, task_kind, job_id)


@app.put("/api/continue-projects/{project_name}/outline")
def merge_continue_outline(project_name: str, body: ContinueOutlineMergeRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    task_kind = "保存续写大纲"
    job_id = _acquire_continue_prepare_task(project_name, task_kind)
    try:
        try:
            merged = nm.merge_continue_outline(project_name, body.patch or {})
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        readiness = _continue_readiness_payload(project_name)
        return {"success": True, "outline": merged, "readiness": readiness}
    finally:
        release_continue_prepare(project_name, task_kind, job_id)


def _sse_payload(data: Dict[str, Any]) -> str:
    payload = dict(data or {})
    if str(payload.get("type") or "").lower() == "error":
        raw_detail = payload.get("message") or payload.get("error") or "流式任务未完成"
        detail_source = dict(raw_detail) if isinstance(raw_detail, dict) else {}
        raw_message = detail_source.get("message") if detail_source else raw_detail
        raw_status_code = payload.get("status_code") or detail_source.get("status_code") or 500
        try:
            status_code = int(raw_status_code)
        except (TypeError, ValueError):
            status_code = 500
        local_detail = _local_storage_error_detail(raw_message)
        if local_detail:
            detail_source = {**detail_source, **local_detail}
            raw_message = local_detail["message"]
            if local_detail["code"] == "workspace_disk_full":
                status_code = 507
        message = _sanitize_http_detail(raw_message, status_code)
        if not isinstance(message, str):
            message = str(message or "流式任务未完成")

        request_id = str(
            payload.get("request_id")
            or payload.get("trace_id")
            or detail_source.get("request_id")
            or f"sse-{secrets.token_hex(6)}"
        ).strip()
        source = {
            **detail_source,
            "message": message,
            "code": payload.get("code") or detail_source.get("code") or "",
            "user_action": payload.get("user_action") or detail_source.get("user_action") or "",
            "action_message": (
                payload.get("action_message")
                or payload.get("next_action")
                or detail_source.get("action_message")
                or detail_source.get("next_action")
                or ""
            ),
        }
        explicit_retryable = payload.get("can_retry")
        if explicit_retryable is None:
            explicit_retryable = payload.get("retryable")
        if explicit_retryable is None:
            explicit_retryable = detail_source.get("retryable")
        if explicit_retryable is not None:
            source["retryable"] = bool(explicit_retryable)

        lower_message = message.lower()
        step = str(payload.get("step") or "").lower()
        if not source["code"] and (
            step == "cancel"
            or "用户已取消" in message
            or "操作已取消" in message
        ):
            source.update(code="operation_cancelled", user_action="", retryable=False)
        elif not source["code"] and (
            step == "busy"
            or "已有生成任务" in message
            or "正在正式生成" in message
            or "仍有生成任务" in message
        ):
            source.update(code="operation_busy", user_action="retry", retryable=True)
        elif not source["code"] and (
            "模型输出" in message
            or "未能解析" in message
            or "模型返回" in message
        ):
            source.update(code="model_output_invalid", user_action="retry", retryable=True)
        elif not source["code"] and any(token in lower_message for token in ("不存在", "not found")):
            source.update(code="not_found", user_action="", retryable=False)

        metadata = _http_error_metadata(source, status_code, request_id)
        payload.update({
            "message": metadata["message"],
            "code": metadata["code"],
            "can_retry": metadata["retryable"],
            "retryable": metadata["retryable"],
            "user_action": metadata["user_action"],
            "action_message": metadata["action_message"],
            "request_id": metadata["request_id"],
        })
        payload.pop("status_code", None)
        logger.warning(
            "SSE error request_id=%s code=%s message=%s",
            metadata["request_id"],
            metadata["code"],
            metadata["message"],
        )
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


_SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


def _sse_stream(body, *, background: Optional[BackgroundTask] = None):
    return StreamingResponse(
        _flush_sse_stream(body),
        media_type="text/event-stream",
        headers=_SSE_HEADERS,
        background=background,
    )


async def _iterate_blocking_stream(source_factory, *, buffer_size: int = 32):
    """把阻塞式迭代器安全桥接到事件循环，并对生产者施加背压。"""
    loop = asyncio.get_running_loop()
    events: asyncio.Queue = asyncio.Queue()
    available_slots = threading.Semaphore(max(1, int(buffer_size)))
    stop_event = threading.Event()
    source_ref: Dict[str, Any] = {}
    close_lock = threading.Lock()
    source_closed = threading.Event()
    source_close_started = threading.Event()

    def close_source() -> None:
        with close_lock:
            if source_closed.is_set() or source_close_started.is_set():
                return
            source = source_ref.get("source")
            if source is None:
                return
            source_close_started.set()
        close = getattr(source, "close", None)
        if callable(close):
            try:
                close()
            except Exception:
                source_close_started.clear()
                return
        source_closed.set()

    def enqueue(kind: str, payload: Any = None) -> bool:
        while not stop_event.is_set():
            if not available_slots.acquire(timeout=0.2):
                continue
            try:
                loop.call_soon_threadsafe(events.put_nowait, (kind, payload))
                return True
            except RuntimeError:
                available_slots.release()
                return False
        return False

    def worker() -> None:
        try:
            source = source_factory()
            source_ref["source"] = source
            iterator = iter(source)
            while not stop_event.is_set():
                try:
                    item = next(iterator)
                except StopIteration:
                    break
                if not enqueue("item", item):
                    break
        except Exception as error:
            enqueue("error", error)
        finally:
            close_source()
            enqueue("done")

    thread = threading.Thread(target=worker, name="sse-blocking-stream", daemon=True)
    thread.start()
    cancelled_error: Optional[BaseException] = None
    try:
        while True:
            kind, payload = await events.get()
            available_slots.release()
            if kind == "item":
                yield payload
            elif kind == "error":
                raise payload
            else:
                break
    except asyncio.CancelledError as error:
        cancelled_error = error
    finally:
        stop_event.set()
        # 断连时先请求上游退出，再等待实际生产线程结束。调用该桥接器的任务租约
        # 只有在这里返回后才会释放，避免后台线程仍写状态时新任务进入。
        if thread.is_alive() and not source_closed.is_set():
            threading.Thread(
                target=close_source,
                name="sse-stream-close",
                daemon=True,
            ).start()
        while thread.is_alive():
            await asyncio.sleep(0.05)
    if cancelled_error is not None:
        raise cancelled_error


async def _flush_sse_stream(source):
    """每发一条 SSE 就 yield 控制权，避免 uvicorn/代理缓冲整段响应。"""
    if hasattr(source, "__aiter__"):
        async for chunk in source:
            if chunk:
                yield chunk
                await asyncio.sleep(0)
        return
    for chunk in source:
        if chunk:
            yield chunk
            await asyncio.sleep(0)


def _continue_log_step(
    project_name: str,
    channel: str,
    entry: Dict[str, Any],
    *,
    patch_id: str = "",
    patch: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if patch_id and patch is not None:
        step = nm.patch_continue_process_log(project_name, channel, patch_id, patch)
        if step:
            return step
    return nm.append_continue_process_log(project_name, channel, entry)


def _continue_emit_process(
    project_name: str,
    channel: str,
    entry: Dict[str, Any],
    *,
    patch_id: str = "",
    patch: Optional[Dict[str, Any]] = None,
) -> str:
    step = _continue_log_step(project_name, channel, entry, patch_id=patch_id, patch=patch)
    return _sse_payload({
        "type": "process_step",
        "channel": channel,
        "step": step,
        "reset": bool(entry.get("reset")),
    })


class _ContinueSequentialProcessTracker:
    """顺序任务日志：新 active 时关闭上一个 active；done/error 时 patch 当前 active。"""

    def __init__(self, project_name: str, channel: str):
        self.project_name = project_name
        self.channel = channel
        self._active_id = ""

    def _patch_active(self, patch: Dict[str, Any]) -> Optional[str]:
        if not self._active_id:
            return None
        step_id = self._active_id
        self._active_id = ""
        return _continue_emit_process(
            self.project_name,
            self.channel,
            {},
            patch_id=step_id,
            patch={**patch, "streaming": False},
        )

    def emit(self, entry: Dict[str, Any]) -> List[str]:
        lines: List[str] = []
        status = str(entry.get("status") or "info")

        if status == "active":
            closed = self._patch_active({"status": "done"})
            if closed:
                lines.append(closed)
            step = _continue_log_step(self.project_name, self.channel, entry)
            self._active_id = str(step.get("id") or "")
            lines.append(_sse_payload({
                "type": "process_step",
                "channel": self.channel,
                "step": step,
                "reset": bool(entry.get("reset")),
            }))
            return lines

        if status in ("done", "error") and self._active_id:
            patched = self._patch_active(entry)
            if patched:
                lines.append(patched)
                return lines

        step = _continue_log_step(self.project_name, self.channel, entry)
        lines.append(_sse_payload({
            "type": "process_step",
            "channel": self.channel,
            "step": step,
            "reset": bool(entry.get("reset")),
        }))
        return lines


def _continue_state_events_to_log(
    tracker: _ContinueSequentialProcessTracker,
    evt: Dict[str, Any],
) -> List[str]:
    et = str(evt.get("type") or "")
    if et == "batch_progress":
        return tracker.emit({
            "status": "active",
            "typeLabel": "系统",
            "title": f"第 {evt.get('batch')}/{evt.get('total_batches')} 批",
            "message": evt.get("message") or "",
        })
    if et == "progress":
        num = evt.get("chapter_number")
        return tracker.emit({
            "status": "active",
            "typeLabel": "状态 Agent",
            "title": f"第 {num} 章" if num else "同步状态",
            "message": evt.get("message") or "",
        })
    if et == "step_done":
        num = evt.get("chapter_number")
        return tracker.emit({
            "status": "done",
            "typeLabel": "状态 Agent",
            "title": f"第 {num} 章" if num else "单章完成",
            "message": evt.get("message") or "",
        })
    if et == "batch_done":
        return tracker.emit({
            "status": "done",
            "typeLabel": "系统",
            "title": f"第 {evt.get('batch')}/{evt.get('total_batches')} 批完成",
            "message": evt.get("message") or "",
        })
    if et == "done":
        return tracker.emit({
            "status": "done",
            "typeLabel": "系统",
            "title": "全部完成",
            "message": evt.get("message") or "",
        })
    if et == "error":
        return tracker.emit({
            "status": "error",
            "typeLabel": "系统",
            "title": "同步失败",
            "message": evt.get("message") or "",
        })
    return []


def _continue_plot_events_to_log(
    tracker: _ContinueSequentialProcessTracker,
    evt: Dict[str, Any],
) -> List[str]:
    et = str(evt.get("type") or "")
    if et == "batch_progress":
        return tracker.emit({
            "status": "active",
            "typeLabel": "系统",
            "title": f"第 {evt.get('batch')}/{evt.get('total_batches')} 批",
            "message": evt.get("message") or "",
        })
    if et == "progress":
        return tracker.emit({
            "status": "active",
            "typeLabel": "卷纲 Agent",
            "title": evt.get("volume") or "反推剧情",
            "message": evt.get("message") or "",
        })
    if et == "step_done":
        return tracker.emit({
            "status": "done",
            "typeLabel": "卷纲 Agent",
            "title": evt.get("volume") or "单卷完成",
            "message": evt.get("message") or "",
        })
    if et == "batch_done":
        return tracker.emit({
            "status": "done",
            "typeLabel": "系统",
            "title": f"第 {evt.get('batch')}/{evt.get('total_batches')} 批完成",
            "message": evt.get("message") or "",
        })
    if et == "done":
        return tracker.emit({
            "status": "done",
            "typeLabel": "系统",
            "title": "全部完成",
            "message": evt.get("message") or "",
        })
    if et == "error":
        return tracker.emit({
            "status": "error",
            "typeLabel": "系统",
            "title": "反推失败",
            "message": evt.get("message") or "",
        })
    return []


_CONTINUE_OUTLINE_AGENT_NAMES = {
    "continue_outline_deconstruct": "ContinueOutlineDeconstruct",
    "continue_outline_format": "ContinueOutlineFormat",
}


def _continue_outline_injection_label(user_payload: Dict[str, Any]) -> str:
    round_info = user_payload.get("轮次")
    if isinstance(round_info, dict):
        batch_no = round_info.get("当前")
        nums = round_info.get("章节号")
        if batch_no and isinstance(nums, list) and nums:
            ch_label = "-".join(str(n) for n in nums)
            return f"batch{batch_no}_ch{ch_label}"
    user_input = str(user_payload.get("用户本轮输入") or user_payload.get("用户大纲原文") or "").strip()
    if user_input:
        return f"chat_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
    return datetime.now().strftime("%Y%m%d_%H%M%S")


def _continue_outline_injection_chapter(user_payload: Dict[str, Any]) -> Optional[int]:
    round_info = user_payload.get("轮次")
    if isinstance(round_info, dict):
        nums = round_info.get("章节号")
        if isinstance(nums, list) and nums:
            try:
                return int(nums[0])
            except (TypeError, ValueError):
                pass
    return None


def _continue_outline_llm_once(
    project_name: str,
    agent_key: str,
    system_prompt: str,
    user_payload: Dict[str, Any],
    *,
    injection_label: str = "",
    injection_meta: Optional[Dict[str, Any]] = None,
):
    """单次大纲 LLM 调用，yield SSE 字符串。"""
    novel_dir = nm.get_novel_dir(project_name)
    agent_name = _CONTINUE_OUTLINE_AGENT_NAMES.get(agent_key, agent_key)
    label = injection_label or _continue_outline_injection_label(user_payload)
    try:
        save_continue_llm_injection(
            novel_dir,
            agent_name,
            user_payload,
            system_prompt=system_prompt,
            chapter_number=_continue_outline_injection_chapter(user_payload),
            file_label=label,
            extra_meta=injection_meta,
        )
    except Exception:
        pass

    yield _sse_payload({"type": "thinking", "message": "AI 正在处理大纲…"})
    full_parts: List[str] = []
    try:
        router = _continue_router(project_name)
        client = router._get_client_for_agent(agent_key)
        messages = build_continue_outline_messages(system_prompt, user_payload)
        kwargs: Dict[str, Any] = {
            "model": client.model,
            "messages": messages,
            "stream": True,
            "timeout": client.timeout,
        }
        kwargs.update(client._token_limit_kwargs())
        kwargs.update(client._thinking_request_kwargs())
        if client.temperature is not None and not client.thinking.get("enabled"):
            kwargs["temperature"] = client.temperature
        s = client._client.chat.completions.create(**kwargs)
        for chunk in s:
            try:
                delta = chunk.choices[0].delta.content
            except Exception:
                delta = ""
            if not delta:
                continue
            full_parts.append(delta)
            yield _sse_payload({"type": "delta", "delta": delta})
    except Exception as e:
        detail = format_llm_exception_message(e, context="continue", agent_name=agent_key)
        yield _sse_payload({"type": "error", "message": detail})
        return

    full_text = "".join(full_parts).strip()
    parsed = _extract_best_json_object(full_text, prefer_keys=["type", "message", "outline", "patch"])
    if not isinstance(parsed, dict):
        yield _sse_payload({"type": "error", "message": "模型输出未包含可解析 JSON"})
        return
    parsed = _normalize_work_envelope(parsed)
    msg_type = str(parsed.get("type", "") or "").strip()
    msg = parsed.get("message", {}) if isinstance(parsed.get("message", {}), dict) else {}
    message_text = str(msg.get("message", "") or "").strip()

    raw_outline = msg.get("outline")
    if not isinstance(raw_outline, dict):
        raw_outline = parsed.get("outline")
    if not isinstance(raw_outline, dict):
        raw_patch = parsed.get("patch", {}) if isinstance(parsed.get("patch"), dict) else {}
        if raw_patch:
            raw_outline = raw_patch

    if msg_type == "chating":
        if message_text:
            try:
                nm.append_continue_outline_chat(
                    project_name, [{"role": "assistant", "content": message_text}],
                )
            except Exception:
                pass
        yield _sse_payload({"type": "chating", "message": {"message": message_text}})
        return

    if not isinstance(raw_outline, dict) or not raw_outline:
        yield _sse_payload({"type": "error", "message": "未获得有效大纲 JSON"})
        return

    outline_patch = _sanitize_outline_patch(raw_outline)
    if not outline_patch:
        yield _sse_payload({"type": "error", "message": "大纲字段结构不合法"})
        return
    try:
        merged = nm.merge_continue_outline(project_name, outline_patch)
    except ValueError as e:
        yield _sse_payload({"type": "error", "message": str(e)})
        return
    readiness = _continue_readiness_payload(project_name)
    work_msg = message_text or "大纲已更新"
    if work_msg:
        try:
            nm.append_continue_outline_chat(
                project_name, [{"role": "assistant", "content": work_msg}],
            )
        except Exception:
            pass
    yield _sse_payload({
        "type": "work",
        "message": {"message": work_msg, "outline": merged},
        "readiness": readiness,
    })


def _continue_outline_llm_stream(
    project_name: str,
    agent_key: str,
    system_prompt: str,
    user_payload: Dict[str, Any],
    *,
    injection_label: str = "",
    injection_meta: Optional[Dict[str, Any]] = None,
    task_kind: str = "大纲处理",
    job_id: str = "",
):
    async def stream():
        try:
            async for chunk in _iterate_blocking_stream(
                lambda: _continue_outline_llm_once(
                    project_name,
                    agent_key,
                    system_prompt,
                    user_payload,
                    injection_label=injection_label,
                    injection_meta=injection_meta,
                ),
            ):
                if is_continue_prepare_cancel_requested(project_name, job_id):
                    yield _continue_cancelled_event(task_kind)
                    return
                yield chunk
        finally:
            release_continue_prepare(project_name, task_kind, job_id)

    return _sse_stream(
        stream(),
        background=BackgroundTask(
            release_continue_prepare,
            project_name,
            task_kind,
            job_id,
        ),
    )


@app.post("/api/continue-projects/{project_name}/outline/format/stream")
def continue_outline_format_stream(project_name: str, body: ContinueOutlineTextRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    task_kind = "格式化大纲"
    state = nm.get_world_state(project_name) or {}
    current_outline = state.get("大纲") or DEFAULT_OUTLINE_TEMPLATE
    system_prompt = (
        "你是网文大纲格式化助手。用户会提供已有大纲文本（可能不完整或格式混乱）。"
        "请将其整理为严格对齐 Schema 的大纲 JSON，输出 {type:'work', message:{message, outline}}。"
        "outline 必须是完整大纲对象，字段名与模板一致。除 JSON 外不要输出其它内容。"
    )
    user_payload = {
        "任务": "将用户提供的大纲文本格式化为系统 Schema",
        "Schema模板": DEFAULT_OUTLINE_TEMPLATE,
        "用户大纲原文": str(body.raw_text or "")[:20000],
        "补充说明": str(body.message or "")[:2000],
        "当前大纲": current_outline,
    }
    job_id = _acquire_continue_prepare_task(project_name, task_kind)
    return _continue_outline_llm_stream(
        project_name,
        "continue_outline_format",
        system_prompt,
        user_payload,
        task_kind=task_kind,
        job_id=job_id,
    )


@app.get("/api/continue-projects/{project_name}/process-log")
def get_continue_process_log(project_name: str):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return nm.get_continue_process_log(project_name)


@app.get("/api/continue-projects/{project_name}/outline/chat")
def get_continue_outline_chat(project_name: str):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return {"messages": nm.get_continue_outline_chat(project_name)}


@app.put("/api/continue-projects/{project_name}/outline/chat")
def save_continue_outline_chat(project_name: str, body: ContinueOutlineChatSaveRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    _assert_continue_mutation_idle(project_name)
    messages = nm.save_continue_outline_chat(project_name, body.messages or [])
    return {"messages": messages}


@app.post("/api/continue-projects/{project_name}/outline/deconstruct/stream")
def continue_outline_deconstruct_stream(project_name: str, body: ContinueOutlineTextRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))

    batches = nm.list_continue_chapter_batches(
        project_name,
        nm.normalize_continue_batch_size(body.batch_size),
    )
    if not batches:
        raise HTTPException(status_code=400, detail="请先导入章节正文")

    task_kind = "反推全书大纲"
    job_id = _acquire_continue_prepare_task(project_name, task_kind)
    try:
        batch_size = nm.save_continue_batch_size(project_name, body.batch_size)
    except Exception:
        release_continue_prepare(project_name, task_kind, job_id)
        raise

    system_prompt = ""
    skill_path = _agent_prompt_file("outline_draft_deconstruct_skill.md")
    try:
        with open(skill_path, "r", encoding="utf-8") as f:
            system_prompt = f.read().strip()
    except Exception:
        system_prompt = (
            "你是网文拆书→大纲维护助手。基于参考正文反推全书结构，输出 {type:'work', message:{message, outline}}。"
            "outline 为完整大纲 JSON，字段对齐 Schema。除 JSON 外不要输出其它内容。"
            "用户会分多轮每次提供 3 章正文，请在前轮大纲基础上迭代完善，而非覆盖已有精修。"
        )

    async def stream():
        try:
            channel = "outline"
            nm.reset_continue_process_log(project_name, channel)
            total = len(batches)
            yield _continue_emit_process(project_name, channel, {
                "reset": True,
                "status": "active",
                "typeLabel": "系统",
                "title": "任务开始",
                "message": f"共 {total} 批，每批 {batch_size} 章，逐批反推大纲",
            })

            for batch_idx, nums in enumerate(batches):
                if is_continue_prepare_cancel_requested(project_name, job_id):
                    yield _continue_emit_process(project_name, channel, {
                        "status": "skip",
                        "typeLabel": "系统",
                        "title": "任务已取消",
                        "message": "已保留此前完成的批次",
                    })
                    yield _continue_cancelled_event(task_kind)
                    return

                batch_no = batch_idx + 1
                chap_label = "、".join(f"第{n}章" for n in nums)
                yield _sse_payload({
                    "type": "batch_progress",
                    "channel": channel,
                    "batch": batch_no,
                    "total_batches": total,
                    "chapters": nums,
                    "message": f"第 {batch_no}/{total} 批：{chap_label}",
                })
                active_step = _continue_log_step(project_name, channel, {
                    "status": "active",
                    "typeLabel": "大纲 Agent",
                    "title": f"第 {batch_no}/{total} 批",
                    "message": f"正在分析 {chap_label}…",
                })
                active_step_id = active_step["id"]
                yield _sse_payload({
                    "type": "process_step",
                    "channel": channel,
                    "step": active_step,
                })

                refs = nm.get_chapter_refs(project_name, nums)
                if body.raw_text and batch_no == 1:
                    refs.append({"name": "用户补充文本", "content": str(body.raw_text)[:9000]})
                state = nm.get_world_state(project_name) or {}
                current_outline = state.get("大纲") or DEFAULT_OUTLINE_TEMPLATE
                user_payload = {
                    "任务说明": (
                        "根据本轮注入的正文迭代完善全书大纲（创新迁移，禁止复写原文措辞）。"
                        "在前轮已合并的大纲基础上增补/修正，不要清空已有有效字段。"
                    ),
                    "轮次": {"当前": batch_no, "总计": total, "章节号": nums},
                    "Schema模板": DEFAULT_OUTLINE_TEMPLATE,
                    "本轮参考正文": refs,
                    "上下文摘要": body.context_summary,
                    "当前大纲": current_outline,
                    "补充说明": body.message,
                }

                delta_buf = ""
                batch_failed = False
                injection_label = f"batch{batch_no}_ch{'-'.join(str(n) for n in nums)}"
                async for chunk in _iterate_blocking_stream(
                    lambda: _continue_outline_llm_once(
                        project_name,
                        "continue_outline_deconstruct",
                        system_prompt,
                        user_payload,
                        injection_label=injection_label,
                        injection_meta={"batch": batch_no, "chapters": nums},
                    ),
                ):
                    if is_continue_prepare_cancel_requested(project_name, job_id):
                        yield _continue_emit_process(
                            project_name,
                            channel,
                            {},
                            patch_id=active_step_id,
                            patch={
                                "status": "skip",
                                "streaming": False,
                                "title": f"第 {batch_no}/{total} 批已取消",
                                "message": "当前任务已停止",
                            },
                        )
                        yield _continue_cancelled_event(task_kind)
                        return
                    if chunk.startswith("data: "):
                        try:
                            evt = json.loads(chunk[6:].strip())
                        except Exception:
                            evt = {}
                        if evt.get("type") == "delta":
                            delta_buf += evt.get("delta") or ""
                            yield _continue_emit_process(
                                project_name, channel, {},
                                patch_id=active_step_id,
                                patch={
                                    "status": "active",
                                    "title": f"第 {batch_no}/{total} 批 · 流式生成",
                                    "message": "模型正在输出大纲 JSON",
                                    "detail": delta_buf[-2000:],
                                    "streaming": True,
                                },
                            )
                        elif evt.get("type") == "error":
                            batch_failed = True
                        yield chunk
                        if batch_failed:
                            yield _continue_emit_process(
                                project_name,
                                channel,
                                {},
                                patch_id=active_step_id,
                                patch={
                                    "status": "error",
                                    "streaming": False,
                                    "title": f"第 {batch_no}/{total} 批失败",
                                    "message": "模型处理失败，请查看错误信息后重试",
                                },
                            )
                            return
                        continue
                    yield chunk

                yield _continue_emit_process(
                    project_name, channel, {},
                    patch_id=active_step_id,
                    patch={
                        "status": "done",
                        "streaming": False,
                        "title": f"第 {batch_no}/{total} 批完成",
                        "message": f"{chap_label} 已合并进大纲",
                        "detail": "",
                    },
                )
                yield _sse_payload({
                    "type": "batch_done",
                    "channel": channel,
                    "batch": batch_no,
                    "total_batches": total,
                    "chapters": nums,
                    "message": f"第 {batch_no}/{total} 批大纲更新完成",
                })

            readiness = _continue_readiness_payload(project_name)
            yield _continue_emit_process(project_name, channel, {
                "status": "done",
                "typeLabel": "系统",
                "title": "全部完成",
                "message": f"全书大纲反推完成（共 {total} 批）",
            })
            yield _sse_payload({
                "type": "done",
                "channel": channel,
                "message": f"全书大纲反推完成（共 {total} 批）",
                "readiness": readiness,
            })
        finally:
            release_continue_prepare(project_name, task_kind, job_id)

    return _sse_stream(
        stream(),
        background=BackgroundTask(
            release_continue_prepare,
            project_name,
            task_kind,
            job_id,
        ),
    )


@app.post("/api/continue-projects/{project_name}/outline/brainstorm/stream")
def continue_outline_brainstorm_stream(project_name: str, body: ContinueOutlineBrainstormRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    task_kind = "大纲对话"
    state = nm.get_world_state(project_name) or {}
    current_outline = state.get("大纲") or DEFAULT_OUTLINE_TEMPLATE
    history: List[Dict[str, str]] = []
    for m in (body.history or [])[-max(4, min(int(body.max_history or 12), 200)):]:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "").strip()
        if role not in ("user", "assistant"):
            continue
        content = str(m.get("content") or "").strip()
        if content:
            history.append({"role": role, "content": content})
    system_prompt = ""
    skill_path = _agent_prompt_file("outline_draft_brainstorm_skill.md")
    try:
        with open(skill_path, "r", encoding="utf-8") as f:
            system_prompt = f.read().strip()
    except Exception:
        system_prompt = (
            "你是网文大纲动态维护助手。输出 {type:'chating', message:{message}} 或 "
            "{type:'work', message:{message, outline}}。除 JSON 外不要输出其它内容。"
        )
    user_msg = str(body.message or "").strip()
    user_payload = {
        "当前大纲": current_outline,
        "Schema模板": DEFAULT_OUTLINE_TEMPLATE,
        "对话历史": history,
        "用户本轮输入": user_msg,
        "上下文摘要": str(body.context_summary or "")[:1000],
        "已导入章节摘要": _continue_chapter_samples(project_name, max_chars=6000),
    }
    job_id = _acquire_continue_prepare_task(project_name, task_kind)
    if user_msg:
        try:
            nm.append_continue_outline_chat(project_name, [{"role": "user", "content": user_msg}])
        except Exception:
            pass
    return _continue_outline_llm_stream(
        project_name,
        "continue_outline_format",
        system_prompt,
        user_payload,
        task_kind=task_kind,
        job_id=job_id,
    )


@app.post("/api/continue-projects/{project_name}/sync/state")
def sync_continue_state(project_name: str, body: ContinueDeconstructBatchRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))

    task_kind = "同步状态记录"
    job_id = _acquire_continue_prepare_task(project_name, task_kind)
    try:
        batch_size = nm.save_continue_batch_size(project_name, body.batch_size)
    except Exception:
        release_continue_prepare(project_name, task_kind, job_id)
        raise

    async def stream():
        try:
            channel = "state"
            tracker = _ContinueSequentialProcessTracker(project_name, channel)
            nm.reset_continue_process_log(project_name, channel)
            for line in tracker.emit({
                "reset": True,
                "status": "active",
                "typeLabel": "系统",
                "title": "任务开始",
                "message": f"系统将按每 {batch_size} 章一批，逐章调用状态更新 Agent",
            }):
                yield line
            async for evt in _iterate_blocking_stream(
                lambda: runner.sync_continue_imported_state(
                    project_name,
                    batch_size=batch_size,
                ),
            ):
                if is_continue_prepare_cancel_requested(project_name, job_id):
                    for log_line in tracker.emit({
                        "status": "skip",
                        "typeLabel": "系统",
                        "title": "任务已取消",
                        "message": "已保留此前同步完成的章节",
                    }):
                        yield log_line
                    yield _continue_cancelled_event(task_kind)
                    return
                for log_line in _continue_state_events_to_log(tracker, evt):
                    yield log_line
                payload = dict(evt)
                if evt.get("type") in ("step_done", "batch_done", "done"):
                    payload["readiness"] = _continue_readiness_payload(project_name)
                yield _sse_payload(payload)
        except Exception as e:
            detail = format_agent_pipeline_error(
                e, step="state_update", context="continue",
            )
            for log_line in tracker.emit({
                "status": "error",
                "typeLabel": "系统",
                "title": "同步异常",
                "message": detail,
            }):
                yield log_line
            yield _sse_payload({"type": "error", "message": detail})
        finally:
            release_continue_prepare(project_name, task_kind, job_id)

    return _sse_stream(
        stream(),
        background=BackgroundTask(
            release_continue_prepare,
            project_name,
            task_kind,
            job_id,
        ),
    )


@app.post("/api/continue-projects/{project_name}/plot/deconstruct/stream")
def continue_plot_deconstruct_stream(project_name: str, body: ContinueDeconstructBatchRequest):
    try:
        nm.require_continue_project(project_name)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))

    task_kind = "反推剧情规划"
    job_id = _acquire_continue_prepare_task(project_name, task_kind)
    try:
        batch_size = nm.save_continue_batch_size(project_name, body.batch_size)
    except Exception:
        release_continue_prepare(project_name, task_kind, job_id)
        raise

    async def stream():
        try:
            channel = "plot"
            batches = nm.list_continue_chapter_batches(project_name, batch_size)
            tracker = _ContinueSequentialProcessTracker(project_name, channel)
            nm.reset_continue_process_log(project_name, channel)
            for line in tracker.emit({
                "reset": True,
                "status": "active",
                "typeLabel": "系统",
                "title": "任务开始",
                "message": f"共 {len(batches)} 批，每批 {batch_size} 章，逐批维护剧情规划",
            }):
                yield line
            async for evt in _iterate_blocking_stream(
                lambda: runner.deconstruct_continue_plot(
                    project_name,
                    batch_size=batch_size,
                ),
            ):
                if is_continue_prepare_cancel_requested(project_name, job_id):
                    for log_line in tracker.emit({
                        "status": "skip",
                        "typeLabel": "系统",
                        "title": "任务已取消",
                        "message": "已保留此前完成的剧情规划",
                    }):
                        yield log_line
                    yield _continue_cancelled_event(task_kind)
                    return
                for log_line in _continue_plot_events_to_log(tracker, evt):
                    yield log_line
                payload = dict(evt)
                if evt.get("type") in ("step_done", "batch_done", "done"):
                    payload["readiness"] = _continue_readiness_payload(project_name)
                yield _sse_payload(payload)
        except Exception as e:
            detail = format_agent_pipeline_error(
                e, step="volume_outline", context="continue",
            )
            for log_line in tracker.emit({
                "status": "error",
                "typeLabel": "系统",
                "title": "反推异常",
                "message": detail,
            }):
                yield log_line
            yield _sse_payload({"type": "error", "message": detail})
        finally:
            release_continue_prepare(project_name, task_kind, job_id)

    return _sse_stream(
        stream(),
        background=BackgroundTask(
            release_continue_prepare,
            project_name,
            task_kind,
            job_id,
        ),
    )


@app.get("/api/novels/{novel_name}")
def get_novel(novel_name: str):
    info = nm.get_novel_info(novel_name)
    if not info:
        raise HTTPException(status_code=404, detail="小说不存在")
    return info


@app.delete("/api/novels/{novel_name}")
def delete_novel(novel_name: str):
    info = nm.get_novel_info(novel_name)
    if info and info.get("source") == "deconstruct_continue":
        _assert_continue_mutation_idle(novel_name)
    elif is_running(novel_name) or is_test_running(novel_name):
        raise HTTPException(status_code=409, detail="当前小说正在生成或试运行，不能删除")
    try:
        nm.delete_novel(novel_name)
        return {"success": True}
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.get("/api/novels/{novel_name}/state")
def get_world_state(novel_name: str):
    state = nm.get_world_state(novel_name)
    if state is None:
        raise HTTPException(status_code=404, detail="小说不存在")
    return state


@app.get("/api/novels/{novel_name}/status")
def get_status(novel_name: str):
    status = nm.get_status(novel_name)
    if status is None:
        raise HTTPException(status_code=404, detail="小说不存在")
    return status


@app.get("/api/novels/{novel_name}/logs")
def get_novel_logs(novel_name: str, since_line: int = 0, tail: int = 500):
    """获取该小说的历史生成日志（支持 since_line 增量与 tail 尾部截断）"""
    log_data = get_logs(novel_name, nm, since_line=since_line, tail=tail)
    return {
        **log_data,
        "running": is_running(novel_name),
        "generation": get_generation_status(novel_name),
    }


@app.get("/api/novels/{novel_name}/chapters")
def list_chapters(novel_name: str):
    bundle = nm.list_chapters_bundle(novel_name)
    if bundle is None:
        raise HTTPException(status_code=404, detail="小说不存在")
    return bundle


@app.post("/api/novels/{novel_name}/export/chapters")
def export_chapters(novel_name: str, body: ChapterExportRequest):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    try:
        result = nm.export_chapters_bundle(
            novel_name,
            export_format=body.format,
            structure=body.structure,
            from_chapter=body.from_chapter,
            to_chapter=body.to_chapter,
            include_titles=bool(body.include_titles),
            utf8_bom=bool(body.utf8_bom),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return Response(
        content=result["data"],
        media_type=result["mime_type"],
        headers={
            "Content-Disposition": _export_content_disposition(result["filename"]),
            "X-Export-Chapter-Count": str(result.get("chapter_count") or 0),
        },
    )


@app.post("/api/novels/{novel_name}/chapters")
def create_blank_chapter(novel_name: str, body: CreateBlankChapterRequest):
    """追加空白章（正文占位，需完成后处理方可继续下一章）。"""
    info = nm.get_novel_info(novel_name)
    if not info:
        raise HTTPException(status_code=404, detail="小说不存在")
    task_kind = "新增创作章节"
    job_id = (
        _acquire_continue_prepare_task(novel_name, task_kind)
        if info.get("source") == "deconstruct_continue"
        else ""
    )
    try:
        if job_id:
            _assert_continue_workspace_ready(novel_name)
        row = nm.create_blank_chapter(
            novel_name,
            body.chapter_number,
            body.title or "",
        )
        return {"success": True, **row}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        if job_id:
            release_continue_prepare(novel_name, task_kind, job_id)


@app.get("/api/novels/{novel_name}/chapters/{chapter_number}")
def get_chapter(novel_name: str, chapter_number: int, version: str = "final"):
    content = nm.get_chapter_content(novel_name, chapter_number, version)
    if content is None:
        raise HTTPException(status_code=404, detail="章节不存在")
    return {"chapter_number": chapter_number, "content": content, "version": version}


@app.put("/api/novels/{novel_name}/chapters/{chapter_number}")
def save_chapter(novel_name: str, chapter_number: int, body: Dict[str, Any]):
    """保存章节正文。"""
    info = nm.get_novel_info(novel_name)
    if not info:
        raise HTTPException(status_code=404, detail="小说不存在")
    if not nm.chapter_exists(novel_name, chapter_number):
        raise HTTPException(status_code=404, detail="章节不存在，请先添加空白章或导入正文")
    task_kind = "保存章节正文"
    job_id = (
        _acquire_continue_prepare_task(novel_name, task_kind)
        if info.get("source") == "deconstruct_continue"
        else ""
    )
    content = body.get("content", "")
    try:
        ok = nm.save_chapter_content(novel_name, chapter_number, content)
    except (TypeError, ValueError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        if job_id:
            release_continue_prepare(novel_name, task_kind, job_id)
    if not ok:
        raise HTTPException(status_code=500, detail="保存失败")
    return {"success": True, "chapter_number": chapter_number}


@app.get("/api/novels/{novel_name}/chapters/{chapter_number}/logic-review")
def get_chapter_logic_review(novel_name: str, chapter_number: int):
    """获取该章最后一次质量评估（逻辑检查）结果与用户标记。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    rev = nm.get_chapter_logic_review(novel_name, chapter_number)
    return {"chapter_number": chapter_number, "review": rev}


@app.patch("/api/novels/{novel_name}/chapters/{chapter_number}/logic-review/issues/{issue_index}")
def patch_chapter_logic_issue(
        novel_name: str, chapter_number: int, issue_index: int, body: Dict[str, Any]):
    """用户对单条问题的状态：open=仍待处理，resolved=已解决，false_positive=误判。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    status = str(body.get("status", "") or "").strip()
    if status not in ("open", "resolved", "false_positive"):
        raise HTTPException(
            status_code=400,
            detail="status 须为 open / resolved / false_positive",
        )
    ok = nm.patch_chapter_logic_issue(novel_name, chapter_number, issue_index, status)
    if not ok:
        raise HTTPException(status_code=404, detail="无该章评审记录或问题序号无效")
    rev = nm.get_chapter_logic_review(novel_name, chapter_number)
    return {"success": True, "review": rev}


@app.delete("/api/novels/{novel_name}/chapters/{chapter_number}")
def delete_chapter_and_rollback(novel_name: str, chapter_number: int):
    """删除指定章节及其后续章节，并回退状态（仅最近5章）"""
    info = nm.get_novel_info(novel_name)
    if not info:
        raise HTTPException(status_code=404, detail="小说不存在")
    task_kind = "回退章节"
    job_id = (
        _acquire_continue_prepare_task(novel_name, task_kind)
        if info.get("source") == "deconstruct_continue"
        else ""
    )
    try:
        result = nm.rollback_before_chapter(novel_name, chapter_number, window=5)
        return {"success": True, **result}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        if job_id:
            release_continue_prepare(novel_name, task_kind, job_id)


@app.get("/api/novels/{novel_name}/chapters/{chapter_number}/refine")
def get_chapter_refine(novel_name: str, chapter_number: int):
    """读取已保存的润色稿（data/chapters/refine/第N章.txt）。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    content = nm.get_refine_chapter_content(novel_name, chapter_number)
    if content is None:
        return {"chapter_number": chapter_number, "content": "", "exists": False}
    return {"chapter_number": chapter_number, "content": content, "exists": True}


@app.delete("/api/novels/{novel_name}/chapters/{chapter_number}/refine")
def delete_chapter_refine(novel_name: str, chapter_number: int):
    """删除已保存的润色稿（替换原文后调用）。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    nm.delete_refine_chapter_content(novel_name, chapter_number)
    return {"success": True, "chapter_number": chapter_number}


@app.post("/api/novels/{novel_name}/refine/chapter/{chapter_number}")
async def refine_chapter(
    novel_name: str,
    chapter_number: int,
    body: RefineChapterRequest | None = None,
):
    """润色指定章节，SSE 流式返回。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    content = nm.get_chapter_content(novel_name, chapter_number)
    if content is None or not str(content).strip():
        raise HTTPException(status_code=400, detail=f"第{chapter_number}章暂无正文，无法润色")
    user_requirements = ""
    if body is not None:
        user_requirements = str(body.user_requirements or "")

    async def stream():
        async for event in runner.run_refine_chapter(
            novel_name,
            chapter_number,
            user_requirements=user_requirements,
        ):
            yield _sse_payload(event)

    return _sse_stream(stream())


# ── 章节写作工作流 API ─────────────────────────────────────────────────────────

def _record_workflow_operation(action: str, object_type: str, object_id: str, **extra):
    try:
        from backend.workflow_user_data_store import record_operation_event
        return record_operation_event({
            "action": action,
            "object_type": object_type,
            "object_id": object_id,
            **extra,
        })
    except Exception:
        # 操作账本失败不能伪装业务保存失败；健康检查会暴露账本存储问题。
        return None

@app.get("/api/workflow/node-types")
def list_workflow_node_types(content_type: str = ""):
    from backend.chapter_workflow_nodes import list_node_types
    return {"node_types": list_node_types(content_type=content_type)}


@app.get("/api/workflow-user-data")
def get_workflow_user_data():
    from backend.workflow_user_data_store import WorkflowDataCorruption, load_user_data
    try:
        return load_user_data()
    except WorkflowDataCorruption as exc:
        raise HTTPException(status_code=500, detail={
            "code": "WORKFLOW_DATA_CORRUPT",
            "message": str(exc),
            "path": os.path.relpath(exc.path, WORKSPACE_ROOT),
            "recovery": "请先运行工作流数据健康检查或从备份恢复；系统未覆盖损坏文件。",
        }) from exc


@app.post("/api/workflow-user-data/bootstrap")
def bootstrap_workflow_user_data(body: WorkflowUserDataBootstrapRequest):
    from backend.workflow_user_data_store import WorkflowDataCorruption, bootstrap_user_data
    try:
        return bootstrap_user_data(body.sections)
    except WorkflowDataCorruption as exc:
        raise HTTPException(status_code=500, detail={
            "code": "WORKFLOW_DATA_CORRUPT",
            "message": str(exc),
            "path": os.path.relpath(exc.path, WORKSPACE_ROOT),
            "recovery": "浏览器旧数据仍保留。请先从备份恢复 workspace 数据后重试迁移。",
        }) from exc


@app.put("/api/workflow-user-data/{section}")
def update_workflow_user_data_section(section: str, body: WorkflowUserDataSectionRequest):
    from backend.workflow_user_data_store import (
        WorkflowDataCorruption,
        WorkflowDataRevisionConflict,
        update_section,
    )
    try:
        return update_section(section, body.value, base_revision=body.base_revision)
    except WorkflowDataRevisionConflict as exc:
        raise HTTPException(status_code=409, detail={
            "code": "WORKFLOW_DATA_REVISION_CONFLICT",
            "message": str(exc),
            "section": exc.section,
            "server_revision": exc.server_revision,
            "client_base_revision": exc.client_revision,
        }) from exc
    except WorkflowDataCorruption as exc:
        raise HTTPException(status_code=500, detail={
            "code": "WORKFLOW_DATA_CORRUPT",
            "message": str(exc),
            "path": os.path.relpath(exc.path, WORKSPACE_ROOT),
        }) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/workflow-user-data/events")
def append_workflow_operation_event(body: WorkflowOperationEventRequest):
    from backend.workflow_user_data_store import record_operation_event
    return record_operation_event(body.event)


@app.get("/api/workflow-data/health")
def get_workflow_data_health():
    from backend.workflow_user_data_store import workflow_data_health
    return workflow_data_health()


@app.get("/api/workflow-data/export")
def export_workflow_data(include_runs: bool = False):
    from backend.workflow_user_data_store import WorkflowDataCorruption, export_workflow_data as build_export
    try:
        result = build_export(include_runs=include_runs)
    except WorkflowDataCorruption as exc:
        raise HTTPException(status_code=500, detail={
            "code": "WORKFLOW_DATA_EXPORT_BLOCKED",
            "message": f"检测到损坏文件，已停止导出：{os.path.relpath(exc.path, WORKSPACE_ROOT)}",
            "next_action": "请先运行 workspace 健康检查并从备份恢复，系统没有生成不完整迁移包。",
        }) from exc
    _record_workflow_operation("export", "workflow_data", str(result.get("manifest", {}).get("workspace_id") or "workspace"))
    return result


@app.post("/api/workflow-data/import")
def import_workflow_data(body: WorkflowDataImportRequest):
    from backend.workflow_user_data_store import WorkflowDataCorruption, import_workflow_data as apply_import
    try:
        return apply_import(body.package, conflict_mode=body.conflict_mode)
    except WorkflowDataCorruption as exc:
        raise HTTPException(status_code=500, detail={
            "code": "WORKFLOW_DATA_CORRUPT",
            "message": str(exc),
            "path": os.path.relpath(exc.path, WORKSPACE_ROOT),
            "recovery": "导入已停止，原数据未被覆盖；请从导入前备份恢复或修复损坏文件。",
        }) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={
            "code": "WORKFLOW_DATA_IMPORT_INVALID",
            "message": str(exc),
        }) from exc


@app.get("/api/workflow-runs")
def list_workflow_runs(
    novel_name: Optional[str] = None,
    workflow_id: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    limit: int = 200,
):
    from backend.run_history_store import RunHistoryStore

    return {
        "runs": RunHistoryStore().list(
            novel_name=novel_name,
            workflow_id=workflow_id,
            date_from=date_from,
            date_to=date_to,
            limit=limit,
        )
    }


@app.get("/api/workflow-runs/{run_id}")
def get_workflow_run(run_id: str):
    from backend.run_history_store import RunHistoryStore

    record = RunHistoryStore().load(run_id)
    if not record:
        raise HTTPException(status_code=404, detail="运行记录不存在")
    return record.to_dict()


def _guard_workflow_resume(record, store) -> None:
    """拒绝并发续跑与已被后续 attempt/重跑取代的旧断点。"""
    from backend.workflow_engine import validate_workflow

    workflow = record.workflow_snapshot if isinstance(record.workflow_snapshot, dict) else {}
    target_id = str(record.resume_node_id or record.failed_node_id or "")
    ok, errors = validate_workflow(workflow)
    node_ids = {
        str(node.get("id") or "")
        for node in (workflow.get("nodes") or [])
        if isinstance(node, dict)
    }
    if not ok or not target_id or target_id not in node_ids:
        raise HTTPException(status_code=409, detail={
            "code": "WORKFLOW_CHECKPOINT_INVALID",
            "message": "运行快照或续跑节点已损坏，已阻止不安全续跑",
            "errors": errors[:5],
        })
    if is_running(record.novel_name) or (
        record.run_kind == "test" and is_test_running(record.novel_name)
    ):
        raise HTTPException(status_code=409, detail={
            "code": "WORKFLOW_RUN_BUSY",
            "message": "该小说已有工作流正在运行，请等待当前任务结束",
        })
    newer = store.newer_chapter_run(record)
    stale_reason = ""
    newer_run_id = ""
    if newer:
        stale_reason = "该断点之后已产生新的同章运行，为防止覆盖新正文已禁用续跑"
        newer_run_id = newer.run_id
    artifact = (
        (record.context_state or {}).get("chapter_artifact")
        if isinstance(record.context_state, dict)
        else None
    )
    if not stale_reason and isinstance(artifact, dict):
        current = nm.get_chapter_content(record.novel_name, int(record.chapter_number))
        current_exists = current is not None
        current_hash = (
            hashlib.sha256(str(current or "").encode("utf-8")).hexdigest()
            if current_exists
            else ""
        )
        if (
            current_exists != bool(artifact.get("exists"))
            or current_hash != str(artifact.get("sha256") or "")
        ):
            stale_reason = "该断点保存后章节正文已发生变化，为防止覆盖新内容已禁用续跑"
    if not stale_reason:
        return
    record.resumable = False
    record.resume_reason = stale_reason
    try:
        store.save(record)
    except Exception:
        pass
    raise HTTPException(status_code=409, detail={
        "code": "WORKFLOW_RUN_STALE",
        "message": record.resume_reason,
        **({"newer_run_id": newer_run_id} if newer_run_id else {}),
        "next_action": "请查看最新运行记录，或重新开始该章工作流",
    })


@app.post("/api/workflow-runs/{run_id}/resume")
async def resume_workflow_run(run_id: str):
    """从安全的失败节点续跑；复用已完成节点的 DocumentSlot。"""
    from backend.run_history_store import RunHistoryStore
    from backend.workflow_user_data_store import record_operation_event

    store = RunHistoryStore()
    record = store.load(run_id)
    if not record:
        raise HTTPException(status_code=404, detail="运行记录不存在")
    if record.status not in ("error", "interrupted", "cancelled") or not record.resumable:
        raise HTTPException(status_code=409, detail={
            "code": "WORKFLOW_RUN_NOT_RESUMABLE",
            "message": record.resume_reason or "该运行不在安全续跑边界内",
            "saved": "历史记录与已完成节点输出仍保留",
            "next_action": "请从头重跑，或检查失败节点后创建副本再运行",
        })
    if not record.novel_name or record.chapter_number is None:
        raise HTTPException(status_code=400, detail="运行记录缺少小说或章节信息")
    if not nm.get_novel_info(record.novel_name):
        raise HTTPException(status_code=404, detail="关联小说不存在，无法续跑")
    _guard_workflow_resume(record, store)
    if record.run_kind != "test":
        _assert_continue_workspace_ready(record.novel_name)
    workflow = dict(record.workflow_snapshot or {})
    resume_node_id = str(record.resume_node_id or record.failed_node_id or "")
    if not workflow or not resume_node_id:
        raise HTTPException(status_code=409, detail="运行快照或失败节点缺失，无法安全续跑")

    record_operation_event({
        "action": "resume",
        "object_type": "workflow_run",
        "object_id": record.run_id,
        "run_id": record.run_id,
        "result": "started",
    })

    async def stream():
        async for event in runner.run_generate_chapter(
            record.novel_name,
            int(record.chapter_number),
            workflow_override=workflow,
            user_hint=str((record.run_inputs or {}).get("user_requirement") or ""),
            dry_run=record.run_kind == "test",
            run_scope="resume",
            target_node_id=resume_node_id,
            initial_document_slots=list(record.document_slots or []),
            initial_node_states=dict(record.node_states or {}),
            initial_context_state=dict(record.context_state or {}),
            parent_run_id=record.run_id,
            attempt=int(record.attempt or 1) + 1,
        ):
            yield _sse_payload(event)

    return _sse_stream(stream())


@app.post("/api/workflow-runs/{run_id}/resume/start")
def start_resume_workflow_run(run_id: str):
    """后台续跑正文工作流，页面断开不会终止任务。"""
    from backend.run_history_store import RunHistoryStore
    from backend.workflow_user_data_store import record_operation_event

    store = RunHistoryStore()
    record = store.load(run_id)
    if not record:
        raise HTTPException(status_code=404, detail="运行记录不存在")
    if record.run_kind == "test" or record.content_type != "novel_chapter":
        raise HTTPException(status_code=409, detail="仅正文工作流生成支持后台断点续跑")
    if record.status not in ("error", "interrupted", "cancelled") or not record.resumable:
        raise HTTPException(status_code=409, detail={
            "code": "WORKFLOW_RUN_NOT_RESUMABLE",
            "message": record.resume_reason or "该正文运行不在安全续跑边界内",
        })
    if not nm.get_novel_info(record.novel_name):
        raise HTTPException(status_code=404, detail="关联小说不存在，无法续跑")
    _guard_workflow_resume(record, store)
    _assert_continue_workspace_ready(record.novel_name)
    try:
        runner.start_resume_workflow_detached(record)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    record.status = "resumed"
    record.resumable = False
    record.resume_reason = "已创建新的续跑 attempt，请查看最新运行记录"
    store.save(record)
    record_operation_event({
        "action": "resume",
        "object_type": "workflow_run",
        "object_id": record.run_id,
        "run_id": record.run_id,
        "result": "started",
    })
    return {
        "started": True,
        "parent_run_id": record.run_id,
        "novel_name": record.novel_name,
        "chapter_number": record.chapter_number,
        "resume_node_id": record.resume_node_id or record.failed_node_id,
        "attempt": int(record.attempt or 1) + 1,
    }


@app.delete("/api/workflow-runs/{run_id}")
def delete_workflow_run(run_id: str):
    from backend.run_history_store import RunHistoryStore

    if not RunHistoryStore().delete(run_id):
        raise HTTPException(status_code=404, detail="运行记录不存在")
    return {"ok": True, "run_id": run_id}


@app.get("/api/workflow-templates/catalog")
def list_workflow_templates_catalog():
    from backend.workflow_store import list_workflow_catalog
    return list_workflow_catalog()


@app.get("/api/workflow-templates")
def list_workflow_templates():
    from backend.workflow_store import list_custom_templates, list_preset_templates
    return {
        "presets": list_preset_templates(),
        "custom": list_custom_templates(),
    }


@app.get("/api/workflow-templates/stats")
def list_workflow_template_stats():
    from backend.workflow_meta_store import list_all_template_stats
    return {"stats": list_all_template_stats()}


@app.get("/api/workflow-templates/{template_id}")
def get_workflow_template(template_id: str):
    from backend.workflow_store import load_custom_template, load_preset_template
    tid = str(template_id or "").strip()
    wf = load_custom_template(tid) or load_preset_template(tid)
    if not wf:
        raise HTTPException(status_code=404, detail="工作流模板不存在")
    return wf


@app.post("/api/workflow-templates")
def create_workflow_template(body: CustomWorkflowTemplateRequest):
    from backend.workflow_engine import validate_workflow
    from backend.workflow_store import WorkflowRevisionConflict, save_custom_template
    # 新建时允许只含开始/结束边界节点的结构化草稿；真正保存更新和执行时
    # 仍要求至少存在一个可执行节点。
    ok, errors = validate_workflow(body.workflow, require_executable=False)
    if not ok:
        raise HTTPException(status_code=400, detail="；".join(errors))
    try:
        saved = save_custom_template(body.workflow, base_revision=body.base_revision, create=True)
        _record_workflow_operation("create", "workflow", str(saved.get("id") or ""), object_revision=saved.get("revision"))
        return saved
    except WorkflowRevisionConflict as e:
        raise HTTPException(status_code=409, detail={
            "code": "WORKFLOW_REVISION_CONFLICT",
            "message": str(e),
            "workflow_id": e.workflow_id,
            "server_revision": e.server_revision,
            "client_base_revision": e.client_base_revision,
        })
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.put("/api/workflow-templates/{template_id}")
def update_workflow_template(template_id: str, body: CustomWorkflowTemplateRequest):
    from backend.workflow_engine import validate_workflow
    from backend.workflow_store import WorkflowRevisionConflict, save_custom_template
    wf = dict(body.workflow or {})
    wf["id"] = str(template_id or "").strip()
    # 自定义工作流在创作中心按草稿持续保存；运行入口仍执行完整可运行校验。
    ok, errors = validate_workflow(wf, require_executable=False)
    if not ok:
        raise HTTPException(status_code=400, detail="；".join(errors))
    try:
        saved = save_custom_template(wf, base_revision=body.base_revision)
        _record_workflow_operation("update", "workflow", str(saved.get("id") or ""), object_revision=saved.get("revision"))
        return saved
    except WorkflowRevisionConflict as e:
        raise HTTPException(status_code=409, detail={
            "code": "WORKFLOW_REVISION_CONFLICT",
            "message": str(e),
            "workflow_id": e.workflow_id,
            "server_revision": e.server_revision,
            "client_base_revision": e.client_base_revision,
        })
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/workflow-templates/{template_id}")
def delete_workflow_template(template_id: str):
    from backend.workflow_store import delete_custom_template, get_preset_ids
    tid = str(template_id or "").strip()
    if tid in get_preset_ids():
        raise HTTPException(status_code=400, detail="不能删除系统预设模板")
    if not delete_custom_template(tid):
        raise HTTPException(status_code=404, detail="自定义模板不存在")
    _record_workflow_operation("delete", "workflow", tid)
    return {"deleted": True, "id": tid}


@app.get("/api/workflow-templates/{template_id}/stats")
def get_workflow_template_stats(template_id: str):
    from backend.workflow_meta_store import get_template_stats
    tid = str(template_id or "").strip()
    if not tid:
        raise HTTPException(status_code=400, detail="template_id 不能为空")
    return get_template_stats(tid)


@app.post("/api/workflow-templates/{template_id}/install")
def install_workflow_template(template_id: str, body: Optional[Dict[str, Any]] = None):
    from backend.workflow_meta_store import record_template_install
    tid = str(template_id or "").strip()
    if not tid:
        raise HTTPException(status_code=400, detail="template_id 不能为空")
    novel_name = ""
    if isinstance(body, dict):
        novel_name = str(body.get("novel_name") or body.get("novel_id") or "").strip()
    try:
        return record_template_install(tid, novel_name=novel_name)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/universe/graph")
def get_universe_graph():
    """宇宙图谱数据：小说 / 工作流 / 资产聚合。"""
    from backend.workflow_store import list_custom_templates, list_preset_templates
    from backend.workflow_assets_store import list_workflow_assets
    from backend.workflow_meta_store import get_workflow_last_run

    novels = nm.list_novels() if hasattr(nm, "list_novels") else []
    presets = list_preset_templates()
    custom = list_custom_templates()
    assets = list_workflow_assets()

    nodes = [{"id": "core", "type": "core", "label": "Novel Core", "ref_id": None}]
    edges = []
    node_ids = {"core"}

    def add_node(node):
        if node["id"] in node_ids:
            return
        node_ids.add(node["id"])
        nodes.append(node)

    def add_edge(source, target, relation):
        if source in node_ids and target in node_ids:
            edges.append({"id": f"{source}->{target}:{relation}", "source": source, "target": target, "relation": relation})

    for t in custom + presets:
        is_preset = any(p.get("id") == t.get("id") for p in presets)
        wid = f"wf:{t['id']}"
        last_run = get_workflow_last_run(t["id"]) or t.get("updated_at") or ""
        add_node({
            "id": wid,
            "type": "workflow",
            "label": t.get("name") or t["id"],
            "ref_id": t["id"],
            "preset": is_preset,
            "updated_at": last_run,
        })
        add_edge("core", wid, "powers")

    for n in novels:
        name = str(n.get("name") or n.get("display_name") or "")
        if not name:
            continue
        nid = f"novel:{name}"
        done = int(n.get("completed_chapters") or 0)
        total = int((n.get("config") or {}).get("chapters") or 0)
        add_node({
            "id": nid,
            "type": "novel",
            "label": str(n.get("display_name") or name),
            "ref_id": name,
            "health": min(1.0, done / total) if total > 0 else 0,
            "updated_at": n.get("updated_at") or "",
        })
        add_edge("core", nid, "creates")
        try:
            from backend.workflow_store import get_novel_workflow
            wf = get_novel_workflow(name)
            bound = str(wf.get("template_id") or wf.get("id") or "")
            if bound and f"wf:{bound}" in node_ids:
                add_edge(nid, f"wf:{bound}", "drives")
        except Exception:
            pass

    for a in assets:
        aid = f"asset:{a.get('id')}"
        add_node({
            "id": aid,
            "type": "asset",
            "label": a.get("name") or "未命名资产",
            "ref_id": a.get("id"),
            "updated_at": a.get("updated_at") or "",
        })
        add_edge("core", aid, "stores")

    return {
        "nodes": nodes,
        "edges": edges,
        "meta": {
            "novels": len([n for n in nodes if n.get("type") == "novel"]),
            "workflows": len([n for n in nodes if n.get("type") == "workflow"]),
            "assets": len([n for n in nodes if n.get("type") == "asset"]),
        },
    }


@app.get("/api/novels/{novel_name}/progress")
def get_novel_progress(novel_name: str):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    from backend.workflow_meta_store import get_novel_last_run
    from backend.novel_manager import StateManager, _state_path

    meta = nm.get_novel_info(novel_name) or {}
    state = StateManager(_state_path(novel_name)).load_world_state() or {}
    outline = state.get("大纲") or {}
    novel_info = outline.get("小说信息") or {}
    total_chapters = int(novel_info.get("总章节数") or (meta.get("config") or {}).get("chapters") or 0)
    completed = int(meta.get("completed_chapters") or 0)
    volumes = outline.get("卷纲") or outline.get("分卷") or []
    volume_done = len([v for v in volumes if isinstance(v, dict) and (v.get("章节") or v.get("chapters"))]) if volumes else 0
    outline_done = bool(novel_info.get("书名") or novel_info.get("总章节数"))
    entities = state.get("实体") or state.get("entities") or {}
    world_state_done = bool(entities) or bool(state.get("当前剧情"))

    return {
        "novel_id": novel_name,
        "outline_done": outline_done,
        "volume_done": volume_done,
        "chapter_done": completed,
        "chapter_total": total_chapters,
        "world_state_done": world_state_done,
        "last_run_at": get_novel_last_run(novel_name) or meta.get("updated_at") or "",
        "progress_ratio": min(1.0, completed / total_chapters) if total_chapters > 0 else 0,
    }


@app.get("/api/workflow-assets")
def list_workflow_assets_api():
    from backend.workflow_assets_store import list_workflow_assets
    return {"assets": list_workflow_assets()}


@app.get("/api/workflow-assets/official")
def list_official_workflow_assets_api(include_hidden: bool = False):
    """官方创作资产目录。默认仅返回 catalog_visible 项。"""
    from backend.workflow_official_assets_store import list_official_assets
    return {"assets": list_official_assets(catalog_visible_only=not include_hidden)}


@app.get("/api/workflow-assets/official/{asset_id}")
def get_official_workflow_asset_api(asset_id: str):
    from backend.workflow_official_assets_store import load_official_asset
    asset = load_official_asset(asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="官方创作资产不存在")
    return asset


@app.get("/api/workflow-assets/{asset_id}")
def get_workflow_asset_api(asset_id: str):
    from backend.workflow_assets_store import load_workflow_asset
    asset = load_workflow_asset(asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="创作资产不存在")
    return asset


@app.post("/api/workflow-assets")
def create_workflow_asset_api(body: WorkflowAssetRequest):
    from backend.workflow_assets_store import save_workflow_asset
    try:
        saved = save_workflow_asset(body.model_dump(), base_revision=body.base_revision)
        _record_workflow_operation("create", "workflow_asset", str(saved.get("id") or ""), object_revision=saved.get("revision"))
        return saved
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.put("/api/workflow-assets/{asset_id}")
def update_workflow_asset_api(asset_id: str, body: WorkflowAssetRequest):
    from backend.workflow_assets_store import save_workflow_asset
    data = body.model_dump()
    data["id"] = str(asset_id or "").strip()
    try:
        saved = save_workflow_asset(data, base_revision=body.base_revision)
        _record_workflow_operation("update", "workflow_asset", str(saved.get("id") or ""), object_revision=saved.get("revision"))
        return saved
    except ValueError as e:
        if str(e).startswith("WORKFLOW_ASSET_REVISION_CONFLICT:"):
            server_revision = int(str(e).rsplit(":", 1)[-1])
            raise HTTPException(status_code=409, detail={
                "code": "WORKFLOW_ASSET_REVISION_CONFLICT",
                "message": "创作资产已在其他窗口修改",
                "server_revision": server_revision,
                "client_base_revision": body.base_revision,
            }) from e
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/workflow-assets/{asset_id}")
def delete_workflow_asset_api(asset_id: str):
    from backend.workflow_assets_store import delete_workflow_asset
    if not delete_workflow_asset(asset_id):
        raise HTTPException(status_code=404, detail="创作资产不存在")
    _record_workflow_operation("delete", "workflow_asset", asset_id)
    return {"deleted": True, "id": asset_id}


@app.post("/api/workflow-assets/import-local")
def import_local_workflow_assets(body: ImportLocalAssetsRequest):
    from backend.workflow_assets_store import import_local_assets
    result = import_local_assets(body.assets)
    _record_workflow_operation("import", "workflow_asset", "browser_legacy", result="ok")
    return result


@app.get("/api/workflow-pet")
def get_workflow_pet():
    from backend.workflow_pet_store import export_workflow_pet
    return export_workflow_pet()



@app.put("/api/workflow-pet")
def update_workflow_pet(body: WorkflowPetConfigRequest):
    from backend.workflow_pet_store import save_workflow_pet_config

    result = save_workflow_pet_config(body.model_dump())
    return result


@app.post("/api/workflow-pet/packs")
def create_workflow_pet_pack(body: WorkflowPetPackRequest):
    from backend.workflow_pet_store import create_pet_pack

    result = create_pet_pack(body.name)
    return result


@app.post("/api/workflow-pet/packs/export")
def export_workflow_pet_packs(body: WorkflowPetPackExportRequest):
    """导出形象包为 .winkpet.json（format=wink-desktop-pet-packs）。"""
    from backend.workflow_pet_store import export_pet_packs_bundle
    try:
        return export_pet_packs_bundle(body.pack_ids or None)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/workflow-pet/packs/import")
def import_workflow_pet_packs(body: WorkflowPetPackImportRequest):
    """导入 .winkpet.json；每个条目新建形象，不覆盖现有包。"""
    from backend.workflow_pet_store import import_pet_packs_bundle
    try:
        return import_pet_packs_bundle(body.bundle or {})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"导入形象失败：{exc}") from exc


@app.post("/api/workflow-pet/packs/{pack_id}/duplicate")
def duplicate_workflow_pet_pack(pack_id: str, body: WorkflowPetPackRequest):
    from backend.workflow_pet_store import duplicate_pet_pack
    try:
        return duplicate_pet_pack(pack_id, body.name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.put("/api/workflow-pet/packs/{pack_id}")
def rename_workflow_pet_pack(pack_id: str, body: WorkflowPetPackRequest):
    from backend.workflow_pet_store import rename_pet_pack
    try:
        result = rename_pet_pack(pack_id, body.name)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/workflow-pet/packs/{pack_id}/activate")
def activate_workflow_pet_pack(pack_id: str):
    from backend.workflow_pet_store import activate_pet_pack
    try:
        result = activate_pet_pack(pack_id)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/workflow-pet/packs/{pack_id}")
def delete_workflow_pet_pack(pack_id: str):
    from backend.workflow_pet_store import delete_pet_pack
    try:
        result = delete_pet_pack(pack_id)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"删除形象文件失败：{exc}") from exc


@app.delete("/api/workflow-pet/packs/{pack_id}/images/{state}")
def clear_workflow_pet_pack_image(pack_id: str, state: str):
    from backend.workflow_pet_store import clear_pack_state_image
    try:
        result = clear_pack_state_image(pack_id, state)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/workflow-pet/images/batch")
def upload_workflow_pet_images_batch(body: WorkflowPetImageBatchRequest, pack_id: str = ""):
    """一次事务提交六态裁切结果；任一图片无效时保留原形象包。"""
    from backend.workflow_pet_store import save_workflow_pet_images_batch
    try:
        result = save_workflow_pet_images_batch(
            body.images,
            pack_id=pack_id or None,
            require_all_states=True,
        )
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/workflow-pet/images/{state}")
def upload_workflow_pet_image(state: str, body: WorkflowPetImageRequest, pack_id: str = ""):
    from backend.workflow_pet_store import save_workflow_pet_image
    try:
        result = save_workflow_pet_image(state, body.data_url, pack_id=pack_id or None)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/workflow-pet/animations/{state}")
def upload_workflow_pet_animation(state: str, body: WorkflowPetAnimationRequest, pack_id: str = ""):
    from backend.workflow_pet_store import save_workflow_pet_animation
    try:
        result = save_workflow_pet_animation(
            state,
            body.data_url,
            source_data_url=body.source_data_url,
            frame_data_urls=body.frame_data_urls,
            crops=body.crops,
            columns=body.columns,
            frames=body.frames,
            fps=body.fps,
            loop=body.loop,
            pack_id=pack_id or None,
        )
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/workflow-pet/packs/{pack_id}/animations/{state}")
def clear_workflow_pet_pack_animation(pack_id: str, state: str):
    from backend.workflow_pet_store import clear_pack_state_animation
    try:
        result = clear_pack_state_animation(pack_id, state)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.patch("/api/workflow-pet/packs/{pack_id}/animations/{state}")
def update_workflow_pet_pack_animation(
    pack_id: str,
    state: str,
    body: WorkflowPetAnimationSettingsRequest,
):
    from backend.workflow_pet_store import update_workflow_pet_animation_settings
    try:
        result = update_workflow_pet_animation_settings(
            pack_id,
            state,
            fps=body.fps,
            loop=body.loop,
            direction=body.direction,
        )
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/workflow-pet/images/{filepath:path}")
def get_workflow_pet_image(filepath: str):
    from backend.workflow_pet_store import read_image_asset
    asset = read_image_asset(filepath)
    if not asset:
        raise HTTPException(status_code=404, detail="桌宠素材不存在")
    payload, media_type = asset
    return Response(
        content=payload,
        media_type=media_type,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@app.get("/api/novels/{novel_name}/chapter-workflow")
def get_chapter_workflow(novel_name: str):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    from backend.workflow_store import get_novel_workflow, get_novel_workflow_mode
    from backend.workflow_engine import validate_workflow
    wf = get_novel_workflow(novel_name)
    ok, errors = validate_workflow(wf)
    return {
        "workflow": wf,
        "write_mode": get_novel_workflow_mode(novel_name),
        "valid": ok,
        "errors": errors,
    }


@app.put("/api/novels/{novel_name}/chapter-workflow")
def save_chapter_workflow(novel_name: str, body: ChapterWorkflowSaveRequest):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    from backend.workflow_engine import validate_workflow
    from backend.workflow_store import save_novel_workflow
    ok, errors = validate_workflow(body.workflow)
    if not ok:
        raise HTTPException(status_code=400, detail="；".join(errors))
    saved = save_novel_workflow(novel_name, body.workflow)
    _record_workflow_operation("update", "novel_workflow", novel_name, object_revision=saved.get("revision"))
    return saved


@app.post("/api/novels/{novel_name}/chapter-workflow/bind")
def bind_chapter_workflow_template(novel_name: str, body: BindWorkflowTemplateRequest):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    from backend.workflow_store import bind_novel_workflow_template
    try:
        saved = bind_novel_workflow_template(novel_name, body.template_id)
        _record_workflow_operation(
            "bind",
            "novel_workflow",
            novel_name,
            object_revision=saved.get("revision"),
        )
        return saved
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.put("/api/novels/{novel_name}/chapter-workflow/mode")
def save_chapter_workflow_mode(novel_name: str, body: ChapterWorkflowModeRequest):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    from backend.workflow_store import save_novel_workflow_mode
    result = save_novel_workflow_mode(novel_name, body.mode)
    _record_workflow_operation("update_mode", "novel_workflow", novel_name, result="ok")
    return {
        "write_mode": result["write_mode"],
        "updated_at": result["updated_at"],
        "preference_synced": bool(result.get("preference_synced")),
    }


def _assert_chapter_generation_allowed(novel_name: str, chapter_number: int) -> None:
    _assert_continue_workspace_ready(novel_name)
    try:
        nm.assert_can_start_chapter(novel_name, chapter_number)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if chapter_number > 1 and not nm.is_chapter_state_updated(novel_name, chapter_number - 1):
        raise HTTPException(
            status_code=400,
            detail=f"请先完成第{chapter_number - 1}章的检验与状态更新",
        )


def _get_workflow_test_context_or_404(novel_name: str) -> Dict[str, Any]:
    context = nm.get_workflow_test_context(novel_name)
    if context is None:
        raise HTTPException(status_code=404, detail="小说不存在")
    return context


def _assert_no_workflow_test_running(novel_name: str) -> None:
    if is_test_running(novel_name):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "TEST_RUN_BUSY",
                "message": "该小说正在试运行，结束后才能修改正文或正式生成",
            },
        )


@app.get("/api/novels/{novel_name}/workflow-test-context")
def get_workflow_test_context(novel_name: str):
    """试运行只读取本书当前状态：最新已状态更新章作为基线，下一章作为模拟目标。"""
    return _get_workflow_test_context_or_404(novel_name)


@app.post("/api/novels/{novel_name}/generate/chapter/{chapter_number}")
async def generate_chapter(
    novel_name: str,
    chapter_number: int,
    body: GenerateChapterRequest = GenerateChapterRequest(),
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    if is_running(novel_name):
        raise HTTPException(status_code=409, detail="已有生成任务在执行，请稍后再试")
    _assert_no_workflow_test_running(novel_name)
    _assert_chapter_generation_allowed(novel_name, chapter_number)
    workflow_id = str(body.workflow_id or "").strip()
    async def stream():
        async for event in runner.run_generate_chapter(
            novel_name,
            chapter_number,
            workflow_id=workflow_id,
        ):
            yield _sse_payload(event)
    return _sse_stream(stream())


def _guard_workflow_test_start(novel_name: str) -> Dict[str, Any]:
    context = _get_workflow_test_context_or_404(novel_name)
    if is_test_running(novel_name):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "TEST_RUN_BUSY",
                "message": "已有试运行在执行，请稍后再试",
            },
        )
    if is_running(novel_name):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "LIVE_RUN_BUSY",
                "message": "该小说正在正式生成，当前状态尚未稳定，无法开始试运行",
            },
        )
    return context


def _workflow_test_stream(
    novel_name: str,
    body: WorkflowTestRunRequest,
):
    """以服务端当前状态基线执行安全、完整的工作流试运行。"""
    context = _guard_workflow_test_start(novel_name)
    chapter_number = int(context["target_chapter"])
    wf = body.workflow if isinstance(body.workflow, dict) else {}

    async def stream():
        async for event in runner.run_generate_chapter(
            novel_name,
            chapter_number,
            workflow_override=wf,
            dry_run=True,
            run_scope="full",
            target_node_id="",
        ):
            yield _sse_payload(event)
    return _sse_stream(stream())


@app.post("/api/novels/{novel_name}/workflow-test")
async def workflow_test_run(
    novel_name: str,
    body: WorkflowTestRunRequest,
):
    """基于小说最新已更新状态，对完整工作流执行一次沙盒试运行。"""
    return _workflow_test_stream(novel_name, body)


@app.post("/api/novels/{novel_name}/generate/chapter/{chapter_number}/workflow-test")
async def legacy_workflow_test_run(
    novel_name: str,
    chapter_number: int,
    body: WorkflowTestRunRequest,
):
    """兼容旧客户端；忽略旧章节号和局部运行参数，统一按当前状态完整试运行。"""
    return _workflow_test_stream(novel_name, body)


@app.post("/api/novels/{novel_name}/generate/chapter/{chapter_number}/write")
async def write_chapter(novel_name: str, chapter_number: int, body: WriteChapterRequest):
    """仅 AI 写作，不执行检验与状态更新。

    尊重本书写作模式：传统模式走直连旧管线（不加载工作流）；工作流模式走 write_only。
    """
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    if is_running(novel_name):
        raise HTTPException(status_code=409, detail="已有生成任务在执行，请稍后再试")
    _assert_no_workflow_test_running(novel_name)
    _assert_chapter_generation_allowed(novel_name, chapter_number)
    if not nm.chapter_exists(novel_name, chapter_number):
        raise HTTPException(status_code=400, detail=f"请先添加第{chapter_number}章空白章")

    pipeline_mode = str(body.pipeline_mode or "").strip().lower()
    if not pipeline_mode:
        from backend.workflow_store import get_novel_workflow_mode
        pipeline_mode = (
            "traditional"
            if get_novel_workflow_mode(novel_name) == "traditional"
            else "write_only"
        )

    async def stream():
        if pipeline_mode == "traditional":
            async for event in runner.run_traditional_generate_chapter(
                    novel_name,
                    chapter_number,
                    user_hint=body.user_hint or "",
                    write_only=True,
            ):
                yield _sse_payload(event)
            return
        async for event in runner.run_generate_chapter(
                novel_name,
                chapter_number,
                pipeline_mode="write_only",
                user_hint=body.user_hint or "",
                workflow_id=str(body.workflow_id or "").strip(),
        ):
            yield _sse_payload(event)

    return _sse_stream(stream())


@app.post("/api/novels/{novel_name}/generate/chapter/{chapter_number}/start")
def start_generate_chapter(novel_name: str, chapter_number: int):
    """
    启动后台章节生成任务（与当前 HTTP 请求解耦）。
    前端可通过 /logs 轮询 running 状态与进度日志。
    """
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    if is_running(novel_name):
        raise HTTPException(status_code=409, detail="已有生成任务在执行，请稍后再试")
    _assert_no_workflow_test_running(novel_name)
    _assert_chapter_generation_allowed(novel_name, chapter_number)
    try:
        runner.start_generate_chapter_detached(novel_name, chapter_number)
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))
    return {"started": True, "novel_name": novel_name, "chapter_number": chapter_number}


@app.post("/api/novels/{novel_name}/generate/cancel")
def cancel_generate(novel_name: str, body: CancelGenerateRequest = CancelGenerateRequest()):
    """请求停止当前小说的后台章节生成或试运行。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    kind = str(body.run_kind or "auto").strip().lower() or "auto"
    if kind == "auto":
        if is_running(novel_name):
            kind = "live"
        elif is_test_running(novel_name):
            kind = "test"
        else:
            return {"cancelled": False, "message": "当前没有进行中的生成任务"}
    elif kind in ("test", "dry_run"):
        if not is_test_running(novel_name):
            return {"cancelled": False, "message": "当前没有进行中的试运行", "run_kind": "test"}
        kind = "test"
    else:
        if not is_running(novel_name):
            return {"cancelled": False, "message": "当前没有进行中的生成任务", "run_kind": "live"}
        kind = "live"
    effective_skip_rollback = True
    if kind == "live":
        effective_skip_rollback = bool(body.skip_rollback)
        status = get_generation_status(novel_name)
        current_chapter = status.get("current_chapter")
        if (
            current_chapter
            and str(status.get("mode") or "").strip().lower() == "batch"
            and str(status.get("current_step") or "").strip().lower() == "done"
            and nm.is_chapter_state_updated(novel_name, int(current_chapter))
        ):
            effective_skip_rollback = True
    accepted = runner.request_cancel(
        novel_name,
        skip_rollback=effective_skip_rollback,
        run_kind=kind,
    )
    if not accepted:
        return {
            "cancelled": False,
            "message": "任务已完成或当前没有可取消的工作",
            "run_kind": kind,
        }
    _record_workflow_operation("cancel", "novel_generation", novel_name, result="requested")
    return {
        "cancelled": True,
        "novel_name": novel_name,
        "skip_rollback": effective_skip_rollback,
        "run_kind": kind,
    }


@app.post("/api/novels/{novel_name}/generate/chapter/{chapter_number}/interrupt_finalize")
def interrupt_finalize_chapter(novel_name: str, chapter_number: int, body: InterruptFinalizeRequest):
    """打断生成后，以当前正文执行后续逻辑检查与状态更新。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    try:
        return runner.finalize_interrupted_chapter(
            novel_name,
            chapter_number,
            body.content,
            body.chapter_name,
            body.force_logic_check,
            workflow_id=str(body.workflow_id or "").strip(),
        )
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/novels/{novel_name}/chapters/{chapter_number}/finalize")
def finalize_chapter(novel_name: str, chapter_number: int, body: InterruptFinalizeRequest):
    """以当前正文执行逻辑检验（可按书设置跳过）与状态更新，并标记本章已完成。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    try:
        return runner.finalize_interrupted_chapter(
            novel_name,
            chapter_number,
            body.content,
            body.chapter_name,
            body.force_logic_check,
            workflow_id=str(body.workflow_id or "").strip(),
        )
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/novels/{novel_name}/chapters/{chapter_number}/refresh-state")
def refresh_chapter_state_memory(novel_name: str, chapter_number: int, body: InterruptFinalizeRequest):
    """根据当前正文重新执行状态更新（不跑逻辑检验），用于润色/手改后同步记忆。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    try:
        return runner.refresh_chapter_state_memory(
            novel_name,
            chapter_number,
            body.content,
            body.chapter_name,
            user_hint=body.user_hint or "",
            workflow_id=str(body.workflow_id or "").strip(),
        )
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/novels/{novel_name}/chapters/{chapter_number}/refresh-state/stream")
def refresh_chapter_state_memory_stream(novel_name: str, chapter_number: int, body: InterruptFinalizeRequest):
    if not nm.get_novel_info(novel_name):
        return _sse_stream(iter([_sse_payload({"type": "error", "message": "小说不存在"})]))

    def stream():
        try:
            for evt in runner.iter_refresh_chapter_state_memory_stream(
                novel_name,
                int(chapter_number),
                body.content,
                body.chapter_name,
                user_hint=body.user_hint or "",
                workflow_id=str(body.workflow_id or "").strip(),
            ):
                yield _sse_payload(evt)
        except RuntimeError as e:
            yield _sse_payload({"type": "error", "message": str(e)})
        except ValueError as e:
            yield _sse_payload({"type": "error", "message": str(e)})
        except Exception as e:
            yield _sse_payload({"type": "error", "message": str(e)})

    return _sse_stream(stream())


@app.post("/api/novels/{novel_name}/chapters/{chapter_number}/logic-recheck/stream")
def recheck_chapter_logic_stream(novel_name: str, chapter_number: int, body: InterruptFinalizeRequest):
    if not nm.get_novel_info(novel_name):
        return _sse_stream(iter([_sse_payload({"type": "error", "message": "小说不存在"})]))

    def stream():
        try:
            for evt in runner.iter_recheck_chapter_logic_stream(
                novel_name,
                int(chapter_number),
                body.content,
                body.chapter_name,
                body.verify_issue_indices,
                user_hint=body.user_hint or "",
                workflow_id=str(body.workflow_id or "").strip(),
            ):
                yield _sse_payload(evt)
        except RuntimeError as e:
            yield _sse_payload({"type": "error", "message": str(e)})
        except ValueError as e:
            yield _sse_payload({"type": "error", "message": str(e)})
        except Exception as e:
            yield _sse_payload({"type": "error", "message": str(e)})

    return _sse_stream(stream())


@app.post("/api/novels/{novel_name}/chapters/{chapter_number}/logic-recheck")
def recheck_chapter_logic(novel_name: str, chapter_number: int, body: InterruptFinalizeRequest):
    """对当前正文重新执行逻辑检验，更新质量评估，不更新世界状态。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    try:
        return runner.recheck_chapter_logic(
            novel_name,
            chapter_number,
            body.content,
            body.chapter_name,
            body.verify_issue_indices,
            user_hint=body.user_hint or "",
            workflow_id=str(body.workflow_id or "").strip(),
        )
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/novels/{novel_name}/generate/chapters/start")
def start_generate_chapters(novel_name: str, body: StartGenerateRangeRequest):
    """启动后台批量章节生成任务。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    if is_running(novel_name):
        raise HTTPException(status_code=409, detail="已有生成任务在执行，请稍后再试")
    _assert_no_workflow_test_running(novel_name)
    start_chapter = int(body.start_chapter)
    end_chapter = int(body.end_chapter)
    if start_chapter <= 0 or end_chapter <= 0 or end_chapter < start_chapter:
        raise HTTPException(status_code=400, detail="章节范围无效")
    _assert_chapter_generation_allowed(novel_name, start_chapter)
    workflow_id = str(body.workflow_id or "").strip()
    pipeline_mode = str(body.pipeline_mode or "").strip().lower() or "full"
    try:
        runner.start_generate_range_detached(
            novel_name,
            start_chapter,
            end_chapter,
            workflow_id=workflow_id,
            pipeline_mode=pipeline_mode,
        )
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))
    return {
        "started": True,
        "novel_name": novel_name,
        "start_chapter": start_chapter,
        "end_chapter": end_chapter,
        "workflow_id": workflow_id,
        "pipeline_mode": pipeline_mode,
    }


# ── 世界知识图谱 API ────────────────────────────────────────────────────────────

@app.get("/api/novels/{novel_name}/world-graph")
def get_world_graph(novel_name: str, chapter: int = None):
    """聚合人物/势力/地点节点与关系边，支持按章节时间切片过滤登场实体。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    from backend.world_graph_service import build_world_graph

    em, _, _, _, _ = nm.get_memory_instances(novel_name)
    chapters = nm.list_chapters(novel_name) or []
    max_chapter = max((c.get("chapter_number") or 0 for c in chapters), default=0)
    if max_chapter < 1:
        max_chapter = 1
    at_chapter = chapter if chapter is not None and chapter > 0 else None
    data = build_world_graph(em, max_chapter=max_chapter, at_chapter=at_chapter)
    return data


# ── 记忆系统 API ──────────────────────────────────────────────────────────────

def _latest_chapter_number(chapters: List[Dict[str, Any]]) -> int:
    """Return the real chapter cursor; imported projects may contain gaps."""
    latest = 0
    for chapter in chapters or []:
        try:
            latest = max(latest, int(chapter.get("chapter_number") or 0))
        except (AttributeError, TypeError, ValueError):
            continue
    return latest

@app.get("/api/novels/{novel_name}/memory/entities")
def get_entities(novel_name: str, entity_type: str = None, refresh_lifecycle: bool = False):
    """获取实体索引（可按类型过滤）；refresh_lifecycle=true 时才同步生命周期写盘。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    
    em, _, _, _, _ = nm.get_memory_instances(novel_name)
    
    if refresh_lifecycle:
        chapters = nm.list_chapters(novel_name) or []
        next_chapter = _latest_chapter_number(chapters) + 1
        mem_cfg = nm.get_novel_config(novel_name).get("memory_system", {})
        cooling_window = mem_cfg.get("cooling_window", 20)
        cold_window = mem_cfg.get("cold_window", 50)
        importance_multiplier = mem_cfg.get("importance_cooling_multiplier", 
                                            {"core": 0, "major": 2.0, "minor": 0.5})
        em.update_lifecycle_by_chapter(next_chapter, cooling_window, cold_window, importance_multiplier)
    
    index = em.load_entity_index()
    if entity_type:
        return {"entities": index.get(entity_type, {}), "type": entity_type}
    return {"entities": index}


@app.get("/api/novels/{novel_name}/memory/entities/{entity_id}")
def get_entity_card(novel_name: str, entity_id: str):
    """获取单个实体卡片详情"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    em, _, _, _, _ = nm.get_memory_instances(novel_name)
    card = em.get_entity_card(entity_id, read_only=True)
    if card is None:
        raise HTTPException(status_code=404, detail="实体不存在")
    return card


@app.patch("/api/novels/{novel_name}/memory/entities/{entity_id}")
def patch_entity(novel_name: str, entity_id: str, body: Dict[str, Any]):
    """手动编辑实体字段（name, summary, key_attributes.*, current_state.*）"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    em, _, _, _, _ = nm.get_memory_instances(novel_name)
    ok = em.patch_entity_fields(entity_id, body)
    if not ok:
        raise HTTPException(status_code=404, detail="实体不存在")
    card = em.get_entity_card(entity_id)
    # 如果 name 变了，同步更新 entity_index
    if "name" in body:
        index = em.load_entity_index()
        etype = card["entity_type"]
        if etype in index and entity_id in index[etype]:
            index[etype][entity_id]["name"] = body["name"]
            em.save_entity_index(index)
    return card


@app.put("/api/novels/{novel_name}/memory/entities/{entity_id}/importance")
def set_entity_importance(novel_name: str, entity_id: str, body: Dict[str, Any]):
    """更新实体重要程度（core/major/minor）"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    importance = body.get("importance", "")
    if importance not in ("core", "major", "minor"):
        raise HTTPException(status_code=400, detail="importance 必须为 core/major/minor")
    em, _, _, _, _ = nm.get_memory_instances(novel_name)
    ok = em.set_importance(entity_id, importance)
    if not ok:
        raise HTTPException(status_code=404, detail="实体不存在")
    return {"success": True, "entity_id": entity_id, "importance": importance}


@app.put("/api/novels/{novel_name}/memory/entities/{entity_id}/lifecycle")
def set_entity_lifecycle(novel_name: str, entity_id: str, body: Dict[str, Any]):
    """手动设置实体生命周期（活跃/冷却/冷存/终结）或解除手动锁定以恢复按章节自动计算。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    em, _, _, _, _ = nm.get_memory_instances(novel_name)

    if body.get("auto") is True:
        ok = em.clear_lifecycle_manual(entity_id)
        if not ok:
            raise HTTPException(status_code=404, detail="实体不存在")
        return {"success": True, "entity_id": entity_id, "lifecycle_manual": False}

    status = body.get("lifecycle_status") or body.get("status")
    if not status or not isinstance(status, str):
        raise HTTPException(status_code=400, detail="需要 lifecycle_status，或传 auto=true 解除手动锁定")
    status = status.strip().lower()
    if status not in ("active", "cooling", "cold", "resolved"):
        raise HTTPException(status_code=400, detail="lifecycle_status 须为 active / cooling / cold / resolved")

    cooling_since = body.get("cooling_since_chapter")
    if cooling_since is not None:
        try:
            cooling_since = int(cooling_since)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="cooling_since_chapter 须为整数")

    resolved_chapter = body.get("resolved_chapter")
    if resolved_chapter is not None:
        try:
            resolved_chapter = int(resolved_chapter)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="resolved_chapter 须为整数")

    if status == "resolved" and resolved_chapter is None:
        chapters = nm.list_chapters(novel_name) or []
        resolved_chapter = max(1, _latest_chapter_number(chapters))

    resolved_note = body.get("resolved_note")
    if resolved_note is not None and not isinstance(resolved_note, str):
        raise HTTPException(status_code=400, detail="resolved_note 须为字符串")

    ok = em.set_manual_lifecycle(
        entity_id,
        status,
        cooling_since_chapter=cooling_since,
        resolved_chapter=resolved_chapter,
        resolved_note=resolved_note,
    )
    if not ok:
        raise HTTPException(status_code=404, detail="实体不存在或参数无效")
    card = em.get_entity_card(entity_id, read_only=True)
    return {
        "success": True,
        "entity_id": entity_id,
        "lifecycle_status": card.get("lifecycle_status") if card else status,
        "lifecycle_manual": True if card and card.get("lifecycle_manual") else False,
    }


@app.post("/api/novels/{novel_name}/memory/migrate_importance")
def migrate_importance(novel_name: str):
    """为缺少 importance 字段的实体补填默认值，并从 current_plot 角色系统同步分层"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    em, _, _, _, _ = nm.get_memory_instances(novel_name)

    # 从 current_plot 的角色系统同步分层
    from utils.state_manager import StateManager
    sm = StateManager(nm.get_state_path(novel_name))
    world_state = sm.load_world_state()
    char_system = world_state.get("当前剧情", {}).get("角色系统", {})
    tier_map = {"核心角色": "core", "重要角色": "major", "次要角色": "minor"}
    synced = 0
    for tier_cn, importance in tier_map.items():
        for char_name in char_system.get(tier_cn, {}):
            results = em.search_entities_by_name(char_name, "characters")
            for r in results:
                card = em.get_entity_card(r["entity_id"])
                if card and card.get("importance") != importance:
                    em.set_importance(r["entity_id"], importance)
                    synced += 1

    # 剩余没有 importance 字段的实体补填 minor
    index = em.load_entity_index()
    patched = 0
    for etype, entities in index.items():
        for eid, info in entities.items():
            if "importance" not in info:
                info["importance"] = "minor"
                card = em.get_entity_card(eid, etype, read_only=True)
                if card and "importance" not in card:
                    card["importance"] = "minor"
                    em._save_entity_card(card)
                patched += 1
    em.save_entity_index(index)
    return {"success": True, "synced_from_plot": synced, "patched_minor": patched}


@app.get("/api/novels/{novel_name}/memory/snapshots")
def get_snapshots(novel_name: str):
    """获取快照列表"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    _, snap_m, _, _, _ = nm.get_memory_instances(novel_name)
    return {"snapshots": snap_m.list_all_snapshots()}


@app.get("/api/novels/{novel_name}/memory/snapshots/{chapter_number}")
def get_snapshot(novel_name: str, chapter_number: int):
    """获取指定章节的快照"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    _, snap_m, _, _, _ = nm.get_memory_instances(novel_name)
    snapshot = snap_m.get_latest_snapshot(chapter_number + 1)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="快照不存在")
    return snapshot


@app.get("/api/novels/{novel_name}/memory/foreshadows")
def get_foreshadows(novel_name: str):
    """获取伏笔账本（真实的伏笔状态，来自 ForeshadowLedger）"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    _, _, _, _, fl = nm.get_memory_instances(novel_name)
    all_fs = fl.get_all_foreshadows()
    pending = [f for f in all_fs if f["status"] in ("planted", "dormant", "activated")]
    resolved = [f for f in all_fs if f["status"] == "resolved"]
    return {"pending": pending, "resolved": resolved, "total": len(all_fs)}


@app.get("/api/novels/{novel_name}/memory/state_traces")
def get_state_traces(novel_name: str):
    """获取按章状态追踪账本"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    from utils.state_manager import StateManager
    sm = StateManager(nm.get_state_path(novel_name))
    traces = sm.load_state_traces()
    return {"traces": traces, "total": len(traces)}


# ── 卷纲 API ──────────────────────────────────────────────────────────────────

@app.get("/api/novels/{novel_name}/context_preview")
def get_context_preview(novel_name: str, refresh_lifecycle: bool = False):
    """
    返回下一章生成前的记忆候选池预览。
    注意：这不是最终逐 Agent 注入结果，真实调用时还会按“当前章节相关性”进一步过滤。
    """
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")

    from utils.state_manager import StateManager
    from utils.entity_manager import LIFECYCLE_ACTIVE, LIFECYCLE_COOLING, LIFECYCLE_COLD, LIFECYCLE_RESOLVED

    em, snap_m, mr, etp, fl = nm.get_memory_instances(novel_name)
    sm = StateManager(nm.get_state_path(novel_name))
    world_state = sm.load_world_state()
    chapters = nm.list_chapters(novel_name) or []
    next_chapter = _latest_chapter_number(chapters) + 1

    mem_cfg = nm.get_novel_config(novel_name).get("memory_system", {})
    cooling_window = mem_cfg.get("cooling_window", 20)
    cold_window = mem_cfg.get("cold_window", 50)
    importance_multiplier = mem_cfg.get("importance_cooling_multiplier",
                                        {"core": 0, "major": 2.0, "minor": 0.5})

    if refresh_lifecycle:
        em.update_lifecycle_by_chapter(next_chapter, cooling_window, cold_window, importance_multiplier)

    index = em.load_entity_index()

    # 按注入层级分组（按名字去重，active 优先于 cooling）
    active, cooling, cold_or_resolved = {}, {}, {}
    seen_names = {}  # name -> (eid, priority)  priority: active=2, cooling=1, cold=0

    LC_PRIORITY = {LIFECYCLE_ACTIVE: 2, LIFECYCLE_COOLING: 1, LIFECYCLE_COLD: 0, LIFECYCLE_RESOLVED: 0}

    max_timeline_entries = mem_cfg.get("max_entity_timeline_entries", 5)

    for etype in ("characters", "locations", "items", "factions", "lore"):
        for eid, info in index.get(etype, {}).items():
            lc = info.get("lifecycle_status", LIFECYCLE_ACTIVE)
            card = em.get_entity_card(eid, etype, read_only=True)
            timeline = card.get("timeline", []) if card else []
            entry = {
                "entity_id": eid,
                "name": info["name"],
                "type": etype,
                "importance": info.get("importance", "minor"),
                "lifecycle_status": lc,
                "last_chapter": info.get("last_chapter", 0),
                "current_state": card.get("current_state", {}) if card else {},
                "key_attributes": card.get("key_attributes", {}) if card else {},
                "summary": card.get("summary", "") if card else "",
                "recent_timeline": timeline[-max_timeline_entries:] if timeline else [],
            }
            if lc == LIFECYCLE_COOLING:
                cs = card.get("current_state", {}) if card else {}
                entry["cooling_since"] = card.get("cooling_since") if card else None
                entry["cooling_status"] = cs.get("status", "")
                entry["cooling_location"] = cs.get("location", "")

            name = info["name"]
            cur_priority = LC_PRIORITY.get(lc, 0)
            prev = seen_names.get(name)
            if prev is not None:
                # 已有同名实体，保留优先级更高的
                prev_eid, prev_priority = prev
                if cur_priority <= prev_priority:
                    continue  # 当前优先级低，跳过
                # 当前优先级更高，移除旧的
                for bucket in (active, cooling, cold_or_resolved):
                    bucket.pop(prev_eid, None)

            seen_names[name] = (eid, cur_priority)

            if lc == LIFECYCLE_ACTIVE:
                active[eid] = entry
            elif lc == LIFECYCLE_COOLING:
                cooling[eid] = entry
            else:
                cold_or_resolved[eid] = entry

    # 伏笔
    foreshadow_dormant_window = mem_cfg.get("foreshadow_dormant_window", 30)
    max_active_foreshadows = mem_cfg.get("max_active_foreshadows", 10)
    foreshadow_text = fl.format_pending_for_context(
        current_chapter=next_chapter,
        dormant_window=foreshadow_dormant_window,
        max_count=min(int(max_active_foreshadows or 0), 10)
    ) if fl else ""
    latest_snapshot = snap_m.get_latest_snapshot(next_chapter) if snap_m else None
    recent_state_traces = sm.get_recent_state_traces(next_chapter, count=5)

    block_beat_preview: Dict[str, Any] = {}
    try:
        _vn, _vd = nm.get_current_volume(novel_name, next_chapter)
        if _vd and isinstance(_vd, dict):
            from utils.memory_retriever import build_block_blueprint_from_volume_beats
            _bp = build_block_blueprint_from_volume_beats(_vd, next_chapter)
            if _bp:
                _beat = _bp.get("本块对应剧情块") or _bp.get("本块对应剧情节拍")
                _anchor = ""
                if isinstance(_beat, dict):
                    _anchor = str(_beat.get("主角修为锚点", "") or "").strip()
                _plot = ""
                if isinstance(_beat, dict):
                    _plot = str(
                        _beat.get("块故事", "")
                        or _beat.get("剧情", "")
                        or _beat.get("本块主角目标", "")
                        or ""
                    ).strip()
                _plot_snip = (_plot[:200] + "…") if len(_plot) > 200 else _plot
                _obstacles = _beat.get("主要阻碍") if isinstance(_beat, dict) else None
                if isinstance(_obstacles, list):
                    _obstacles = [str(x).strip() for x in _obstacles if str(x).strip()]
                elif _obstacles is not None:
                    _obstacles = [str(_obstacles).strip()] if str(_obstacles).strip() else []
                else:
                    _obstacles = []
                block_beat_preview = {
                    "卷名或定位": _vn or "",
                    "段落蓝图": _bp.get("段落"),
                    "块内章节范围": _bp.get("块内章节范围") or _bp.get("窗口章节范围"),
                    "剧情块序号": _bp.get("剧情块序号") or _bp.get("剧情节拍序号"),
                    "段尾主角修为": _anchor or None,
                    "本块剧情摘要": _plot_snip or None,
                    "对应章节": str(_beat.get("对应章节", "") or "").strip() if isinstance(_beat, dict) else "",
                    "块故事": _plot[:400] if _plot else "",
                    "本块主角目标": str(_beat.get("本块主角目标", "") or "").strip() if isinstance(_beat, dict) else "",
                    "局面变化": str(_beat.get("局面变化", "") or "").strip() if isinstance(_beat, dict) else "",
                    "期待调控": str(_beat.get("期待调控", "") or "").strip() if isinstance(_beat, dict) else "",
                    "主要阻碍": _obstacles,
                    "前序剧情块提要": str(_bp.get("前序剧情块提要", "") or "").strip() or None,
                    "后续剧情块提要": str(_bp.get("后续剧情块提要", "") or "").strip() or None,
                }
    except Exception:
        block_beat_preview = {}

    last_written = max((int(c.get("chapter_number") or 0) for c in chapters), default=0)
    anchor_for_block = next_chapter if next_chapter > 0 else last_written
    current_block_outline = sm.get_block_outline_for_chapter(anchor_for_block) if anchor_for_block > 0 else None
    next_chapter_ref = sm.load_next_chapter_ref()
    last_trace = None
    if last_written > 0 and recent_state_traces:
        for t in reversed(recent_state_traces):
            if int(t.get("chapter") or 0) == last_written:
                last_trace = t
                break
        if last_trace is None:
            last_trace = recent_state_traces[-1]

    return {
        "preview_mode": "candidate_pool",
        "next_chapter": next_chapter,
        "last_written_chapter": last_written,
        "anchor_chapter": anchor_for_block,
        "current_plot": world_state.get("当前剧情", {}),
        "next_chapter_ref": next_chapter_ref,
        "current_block_outline": current_block_outline,
        "last_chapter_trace": last_trace,
        "active": active,
        "cooling": cooling,
        "cold_or_resolved": cold_or_resolved,
        "foreshadow_context": foreshadow_text,
        "cooling_window": cooling_window,
        "cold_window": cold_window,
        "snapshot_summary": snap_m.get_snapshot_summary(latest_snapshot) if snap_m else "",
        "recent_state_traces": recent_state_traces,
        "max_timeline_entries": max_timeline_entries,
        "block_beat_preview": block_beat_preview,
    }


@app.get("/api/novels/{novel_name}/volume_outlines")
def get_volume_outlines(novel_name: str):
    """获取所有已生成的卷纲（无文件时从大纲卷结构引导骨架，便于未写正文前做剧情规划）"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    return {"volume_outlines": nm.get_volume_outlines_resolved(novel_name)}


@app.put("/api/novels/{novel_name}/volume_outlines/{vol_key}")
@_guard_novel_mutation("保存卷与剧情块规划")
def update_volume_outline(novel_name: str, vol_key: str, body: Dict[str, Any]):
    """手动保存单卷卷纲（前端编辑后保存）"""
    from utils.chapter_plan_helpers import normalize_volume_outline_entry
    from utils.state_manager import StateManager

    info = nm.get_novel_info(novel_name)
    if not info:
        raise HTTPException(status_code=404, detail="小说不存在")
    if not body:
        raise HTTPException(status_code=400, detail="请求体不能为空")
    key = str(vol_key or "").strip()
    state_manager = StateManager(nm.get_state_path(novel_name))
    original_state = state_manager.load_world_state()
    outline = original_state.get("大纲") if isinstance(original_state.get("大纲"), dict) else {}
    volume_structure = (
        outline.get("卷结构")
        if isinstance(outline.get("卷结构"), dict)
        else {}
    )
    if key not in volume_structure:
        raise HTTPException(status_code=404, detail="卷不存在，不能创建脱离大纲的卷纲")
    normalized_body, _ = normalize_volume_outline_entry(dict(body), key)

    original_volume_outlines = nm.get_volume_outlines(novel_name)
    original_entry = original_volume_outlines.get(key)
    original_exists = key in original_volume_outlines
    next_state = dict(original_state)
    next_outline = dict(outline)
    next_volume_structure = dict(volume_structure)
    next_volume_entry = dict(next_volume_structure.get(key) or {})
    if isinstance(normalized_body.get("卷剧情块"), list):
        next_volume_entry["卷剧情块"] = [
            dict(block) for block in normalized_body.get("卷剧情块") or []
            if isinstance(block, dict)
        ]
    if str(normalized_body.get("对应章节") or "").strip():
        next_volume_entry["对应章节"] = str(
            normalized_body.get("对应章节") or "",
        ).strip()
    next_volume_structure[key] = next_volume_entry
    next_outline["卷结构"] = next_volume_structure
    next_state["大纲"] = next_outline

    try:
        nm.save_volume_outline(novel_name, key, normalized_body)
        state_manager.save_world_state(next_state)
    except Exception:
        try:
            if original_exists:
                nm.save_volume_outline(novel_name, key, original_entry or {})
            else:
                nm.remove_volume_outlines(novel_name, [key])
            state_manager.save_world_state(original_state)
        except Exception:
            pass
        raise
    return {
        "success": True,
        "volume_outline": normalized_body,
        "outline": next_outline,
    }


def _set_outline_nested_path(base: Any, path: str, value: Any) -> Dict[str, Any]:
    """按点分路径写入大纲嵌套字段。"""
    import copy

    out: Dict[str, Any] = copy.deepcopy(base) if isinstance(base, dict) else {}
    keys = [k for k in str(path or "").strip().split(".") if k]
    if not keys:
        return out
    cur: Any = out
    for i, k in enumerate(keys[:-1]):
        nxt = keys[i + 1]
        if isinstance(cur, list) and k.isdigit():
            idx = int(k)
            while len(cur) <= idx:
                cur.append({} if not nxt.isdigit() else "")
            cur = cur[idx]
            continue
        if not isinstance(cur, dict):
            break
        if k not in cur or cur[k] is None:
            cur[k] = [] if nxt.isdigit() else {}
        elif isinstance(cur[k], list):
            pass
        elif not isinstance(cur[k], dict):
            cur[k] = [] if nxt.isdigit() else {}
        nxt_val = cur[k]
        if isinstance(nxt_val, list) and nxt.isdigit():
            idx = int(nxt)
            while len(nxt_val) <= idx:
                nxt_val.append({})
        cur = cur[k]
    last = keys[-1]
    if isinstance(cur, list) and last.isdigit():
        idx = int(last)
        while len(cur) <= idx:
            cur.append("")
        cur[idx] = value
    elif isinstance(cur, dict):
        cur[last] = value
    return out


class NovelOutlineMergeRequest(BaseModel):
    patch: Dict[str, Any] = {}


@app.post("/api/novels/{novel_name}/outline/merge")
@_guard_novel_mutation("保存小说大纲")
def merge_novel_outline(novel_name: str, body: NovelOutlineMergeRequest):
    """合并大纲 patch 到本书 world_state（用于预览区 AI 填写 / 批量保存）。"""
    from utils.chapter_plan_helpers import merge_outline_patch_full
    from utils.state_manager import StateManager

    info = nm.get_novel_info(novel_name)
    if not info:
        raise HTTPException(status_code=404, detail="小说不存在")
    patch = body.patch if isinstance(body.patch, dict) else {}
    if not patch:
        raise HTTPException(status_code=400, detail="patch 不能为空")
    state_dir = nm.get_state_path(novel_name)
    sm = StateManager(state_dir)
    state = sm.load_world_state()
    outline = state.get("大纲") or {}
    merged = merge_outline_patch_full(outline, patch)
    state["大纲"] = merged
    sm.save_world_state(state)
    return {"success": True, "outline": merged}


@app.post("/api/novels/{novel_name}/outline/patch")
@_guard_novel_mutation("保存小说大纲字段")
def patch_outline_field(novel_name: str, body: OutlineManualPatchRequest):
    """手动编辑大纲字段（前端双击修改）。"""
    from utils.state_manager import StateManager

    info = nm.get_novel_info(novel_name)
    if not info:
        raise HTTPException(status_code=404, detail="小说不存在")
    path = str(body.path or "").strip()
    if not path:
        raise HTTPException(status_code=400, detail="path 不能为空")
    state_dir = nm.get_state_path(novel_name)
    sm = StateManager(state_dir)
    state = sm.load_world_state()
    outline = state.get("大纲") or {}
    merged = _set_outline_nested_path(outline, path, str(body.value or ""))
    state["大纲"] = merged
    sm.save_world_state(state)
    return {"success": True, "outline": merged, "path": path}


def _novel_router(novel_name: str) -> DeepSeekRouterClient:
    novel_dir = nm.get_novel_dir(novel_name)
    if novel_dir and is_continue_novel_dir(novel_dir):
        return _continue_router(novel_name)
    return DeepSeekRouterClient(novel_dir=novel_dir, config_context="novel")


def _chapter_plan_skill_prompt() -> str:
    for name in ("plot_plan_brainstorm_skill.md", "chapter_plan_brainstorm_skill.md"):
        skill_path = _agent_prompt_file(name)
        try:
            with open(skill_path, "r", encoding="utf-8") as f:
                text = f.read().strip()
                if text:
                    return text
        except Exception:
            continue
    return (
        "你是剧情规划助手（先分析引导、后执行）。读规划状态快照后决定 chating 或 work(scope=volume|block|chapter)。"
        "除 JSON 外不要输出其它内容。"
    )


def _chapter_plan_context(
    novel_name: str,
    vol_key: str,
    block_index: int,
    window_label: str = "",
    user_message: str = "",
):
    from utils.chapter_plan_helpers import resolve_plan_window
    from utils.state_manager import StateManager

    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    vol_outlines = nm.get_volume_outlines_resolved(novel_name) or {}
    vo = vol_outlines.get(vol_key) or {}
    vol_chapter_range = str(vo.get("对应章节") or "").strip()
    if not vol_chapter_range:
        vol_chapter_range = str(
            (StateManager(nm.get_state_path(novel_name)).load_world_state().get("大纲") or {})
            .get("卷结构", {})
            .get(vol_key, {})
            .get("对应章节")
            or "",
        ).strip()
    blocks = vo.get("卷剧情块") if isinstance(vo, dict) else None
    if not isinstance(blocks, list) or block_index < 0 or block_index >= len(blocks):
        raise HTTPException(status_code=400, detail="卷剧情块不存在")
    block = blocks[block_index]
    block_outlines = nm.get_block_outlines(novel_name)
    written = nm.list_written_chapter_numbers(novel_name)
    win_start, win_end, range_label = resolve_plan_window(
        block=block,
        block_outlines=block_outlines,
        vol_key=vol_key,
        written_chapters=written,
        window_label=window_label or "",
        user_message=user_message or "",
        vol_chapter_range=vol_chapter_range,
    )
    world = StateManager(nm.get_state_path(novel_name)).load_world_state()
    vol_basic = (world.get("大纲") or {}).get("卷结构", {}).get(vol_key) or {}
    return {
        "block": block,
        "block_outlines": block_outlines,
        "written": written,
        "win_start": win_start,
        "win_end": win_end,
        "range_label": range_label,
        "vol_basic": vol_basic,
        "full_outline": world.get("大纲") or {},
        "volume_outline": vo,
        "all_volume_outlines": vol_outlines,
        "vol_chapter_range": vol_chapter_range,
    }


@app.get("/api/novels/{novel_name}/block_outlines")
def get_block_outlines(novel_name: str):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    return {"block_outlines": nm.get_block_outlines(novel_name)}


@app.get("/api/novels/{novel_name}/chapter-plan/chat")
def get_chapter_plan_chat(
    novel_name: str,
    vol_key: str,
    block_index: int = 0,
):
    try:
        ctx = _chapter_plan_context(novel_name, vol_key, block_index)
    except HTTPException:
        raise
    messages = nm.get_chapter_plan_chat(novel_name, vol_key, block_index)
    return {
        "messages": messages,
        "window_label": ctx["range_label"],
        "win_start": ctx["win_start"],
        "win_end": ctx["win_end"],
    }


@app.put("/api/novels/{novel_name}/chapter-plan/chat")
@_guard_novel_mutation("保存剧情规划对话")
def save_chapter_plan_chat_api(
    novel_name: str,
    vol_key: str,
    block_index: int = 0,
    body: ChapterPlanChatSaveRequest = None,
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    messages = nm.save_chapter_plan_chat(
        novel_name, vol_key, block_index, (body.messages if body else []) or [],
    )
    return {"messages": messages}


@app.delete("/api/novels/{novel_name}/chapter-plan/chat")
@_guard_novel_mutation("清空剧情规划对话")
def clear_chapter_plan_chat_api(
    novel_name: str,
    vol_key: str,
    block_index: int = 0,
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    messages = nm.save_chapter_plan_chat(novel_name, vol_key, block_index, [])
    return {"messages": messages, "success": True}


def _persist_chapter_block_plan(
    novel_name: str,
    *,
    vol_key: str,
    block: Dict[str, Any],
    block_outlines: Dict[str, Any],
    range_label: str,
    raw_bo: Dict[str, Any],
    win_start: int,
) -> Tuple[Dict[str, Any], str]:
    from utils.chapter_plan_helpers import (
        block_storage_hint,
        filter_block_outline_to_range,
        find_block_outline_entry,
        merge_block_outline_work,
    )

    storage_hint = block_storage_hint(block, None, range_label)
    existing_key, existing = find_block_outline_entry(
        block_outlines, vol_key, storage_hint, prefer_widest=True,
    )
    if not existing:
        existing_key, existing = find_block_outline_entry(
            block_outlines, vol_key, range_label, prefer_widest=True,
        )
    storage_hint = block_storage_hint(block, existing, range_label)
    merged = merge_block_outline_work(
        existing,
        raw_bo,
        range_label=range_label,
        storage_range_label=storage_hint,
    )
    storage_key = nm.save_block_outline_entry(
        novel_name,
        merged,
        vol_key=vol_key,
        legacy_hint_key=storage_hint,
        anchor_chapter=win_start,
        storage_key_override=existing_key or "",
    )
    return merged, storage_key


@app.post("/api/novels/{novel_name}/chapter-plan/clear")
@_guard_novel_mutation("清空章节剧情规划")
def clear_chapter_plan(novel_name: str, body: ChapterPlanClearRequest):
    from utils.chapter_plan_helpers import (
        block_storage_hint,
        clear_chapters_in_block_outline,
        find_block_outline_entry,
        parse_chapter_range,
    )
    from utils.state_manager import StateManager

    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    state_dir = nm.get_state_path(novel_name)
    sm = StateManager(state_dir)
    ctx = _chapter_plan_context(
        novel_name, body.vol_key, body.block_index, body.window_label or "",
    )
    block = ctx["block"]
    storage_hint = block_storage_hint(block, None, ctx["range_label"])
    existing_key, existing = find_block_outline_entry(
        ctx["block_outlines"], body.vol_key, storage_hint, prefer_widest=True,
    )
    if not isinstance(existing, dict) or not existing_key:
        clear_range = (
            parse_chapter_range(storage_hint)
            or parse_chapter_range(str(block.get("对应章节") or ""))
            if body.clear_all_in_block
            else (ctx["win_start"], ctx["win_end"])
        )
        if clear_range:
            written_set = {int(number) for number in (ctx["written"] or [])}
            original_titles = nm.load_chapter_titles(novel_name)
            next_titles = dict(original_titles)
            original_chapter_outlines = sm._load_json(sm.chapter_outlines_file, [])
            next_chapter_outlines = [
                item
                for item in original_chapter_outlines
                if not (
                    isinstance(item, dict)
                    and any(
                        chapter_number not in written_set
                        and f"第{chapter_number}章" in item
                        for chapter_number in range(clear_range[0], clear_range[1] + 1)
                    )
                )
            ]
            for chapter_number in range(clear_range[0], clear_range[1] + 1):
                if chapter_number not in written_set:
                    next_titles.pop(str(chapter_number), None)
            try:
                if next_chapter_outlines != original_chapter_outlines:
                    sm._save_json(sm.chapter_outlines_file, next_chapter_outlines)
                if next_titles != original_titles:
                    nm.save_chapter_titles(novel_name, next_titles)
            except Exception:
                try:
                    sm._save_json(sm.chapter_outlines_file, original_chapter_outlines)
                    nm.save_chapter_titles(novel_name, original_titles)
                except Exception:
                    pass
                raise
        return {"success": True, "block_outline": None, "storage_key": ""}

    if body.clear_all_in_block:
        br = parse_chapter_range(storage_hint) or parse_chapter_range(
            str(block.get("对应章节") or ""),
        )
        if not br:
            raise HTTPException(status_code=400, detail="无法解析块章节范围")
        merged, skipped_written = clear_chapters_in_block_outline(
            existing, br[0], br[1], written_chapters=ctx["written"],
        )
    else:
        merged, skipped_written = clear_chapters_in_block_outline(
            existing, ctx["win_start"], ctx["win_end"], written_chapters=ctx["written"],
        )
    cleared_start, cleared_end = (
        br if body.clear_all_in_block else (ctx["win_start"], ctx["win_end"])
    )
    written_set = {int(number) for number in (ctx["written"] or [])}
    original_plans = nm.get_block_outlines(novel_name)
    original_chapter_outlines = sm._load_json(sm.chapter_outlines_file, [])
    original_titles = nm.load_chapter_titles(novel_name)
    next_titles = dict(original_titles)
    for chapter_number in range(cleared_start, cleared_end + 1):
        if chapter_number not in written_set:
            next_titles.pop(str(chapter_number), None)
    try:
        storage_key = nm.save_block_outline_entry(
            novel_name,
            merged,
            vol_key=body.vol_key,
            legacy_hint_key=storage_hint,
            anchor_chapter=ctx["win_start"],
            storage_key_override=existing_key,
        )
        if next_titles != original_titles:
            nm.save_chapter_titles(novel_name, next_titles)
    except Exception:
        try:
            sm._save_json(
                os.path.join(state_dir, "block_outlines.json"),
                original_plans,
            )
            sm._save_json(sm.chapter_outlines_file, original_chapter_outlines)
            nm.save_chapter_titles(novel_name, original_titles)
        except Exception:
            pass
        raise
    return {
        "success": True,
        "storage_key": storage_key,
        "block_outline": merged,
        "window_label": ctx["range_label"],
        "skipped_written": skipped_written,
    }


@app.post("/api/novels/{novel_name}/chapter-plan/delete")
@_guard_novel_mutation("删除剧情规划结构")
def delete_chapter_plan_structure(novel_name: str, body: ChapterPlanDeleteRequest):
    """手动删除卷 / 块 / 单章规划（剧情规划工作台）。"""
    from utils.chapter_plan_helpers import (
        _sanitize_vol_key,
        _storage_key_matches_volume,
        apply_outline_volume_removals,
        block_storage_hint,
        chapter_card_has_plan_content,
        chapter_num_from_card,
        clear_chapters_in_block_outline,
        count_written_chapters_in_range,
        find_block_outline_entry,
        parse_chapter_range,
        remove_block_from_volume_outline,
        sync_volume_outline_from_outline_entry,
        validate_chapter_count_and_ranges,
    )
    from utils.state_manager import StateManager

    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")

    scope = str(body.scope or "").strip().lower()
    vol_key = str(body.vol_key or "").strip()
    if scope not in ("volume", "block", "chapter"):
        raise HTTPException(status_code=400, detail="scope 须为 volume | block | chapter")
    if not vol_key:
        raise HTTPException(status_code=400, detail="vol_key 不能为空")

    state_dir = nm.get_state_path(novel_name)
    sm = StateManager(state_dir)
    state = sm.load_world_state()
    outline = state.get("大纲") or {}
    vol_structure = outline.get("卷结构") if isinstance(outline.get("卷结构"), dict) else {}

    def _plan_storage_after_structure_delete(
        range_start: int,
        range_end: int,
        written_chapters: List[int],
    ) -> Tuple[Dict[str, Any], List[Any], Dict[str, str], int]:
        """清理结构范围内的未写规划，并保留已有正文所依赖的规划。"""
        original_plans = nm.get_block_outlines(novel_name)
        next_plans = dict(original_plans)
        safe_vol = _sanitize_vol_key(vol_key)
        written_set = {
            int(number)
            for number in (written_chapters or [])
            if range_start <= int(number) <= range_end
        }
        preserved_written = 0
        for key, plan in original_plans.items():
            if (
                not isinstance(plan, dict)
                or not _storage_key_matches_volume(key, safe_vol)
            ):
                continue
            plan_range = parse_chapter_range(str(plan.get("段落") or key))
            if not plan_range:
                continue
            overlap_start = max(range_start, plan_range[0])
            overlap_end = min(range_end, plan_range[1])
            if overlap_start > overlap_end:
                continue
            cleaned, skipped = clear_chapters_in_block_outline(
                plan,
                overlap_start,
                overlap_end,
                written_chapters=list(written_set),
            )
            preserved_written += skipped
            remaining_content = any(
                isinstance(card, dict) and chapter_card_has_plan_content(card)
                for card in cleaned.get("章节列表") or []
            )
            if (
                plan_range[0] >= range_start
                and plan_range[1] <= range_end
                and not remaining_content
            ):
                next_plans.pop(key, None)
            else:
                next_plans[key] = cleaned

        original_chapter_outlines = sm._load_json(sm.chapter_outlines_file, [])
        next_chapter_outlines: List[Any] = []
        for item in original_chapter_outlines:
            if not isinstance(item, dict):
                next_chapter_outlines.append(item)
                continue
            drop = any(
                number not in written_set and f"第{number}章" in item
                for number in range(range_start, range_end + 1)
            )
            if not drop:
                next_chapter_outlines.append(item)

        next_titles = nm.load_chapter_titles(novel_name)
        for number in range(range_start, range_end + 1):
            if number not in written_set:
                next_titles.pop(str(number), None)
        return next_plans, next_chapter_outlines, next_titles, preserved_written

    if scope == "volume":
        if vol_key not in vol_structure:
            raise HTTPException(status_code=404, detail="卷不存在")
        if len(vol_structure) <= 1:
            raise HTTPException(status_code=400, detail="至少保留一卷，无法删除")
        vol_entry = vol_structure.get(vol_key) or {}
        br = parse_chapter_range(str(vol_entry.get("对应章节") or ""))
        written = nm.list_written_chapter_numbers(novel_name)
        written_in_vol = count_written_chapters_in_range(br[0], br[1], written) if br else 0
        if written_in_vol > 0:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"该卷范围内已有 {written_in_vol} 章正文，不能直接删除卷。"
                    "请先调整卷/块范围保留这些章节，避免正文与规划失去归属。"
                ),
            )
        resolved_volume_outlines = nm.get_volume_outlines_resolved(novel_name) or {}
        outline_for_removal = dict(outline)
        enriched_structure = dict(vol_structure)
        for key, entry in vol_structure.items():
            if not isinstance(entry, dict):
                continue
            enriched_entry = dict(entry)
            resolved_entry = resolved_volume_outlines.get(key)
            if (
                not enriched_entry.get("卷剧情块")
                and isinstance(resolved_entry, dict)
                and resolved_entry.get("卷剧情块")
            ):
                enriched_entry["卷剧情块"] = [
                    dict(block)
                    for block in resolved_entry.get("卷剧情块") or []
                    if isinstance(block, dict)
                ]
            enriched_structure[key] = enriched_entry
        outline_for_removal["卷结构"] = enriched_structure
        try:
            merged_outline, removed = apply_outline_volume_removals(
                outline_for_removal,
                [vol_key],
            )
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        if not removed:
            raise HTTPException(status_code=404, detail="卷不存在")
        original_state = dict(state)
        original_volume_outlines = nm.get_volume_outlines(novel_name)
        next_volume_outlines = dict(resolved_volume_outlines)
        changed_volume_outlines: Dict[str, Dict[str, Any]] = {}
        for key, entry in (merged_outline.get("卷结构") or {}).items():
            if not isinstance(entry, dict):
                continue
            synced, changed = sync_volume_outline_from_outline_entry(
                next_volume_outlines.get(key) or {},
                key,
                entry,
            )
            if changed:
                next_volume_outlines[key] = synced
                changed_volume_outlines[key] = synced
        next_volume_outlines.pop(vol_key, None)
        try:
            validate_chapter_count_and_ranges(
                merged_outline,
                next_volume_outlines,
                written,
            )
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        original_plans = nm.get_block_outlines(novel_name)
        original_chapter_outlines = sm._load_json(sm.chapter_outlines_file, [])
        original_titles = nm.load_chapter_titles(novel_name)
        cleanup = (
            _plan_storage_after_structure_delete(br[0], br[1], written)
            if br
            else None
        )
        state["大纲"] = merged_outline
        try:
            sm.save_world_state(state)
            nm.remove_volume_outlines(novel_name, removed)
            for key, volume_outline in changed_volume_outlines.items():
                nm.save_volume_outline(novel_name, key, volume_outline)
            if cleanup is not None:
                next_plans, next_chapter_outlines, next_titles, _ = cleanup
                sm._save_json(
                    os.path.join(state_dir, "block_outlines.json"),
                    next_plans,
                )
                sm._save_json(sm.chapter_outlines_file, next_chapter_outlines)
                if next_titles != original_titles:
                    nm.save_chapter_titles(novel_name, next_titles)
        except Exception:
            try:
                sm.save_world_state(original_state)
                sm._save_json(
                    os.path.join(state_dir, "volume_outlines.json"),
                    original_volume_outlines,
                )
                sm._save_json(
                    os.path.join(state_dir, "block_outlines.json"),
                    original_plans,
                )
                sm._save_json(sm.chapter_outlines_file, original_chapter_outlines)
                if nm.load_chapter_titles(novel_name) != original_titles:
                    nm.save_chapter_titles(novel_name, original_titles)
            except Exception:
                pass
            raise
        payload: Dict[str, Any] = {
            "success": True,
            "scope": "volume",
            "outline": merged_outline,
            "removed_volumes": removed,
        }
        payload["range_absorbed_by"] = next(iter(changed_volume_outlines), "")
        return payload

    try:
        ctx = _chapter_plan_context(novel_name, vol_key, body.block_index)
    except HTTPException:
        raise

    if scope == "block":
        vo = dict(ctx["volume_outline"] or {})
        original_vo = dict(vo)
        original_state = sm.load_world_state()
        block = ctx["block"]
        br = parse_chapter_range(str(block.get("对应章节") or ""))
        written_in_block = count_written_chapters_in_range(br[0], br[1], ctx["written"]) if br else 0
        try:
            merged_vo = remove_block_from_volume_outline(vo, body.block_index)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        merged_outline = dict(outline)
        vol_structure_out = dict(merged_outline.get("卷结构") or {})
        vol_basic = dict(vol_structure_out.get(vol_key) or {})
        vol_basic["卷剧情块"] = list(merged_vo.get("卷剧情块") or [])
        vol_structure_out[vol_key] = vol_basic
        merged_outline["卷结构"] = vol_structure_out
        validation_volume_outlines = nm.get_volume_outlines_resolved(novel_name) or {}
        validation_volume_outlines = dict(validation_volume_outlines)
        validation_volume_outlines[vol_key] = merged_vo
        try:
            validate_chapter_count_and_ranges(
                merged_outline,
                validation_volume_outlines,
                ctx["written"],
            )
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        next_state = dict(original_state)
        next_state["大纲"] = merged_outline

        original_plans = nm.get_block_outlines(novel_name)
        original_chapter_outlines = sm._load_json(sm.chapter_outlines_file, [])
        original_titles = nm.load_chapter_titles(novel_name)
        original_block_count = len(vo.get("卷剧情块") or [])
        original_chapter_plan_chats = [
            nm.get_chapter_plan_chat(novel_name, vol_key, index)
            for index in range(original_block_count)
        ]
        original_workbench_plan_chats = [
            nm.get_workbench_plan_chat(
                novel_name,
                "chapters",
                vol_key,
                index,
            )
            for index in range(original_block_count)
        ]
        cleanup = (
            _plan_storage_after_structure_delete(br[0], br[1], ctx["written"])
            if br
            else None
        )
        skipped_written = cleanup[3] if cleanup is not None else 0

        try:
            nm.save_volume_outline(novel_name, vol_key, merged_vo)
            sm.save_world_state(next_state)
            nm.shift_block_plan_chats_after_delete(
                novel_name,
                vol_key,
                body.block_index,
                original_block_count,
            )
            if cleanup is not None:
                next_plans, next_chapter_outlines, next_titles, _ = cleanup
                sm._save_json(
                    os.path.join(state_dir, "block_outlines.json"),
                    next_plans,
                )
                sm._save_json(sm.chapter_outlines_file, next_chapter_outlines)
                if next_titles != original_titles:
                    nm.save_chapter_titles(novel_name, next_titles)
        except Exception:
            try:
                nm.save_volume_outline(novel_name, vol_key, original_vo)
                sm.save_world_state(original_state)
                sm._save_json(
                    os.path.join(state_dir, "block_outlines.json"),
                    original_plans,
                )
                sm._save_json(sm.chapter_outlines_file, original_chapter_outlines)
                if nm.load_chapter_titles(novel_name) != original_titles:
                    nm.save_chapter_titles(novel_name, original_titles)
                for index, chat in enumerate(original_chapter_plan_chats):
                    nm.save_chapter_plan_chat(
                        novel_name,
                        vol_key,
                        index,
                        chat,
                    )
                for index, chat in enumerate(original_workbench_plan_chats):
                    nm.save_workbench_plan_chat(
                        novel_name,
                        "chapters",
                        vol_key,
                        block_index=index,
                        messages=chat.get("messages") or [],
                        session=chat.get("session") or {},
                    )
            except Exception:
                pass
            raise
        payload = {
            "success": True,
            "scope": "block",
            "volume_outline": merged_vo,
            "outline": merged_outline,
            "removed_block_index": body.block_index,
        }
        if written_in_block > 0:
            payload["warning"] = (
                f"该块章段内仍有 {written_in_block} 章已写正文；正文及其规划已保留，未写章节规划已清理。"
            )
        elif cleanup is not None:
            payload["cleaned_chapter_plans"] = True
        if skipped_written:
            payload["preserved_written_plans"] = skipped_written
        return payload

    chapter_num = body.chapter_num
    if chapter_num is None or int(chapter_num) < 1:
        raise HTTPException(status_code=400, detail="chapter_num 无效")
    chapter_num = int(chapter_num)
    if chapter_num in set(ctx["written"] or []):
        raise HTTPException(status_code=400, detail="已写正文的章节不能删除规划")

    block = ctx["block"]
    block_range = parse_chapter_range(str(block.get("对应章节") or ""))
    if block_range and not (block_range[0] <= chapter_num <= block_range[1]):
        raise HTTPException(
            status_code=400,
            detail=f"第{chapter_num}章不属于当前剧情块（{block.get('对应章节')}）",
        )
    storage_hint = block_storage_hint(block, None, ctx["range_label"])
    existing_key, existing = find_block_outline_entry(
        ctx["block_outlines"], vol_key, storage_hint, prefer_widest=True,
    )
    original_plans = nm.get_block_outlines(novel_name)
    original_chapter_outlines = sm._load_json(sm.chapter_outlines_file, [])
    next_chapter_outlines = [
        item
        for item in original_chapter_outlines
        if not (isinstance(item, dict) and f"第{chapter_num}章" in item)
    ]
    original_titles = nm.load_chapter_titles(novel_name)
    next_titles = dict(original_titles)
    next_titles.pop(str(chapter_num), None)
    if not isinstance(existing, dict) or not existing_key:
        try:
            if next_chapter_outlines != original_chapter_outlines:
                sm._save_json(sm.chapter_outlines_file, next_chapter_outlines)
            if next_titles != original_titles:
                nm.save_chapter_titles(novel_name, next_titles)
        except Exception:
            try:
                sm._save_json(sm.chapter_outlines_file, original_chapter_outlines)
                nm.save_chapter_titles(novel_name, original_titles)
            except Exception:
                pass
            raise
        return {
            "success": True,
            "scope": "chapter",
            "block_outline": None,
            "storage_key": "",
            "chapter_num": chapter_num,
        }

    merged = dict(existing)
    merged["章节列表"] = [
        dict(card)
        for card in existing.get("章节列表") or []
        if isinstance(card, dict) and chapter_num_from_card(card) != chapter_num
    ]
    try:
        storage_key = nm.save_block_outline_entry(
            novel_name,
            merged,
            vol_key=vol_key,
            legacy_hint_key=storage_hint,
            anchor_chapter=chapter_num,
            storage_key_override=existing_key,
        )
        if next_chapter_outlines != original_chapter_outlines:
            sm._save_json(sm.chapter_outlines_file, next_chapter_outlines)
        if next_titles != original_titles:
            nm.save_chapter_titles(novel_name, next_titles)
    except Exception:
        try:
            sm._save_json(
                os.path.join(state_dir, "block_outlines.json"),
                original_plans,
            )
            sm._save_json(sm.chapter_outlines_file, original_chapter_outlines)
            nm.save_chapter_titles(novel_name, original_titles)
        except Exception:
            pass
        raise
    return {
        "success": True,
        "scope": "chapter",
        "block_outline": merged,
        "storage_key": storage_key,
        "chapter_num": chapter_num,
        "skipped_written": 0,
    }


@app.post("/api/novels/{novel_name}/chapter-plan/patch")
@_guard_novel_mutation("保存剧情规划")
def patch_chapter_plan_field(novel_name: str, body: ChapterPlanManualPatchRequest):
    """手动编辑本卷故事 / 块故事 / 单章本章剧情（前端点击修改）。"""
    from utils.chapter_plan_helpers import (
        block_storage_hint,
        find_block_outline_entry,
        merge_outline_volume_patch,
        normalize_volume_outline_entry,
        parse_chapter_range,
        patch_chapter_field_in_block_outline,
        CHAPTER_PLAN_UI_FIELDS,
    )
    from utils.state_manager import StateManager

    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    scope = str(body.scope or "").strip().lower()
    if scope not in ("volume", "block", "chapter"):
        raise HTTPException(status_code=400, detail="scope 须为 volume | block | chapter")

    chapter_num = body.chapter_num
    ctx = None
    if scope == "chapter":
        if chapter_num is None or int(chapter_num) < 1:
            raise HTTPException(status_code=400, detail="chapter_num 无效")
        try:
            ctx = _chapter_plan_context(
                novel_name,
                body.vol_key,
                body.block_index,
                window_label=f"第{int(chapter_num)}章",
            )
        except HTTPException:
            raise
    elif scope == "block":
        try:
            ctx = _chapter_plan_context(novel_name, body.vol_key, body.block_index)
        except HTTPException:
            raise

    if scope == "volume":
        state_dir = nm.get_state_path(novel_name)
        sm = StateManager(state_dir)
        original_state = sm.load_world_state()
        state = dict(original_state)
        outline = (
            dict(original_state.get("大纲") or {})
            if isinstance(original_state.get("大纲"), dict)
            else {}
        )
        volume_structure = (
            dict(outline.get("卷结构") or {})
            if isinstance(outline.get("卷结构"), dict)
            else {}
        )
        if body.vol_key not in volume_structure:
            raise HTTPException(status_code=404, detail="卷不存在")
        allowed_vol = frozenset({
            "本卷故事", "主角等级变化", "主角处境变化", "卷末期待位", "主欲望层",
            "情绪锚点",
        })
        if isinstance(body.fields, dict):
            raw_patch_fields = {
                str(key or "").strip(): value
                for key, value in body.fields.items()
            }
            if not raw_patch_fields:
                raise HTTPException(status_code=400, detail="fields 不能为空")
        else:
            field = str(body.field or "").strip() or "本卷故事"
            raw_patch_fields = {field: body.value}
        invalid_fields = [field for field in raw_patch_fields if field not in allowed_vol]
        if invalid_fields:
            raise HTTPException(
                status_code=400,
                detail=f"不支持的卷字段: {'、'.join(invalid_fields)}",
            )
        patch_fields: Dict[str, Any] = {}
        for field, value in raw_patch_fields.items():
            if field != "情绪锚点":
                if isinstance(value, (dict, list)):
                    raise HTTPException(
                        status_code=400,
                        detail=f"{field} 必须是文本",
                    )
                patch_fields[field] = str(value or "").strip()
                continue
            if isinstance(value, list):
                patch_fields[field] = value
                continue
            text = str(value or "").strip()
            if not text:
                patch_fields[field] = []
                continue
            try:
                emotion_anchors = json.loads(text)
            except (TypeError, ValueError, json.JSONDecodeError) as error:
                raise HTTPException(
                    status_code=400,
                    detail="情绪锚点必须是 JSON 数组",
                ) from error
            if not isinstance(emotion_anchors, list):
                raise HTTPException(
                    status_code=400,
                    detail="情绪锚点必须是 JSON 数组",
                )
            patch_fields[field] = emotion_anchors
        patch = {"卷结构": {body.vol_key: patch_fields}}
        merged_outline = merge_outline_volume_patch(outline, body.vol_key, patch)
        volume_outline = (
            dict(body.volume_outline)
            if isinstance(body.volume_outline, dict)
            else None
        )
        if volume_outline is not None:
            volume_outline, _ = normalize_volume_outline_entry(
                volume_outline,
                body.vol_key,
            )
            # 卷纲与世界状态中的卷结构是同一份规划的两个读取入口，必须同步，
            # 否则正文生成可能继续读取旧的剧情块。
            merged_structure = dict(merged_outline.get("卷结构") or {})
            merged_entry = dict(merged_structure.get(body.vol_key) or {})
            if isinstance(volume_outline.get("卷剧情块"), list):
                merged_entry["卷剧情块"] = [
                    dict(block)
                    for block in volume_outline.get("卷剧情块") or []
                    if isinstance(block, dict)
                ]
            if str(volume_outline.get("对应章节") or "").strip():
                merged_entry["对应章节"] = str(
                    volume_outline.get("对应章节") or "",
                ).strip()
            merged_structure[body.vol_key] = merged_entry
            merged_outline["卷结构"] = merged_structure
        state["大纲"] = merged_outline
        original_volume_outlines = nm.get_volume_outlines(novel_name)
        original_volume_entry = original_volume_outlines.get(body.vol_key)
        original_volume_exists = body.vol_key in original_volume_outlines
        try:
            if volume_outline is not None:
                nm.save_volume_outline(novel_name, body.vol_key, volume_outline)
            sm.save_world_state(state)
        except Exception:
            try:
                if volume_outline is not None:
                    if original_volume_exists:
                        nm.save_volume_outline(
                            novel_name,
                            body.vol_key,
                            original_volume_entry or {},
                        )
                    else:
                        nm.remove_volume_outlines(novel_name, [body.vol_key])
                sm.save_world_state(original_state)
            except Exception:
                pass
            raise
        vol_entry = (merged_outline.get("卷结构") or {}).get(body.vol_key) or {}
        return {
            "success": True,
            "scope": "volume",
            "outline": merged_outline,
            "vol_entry": vol_entry,
            "fields": list(patch_fields),
            "volume_outline": volume_outline,
        }

    if scope == "block":
        assert ctx is not None
        if body.fields is not None:
            raise HTTPException(status_code=400, detail="块级编辑暂不支持 fields")
        vo = dict(ctx["volume_outline"] or {})
        blocks = list(vo.get("卷剧情块") or [])
        if body.block_index < 0 or body.block_index >= len(blocks):
            raise HTTPException(status_code=400, detail="卷剧情块不存在")
        field = str(body.field or "").strip() or "块故事"
        allowed_block = frozenset({
            "块故事", "块标题", "块目标", "块冲突", "关键事件",
            "主角修为锚点", "转线类型", "情绪锚点",
        })
        if field not in allowed_block:
            raise HTTPException(status_code=400, detail=f"不支持的块字段: {field}")
        blk = dict(blocks[body.block_index] or {})
        blk[field] = str(body.value or "").strip()
        blocks[body.block_index] = blk
        vo["卷剧情块"] = blocks
        state_dir = nm.get_state_path(novel_name)
        sm = StateManager(state_dir)
        original_state = sm.load_world_state()
        original_vo = dict(ctx["volume_outline"] or {})
        next_state = dict(original_state)
        outline = (
            dict(original_state.get("大纲") or {})
            if isinstance(original_state.get("大纲"), dict)
            else {}
        )
        volume_structure = dict(outline.get("卷结构") or {})
        volume_entry = dict(volume_structure.get(body.vol_key) or {})
        volume_entry["卷剧情块"] = blocks
        volume_structure[body.vol_key] = volume_entry
        outline["卷结构"] = volume_structure
        next_state["大纲"] = outline
        try:
            nm.save_volume_outline(novel_name, body.vol_key, vo)
            sm.save_world_state(next_state)
        except Exception:
            try:
                nm.save_volume_outline(novel_name, body.vol_key, original_vo)
                sm.save_world_state(original_state)
            except Exception:
                pass
            raise
        return {
            "success": True,
            "scope": "block",
            "volume_outline": vo,
            "outline": outline,
            "field": field,
        }

    chapter_num = body.chapter_num
    if chapter_num is None or int(chapter_num) < 1:
        raise HTTPException(status_code=400, detail="chapter_num 无效")
    chapter_num = int(chapter_num)
    assert ctx is not None
    block = ctx["block"]
    block_range = parse_chapter_range(str(block.get("对应章节") or ""))
    if block_range and not (block_range[0] <= chapter_num <= block_range[1]):
        raise HTTPException(
            status_code=400,
            detail=f"第{chapter_num}章不属于当前剧情块（{block.get('对应章节')}）",
        )
    storage_hint = block_storage_hint(block, None, ctx["range_label"])
    existing_key, existing = find_block_outline_entry(
        ctx["block_outlines"], body.vol_key, storage_hint, prefer_widest=True,
    )
    if not isinstance(existing, dict) or not existing_key:
        br = parse_chapter_range(storage_hint) or parse_chapter_range(
            str(block.get("对应章节") or ""),
        )
        if not br:
            raise HTTPException(status_code=400, detail="无法解析块章节范围")
        existing = {"段落": storage_hint or f"第{br[0]}-{br[1]}章", "章节列表": []}
        existing_key = ""
    if isinstance(body.fields, dict):
        patch_fields = {
            str(key or "").strip(): value
            for key, value in body.fields.items()
        }
        if not patch_fields:
            raise HTTPException(status_code=400, detail="fields 不能为空")
    else:
        field = str(body.field or "").strip() or "本章剧情"
        patch_fields = {field: body.value}
    invalid_fields = [
        field for field in patch_fields
        if field not in CHAPTER_PLAN_UI_FIELDS
    ]
    if invalid_fields:
        raise HTTPException(
            status_code=400,
            detail=f"不支持的章字段: {'、'.join(invalid_fields)}",
        )
    merged = existing
    try:
        for field, value in patch_fields.items():
            merged = patch_chapter_field_in_block_outline(
                merged,
                chapter_num,
                field,
                value,
            )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    state_dir = nm.get_state_path(novel_name)
    sm = StateManager(state_dir)
    original_plans = nm.get_block_outlines(novel_name)
    original_chapter_outlines = sm._load_json(sm.chapter_outlines_file, [])
    original_titles = nm.load_chapter_titles(novel_name)
    try:
        storage_key = nm.save_block_outline_entry(
            novel_name,
            merged,
            vol_key=body.vol_key,
            legacy_hint_key=storage_hint,
            anchor_chapter=chapter_num,
            storage_key_override=existing_key,
        )
        if "章节名称" in patch_fields:
            nm.upsert_chapter_display_title(
                novel_name,
                chapter_num,
                str(patch_fields.get("章节名称") or "").strip(),
            )
    except Exception:
        try:
            sm._save_json(
                os.path.join(state_dir, "block_outlines.json"),
                original_plans,
            )
            sm._save_json(sm.chapter_outlines_file, original_chapter_outlines)
            nm.save_chapter_titles(novel_name, original_titles)
        except Exception:
            pass
        raise
    return {
        "success": True,
        "scope": "chapter",
        "block_outline": merged,
        "storage_key": storage_key,
        "field": next(iter(patch_fields)) if len(patch_fields) == 1 else "",
        "fields": list(patch_fields),
    }


@app.post("/api/novels/{novel_name}/chapter-plan/approve")
@_guard_novel_mutation("确认章节剧情规划")
def approve_chapter_plan(novel_name: str, body: ChapterPlanApproveRequest):
    from utils.chapter_plan_helpers import (
        approve_chapters_in_range,
        block_storage_hint,
        find_block_outline_entry,
    )

    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    ctx = _chapter_plan_context(
        novel_name, body.vol_key, body.block_index, body.window_label or "",
    )
    block = ctx["block"]
    range_label = ctx["range_label"]
    storage_hint = block_storage_hint(block, None, range_label)
    existing_key, existing = find_block_outline_entry(
        ctx["block_outlines"], body.vol_key, storage_hint, prefer_widest=True,
    )
    if not existing:
        existing_key, existing = find_block_outline_entry(
            ctx["block_outlines"], body.vol_key, range_label, prefer_widest=True,
        )
    existing = existing or {}
    merged = approve_chapters_in_range(existing, ctx["win_start"], ctx["win_end"])
    storage_key = nm.save_block_outline_entry(
        novel_name, merged, vol_key=body.vol_key, legacy_hint_key=storage_hint,
        anchor_chapter=ctx["win_start"], storage_key_override=existing_key or "",
    )
    return {
        "success": True,
        "storage_key": storage_key,
        "block_outline": merged,
        "window_label": range_label,
    }


def _load_chapter_plan_extras(novel_name: str) -> Dict[str, Any]:
    """加载单章规划/抽卡所需的上下文预览与状态追踪。"""
    extras: Dict[str, Any] = {"context_preview": None, "state_traces": []}
    try:
        from utils.state_manager import StateManager
        state_dir = nm.get_state_path(novel_name)
        sm = StateManager(state_dir)
        world = sm.load_world_state()
        extras["context_preview"] = {
            "当前剧情": world.get("当前剧情") or {},
            "大纲摘要": (world.get("大纲") or {}).get("世界背景", ""),
        }
        trace_file = os.path.join(state_dir, "state_traces.json")
        if os.path.isfile(trace_file):
            with open(trace_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, list):
                extras["state_traces"] = data
    except Exception:
        pass
    return extras


def _build_single_chapter_plan_inputs(
    novel_name: str,
    body: "ChapterPlanGenerateSingleRequest",
) -> Tuple[int, Dict[str, Any], Dict[str, Any]]:
    from utils.chapter_plan_helpers import build_single_chapter_plan_payload

    chapter_num = int(body.chapter_num)
    if chapter_num < 1:
        raise HTTPException(status_code=400, detail="chapter_num 无效")
    ctx = _chapter_plan_context(
        novel_name,
        body.vol_key,
        body.block_index,
        window_label=f"第{chapter_num}章",
    )
    extras = _load_chapter_plan_extras(novel_name)
    user_hint_full = body.user_hint or ""
    if isinstance(body.base_plan, dict) and any(str(v or "").strip() for v in body.base_plan.values()):
        try:
            base_text = json.dumps(body.base_plan, ensure_ascii=False, indent=2)
            user_hint_full = (
                "现有规划草稿（请在此基础上完善，保留合理之处）：\n"
                f"{base_text}\n\n"
                f"用户补充：{user_hint_full or '（无）'}"
            ).strip()
        except Exception:
            pass
    neighbor_ctx = None
    if body.neighbor_context_config:
        neighbor_ctx = _build_neighbor_context_from_config(
            novel_name, chapter_num, body.vol_key, body.neighbor_context_config,
        )
    loaded_neighbor = neighbor_ctx or body.loaded_plan_context
    payload = build_single_chapter_plan_payload(
        block=ctx["block"],
        vol_key=body.vol_key,
        block_index=body.block_index,
        block_outlines=ctx["block_outlines"],
        chapter_num=chapter_num,
        user_hint=user_hint_full,
        written_chapters=ctx["written"],
        vol_basic_info=ctx["vol_basic"],
        full_outline=ctx["full_outline"],
        volume_outline=ctx.get("volume_outline"),
        context_preview=extras.get("context_preview"),
        state_traces=extras.get("state_traces"),
        loaded_neighbor_context=loaded_neighbor,
    )
    return chapter_num, payload, ctx


def _parse_single_chapter_plan_output(
    full_text: str,
    chapter_num: int,
) -> Tuple[Dict[str, Any], Dict[str, Any], str]:
    if not str(full_text or "").strip():
        return {}, {}, "模型返回为空"
    parsed = _extract_best_json_object(
        full_text,
        prefer_keys=["type", "scope", "block_outline", "章节列表", "message"],
    )
    if not isinstance(parsed, dict):
        return {}, {}, "模型输出未包含可解析 JSON"
    chapter_card: Dict[str, Any] = {}
    raw_bo = parsed.get("block_outline") if isinstance(parsed.get("block_outline"), dict) else {}
    ch_list = raw_bo.get("章节列表") if isinstance(raw_bo.get("章节列表"), list) else []
    for ch in ch_list:
        if not isinstance(ch, dict):
            continue
        m = re.search(r"第\s*(\d+)\s*章", str(ch.get("章节号") or ""))
        if m and int(m.group(1)) == chapter_num:
            chapter_card = ch
            break
    if not chapter_card:
        plot = str(parsed.get("本章剧情") or "").strip()
        if plot:
            chapter_card = {"章节号": f"第{chapter_num}章", "本章剧情": plot, "规划状态": "approved"}
    if not str(chapter_card.get("本章剧情") or "").strip():
        return {}, parsed, "模型未返回有效本章剧情"
    return chapter_card, parsed, ""


def _call_chapter_plan_llm(novel_name: str, system_prompt: str, user_payload: Dict[str, Any]) -> str:
    router = _novel_router(novel_name)
    client = router._get_client_for_agent("BlockOutlineAgent")
    messages = build_continue_outline_messages(system_prompt, user_payload)
    kwargs: Dict[str, Any] = {
        "model": client.model,
        "messages": messages,
        "stream": False,
        "timeout": client.timeout,
    }
    kwargs.update(client._token_limit_kwargs())
    kwargs.update(client._thinking_request_kwargs())
    if client.temperature is not None and not client.thinking.get("enabled"):
        kwargs["temperature"] = client.temperature
    resp = client._client.chat.completions.create(**kwargs)
    try:
        return str(resp.choices[0].message.content or "").strip()
    except Exception:
        return ""


@app.post("/api/novels/{novel_name}/chapter-plan/generate-single")
def chapter_plan_generate_single(novel_name: str, body: ChapterPlanGenerateSingleRequest):
    from utils.chapter_plan_helpers import SINGLE_CHAPTER_PLAN_SYSTEM

    chapter_num, payload, _ctx = _build_single_chapter_plan_inputs(novel_name, body)
    chapter_card: Dict[str, Any] = {}
    parsed: Dict[str, Any] = {}
    last_parse_err = "模型输出未包含可解析 JSON"
    for attempt in range(2):
        full_text = _call_chapter_plan_llm(novel_name, SINGLE_CHAPTER_PLAN_SYSTEM, payload)
        chapter_card, parsed, err = _parse_single_chapter_plan_output(full_text, chapter_num)
        if chapter_card:
            break
        last_parse_err = err or last_parse_err
        chapter_card = {}
    if not chapter_card:
        raise HTTPException(status_code=502, detail=last_parse_err)

    return {
        "success": True,
        "chapter_num": chapter_num,
        "chapter_card": chapter_card,
        "message": (
            parsed.get("message", {}).get("message")
            if isinstance(parsed.get("message"), dict)
            else ""
        ),
        "preview_only": True,
    }


@app.post("/api/novels/{novel_name}/chapter-plan/generate-single/stream")
def chapter_plan_generate_single_stream(novel_name: str, body: ChapterPlanGenerateSingleRequest):
    from utils.chapter_plan_helpers import SINGLE_CHAPTER_PLAN_SYSTEM

    try:
        chapter_num, payload, _ctx = _build_single_chapter_plan_inputs(novel_name, body)
    except HTTPException as e:
        return _sse_stream(iter([_sse_payload({"type": "error", "message": e.detail})]))

    async def stream():
        yield _sse_payload({"type": "thinking", "message": "AI 正在生成本章剧情规划…"})
        full_parts: List[str] = []
        display_len = 0
        last_display_parse_at = 0.0
        try:
            router = _novel_router(novel_name)
            client = router._get_client_for_agent("BlockOutlineAgent")
            messages = build_continue_outline_messages(SINGLE_CHAPTER_PLAN_SYSTEM, payload)
            kwargs: Dict[str, Any] = {
                "model": client.model,
                "messages": messages,
                "stream": True,
                "timeout": client.timeout,
            }
            kwargs.update(client._token_limit_kwargs())
            kwargs.update(client._thinking_request_kwargs())
            if client.temperature is not None and not client.thinking.get("enabled"):
                kwargs["temperature"] = client.temperature
            async for chunk in _iterate_blocking_stream(
                lambda: client._client.chat.completions.create(**kwargs),
            ):
                try:
                    delta = chunk.choices[0].delta.content
                except Exception:
                    delta = ""
                if not delta:
                    continue
                full_parts.append(delta)
                display_delta = ""
                now = time.monotonic()
                if now - last_display_parse_at >= 0.05:
                    last_display_parse_at = now
                    full_so_far = "".join(full_parts)
                    display_delta, display_len = _extract_streaming_json_string_field(
                        full_so_far, "message", display_len,
                    )
                if display_delta:
                    yield _sse_payload({"type": "display_delta", "delta": display_delta})
                yield _sse_payload({"type": "delta", "delta": delta, "display": display_delta or ""})
        except Exception as e:
            detail = format_llm_exception_message(e, context="novel", agent_name="BlockOutlineAgent")
            yield _sse_payload({"type": "error", "message": detail})
            return

        full_text = "".join(full_parts).strip()
        chapter_card, parsed, err = _parse_single_chapter_plan_output(full_text, chapter_num)
        if not chapter_card:
            yield _sse_payload({"type": "error", "message": err or "模型输出未包含可解析 JSON"})
            return
        yield _sse_payload({
            "type": "done",
            "chapter_num": chapter_num,
            "chapter_card": chapter_card,
            "message": (
                parsed.get("message", {}).get("message")
                if isinstance(parsed.get("message"), dict)
                else ""
            ),
            "preview_only": True,
        })

    return _sse_stream(stream())


def _build_draw_cards_inputs(
    novel_name: str,
    body: "ChapterPlanDrawCardsRequest",
) -> Tuple[int, Dict[str, Any]]:
    from utils.chapter_plan_helpers import build_draw_cards_plan_payload

    chapter_num = int(body.chapter_num)
    if chapter_num < 1:
        raise HTTPException(status_code=400, detail="chapter_num 无效")
    ctx = _chapter_plan_context(novel_name, body.vol_key, body.block_index)
    extras = _load_chapter_plan_extras(novel_name)
    payload = build_draw_cards_plan_payload(
        block=ctx["block"],
        vol_key=body.vol_key,
        block_index=body.block_index,
        block_outlines=ctx["block_outlines"],
        chapter_num=chapter_num,
        written_chapters=ctx["written"],
        vol_basic_info=ctx["vol_basic"],
        full_outline=ctx["full_outline"],
        volume_outline=ctx.get("volume_outline"),
        context_preview=extras.get("context_preview"),
        state_traces=extras.get("state_traces"),
        loaded_neighbor_context=body.loaded_plan_context,
    )
    if body.user_hint or (isinstance(body.base_plan, dict) and any(str(v or "").strip() for v in body.base_plan.values())):
        try:
            extra_lines = []
            if body.user_hint:
                extra_lines.append(f"用户额外诉求：{body.user_hint}")
            if isinstance(body.base_plan, dict):
                base_text = json.dumps(body.base_plan, ensure_ascii=False, indent=2)
                extra_lines.append(f"已有规划草稿（可作为参考，但 3 个方案要相互不同）：\n{base_text}")
            payload["用户备注"] = "\n\n".join(extra_lines)
        except Exception:
            pass
    return chapter_num, payload


def _parse_draw_cards_output(full_text: str) -> Tuple[List[Dict[str, Any]], str]:
    from utils.chapter_plan_helpers import extract_chapter_plan_ui_fields

    if not str(full_text or "").strip():
        return [], "模型返回为空"
    parsed = _extract_best_json_object(full_text, prefer_keys=["options"])
    if not isinstance(parsed, dict):
        return [], "模型输出未包含可解析 JSON"
    options = parsed.get("options")
    if not isinstance(options, list) or len(options) < 1:
        return [], "模型未返回剧情方案"
    normalized: List[Dict[str, Any]] = []
    for i, opt in enumerate(options[:3]):
        if not isinstance(opt, dict):
            continue
        plot = str(opt.get("plot") or opt.get("本章剧情") or "").strip()
        raw_fields = opt.get("fields") if isinstance(opt.get("fields"), dict) else opt
        fields = extract_chapter_plan_ui_fields(raw_fields)
        if not plot and fields.get("本章剧情"):
            plot = fields["本章剧情"]
        if not plot:
            continue
        if not fields.get("本章剧情"):
            fields["本章剧情"] = plot
        normalized.append({
            "id": str(opt.get("id") or chr(ord("a") + i)),
            "title": str(opt.get("title") or f"方案{chr(65 + i)}").strip(),
            "summary": str(opt.get("summary") or plot[:120]).strip(),
            "plot": plot,
            "fields": fields,
        })
    if not normalized:
        return [], "模型返回的方案无效"
    return normalized, ""


@app.post("/api/novels/{novel_name}/chapter-plan/draw-cards")
def chapter_plan_draw_cards(novel_name: str, body: ChapterPlanDrawCardsRequest):
    from utils.chapter_plan_helpers import DRAW_CARDS_PLAN_SYSTEM

    chapter_num, payload = _build_draw_cards_inputs(novel_name, body)
    full_text = _call_chapter_plan_llm(novel_name, DRAW_CARDS_PLAN_SYSTEM, payload)
    normalized, err = _parse_draw_cards_output(full_text)
    if not normalized:
        raise HTTPException(status_code=502, detail=err or "模型返回的方案无效")
    return {"success": True, "chapter_num": chapter_num, "options": normalized}


@app.post("/api/novels/{novel_name}/chapter-plan/draw-cards/stream")
def chapter_plan_draw_cards_stream(novel_name: str, body: ChapterPlanDrawCardsRequest):
    from utils.chapter_plan_helpers import DRAW_CARDS_PLAN_SYSTEM

    try:
        chapter_num, payload = _build_draw_cards_inputs(novel_name, body)
    except HTTPException as e:
        return _sse_stream(iter([_sse_payload({"type": "error", "message": e.detail})]))

    async def stream():
        yield _sse_payload({"type": "thinking", "message": "AI 正在抽取 3 个剧情方向…"})
        full_parts: List[str] = []
        try:
            router = _novel_router(novel_name)
            client = router._get_client_for_agent("BlockOutlineAgent")
            messages = build_continue_outline_messages(DRAW_CARDS_PLAN_SYSTEM, payload)
            kwargs: Dict[str, Any] = {
                "model": client.model,
                "messages": messages,
                "stream": True,
                "timeout": client.timeout,
            }
            kwargs.update(client._token_limit_kwargs())
            kwargs.update(client._thinking_request_kwargs())
            if client.temperature is not None and not client.thinking.get("enabled"):
                kwargs["temperature"] = client.temperature
            async for chunk in _iterate_blocking_stream(
                lambda: client._client.chat.completions.create(**kwargs),
            ):
                try:
                    delta = chunk.choices[0].delta.content
                except Exception:
                    delta = ""
                if not delta:
                    continue
                full_parts.append(delta)
                yield _sse_payload({"type": "delta", "delta": delta})
        except Exception as e:
            detail = format_llm_exception_message(e, context="novel", agent_name="BlockOutlineAgent")
            yield _sse_payload({"type": "error", "message": detail})
            return

        full_text = "".join(full_parts).strip()
        normalized, err = _parse_draw_cards_output(full_text)
        if not normalized:
            yield _sse_payload({"type": "error", "message": err or "模型返回的方案无效"})
            return
        yield _sse_payload({
            "type": "done",
            "chapter_num": chapter_num,
            "options": normalized,
            "preview_only": True,
        })

    return _sse_stream(stream())


@app.post("/api/novels/{novel_name}/chapter-plan/chat/stream")
def chapter_plan_chat_stream(novel_name: str, body: ChapterPlanChatRequest):
    from utils.chapter_plan_helpers import (
        build_chapter_plan_user_payload,
        find_block_outline_for_window,
        merge_block_outline_work,
    )

    user_msg = str(body.message or "").strip()
    history: List[Dict[str, str]] = []
    for m in (body.history or [])[-max(4, min(int(body.max_history or 12), 200)):]:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "").strip()
        if role not in ("user", "assistant"):
            continue
        content = str(m.get("content") or "").strip()
        if content:
            history.append({"role": role, "content": content})

    job_id = _acquire_continue_prepare_task(novel_name, "AI 剧情规划")
    try:
        ctx = _chapter_plan_context(
            novel_name,
            body.vol_key,
            body.block_index,
            body.window_label or "",
            user_msg,
        )
        if user_msg:
            try:
                nm.append_chapter_plan_chat(
                    novel_name, body.vol_key, body.block_index,
                    [{"role": "user", "content": user_msg}],
                )
            except Exception:
                pass

        user_payload = build_chapter_plan_user_payload(
            block=ctx["block"],
            vol_key=body.vol_key,
            block_index=body.block_index,
            block_outlines=ctx["block_outlines"],
            window_label=ctx["range_label"],
            win_start=ctx["win_start"],
            win_end=ctx["win_end"],
            user_message=user_msg,
            history=history,
            written_chapters=ctx["written"],
            vol_basic_info=ctx["vol_basic"],
            full_outline=ctx["full_outline"],
            volume_outline=ctx.get("volume_outline"),
            all_volume_outlines=ctx.get("all_volume_outlines"),
        )
        system_prompt = _chapter_plan_skill_prompt()
    except BaseException:
        release_continue_prepare(novel_name, "AI 剧情规划", job_id)
        raise

    mutation_snapshot: Optional[Dict[str, Any]] = None
    mutation_committed = False

    def capture_mutation_snapshot() -> Dict[str, Any]:
        from utils.state_manager import StateManager

        state_dir = nm.get_state_path(novel_name)
        state_manager = StateManager(state_dir)
        data_dir = os.path.join(nm.get_novel_dir(novel_name), "data")
        plan_chat_files: Dict[str, Dict[str, str]] = {}
        for directory_name in ("chapter_plan_chats", "plan_workbench_chats"):
            directory = os.path.join(data_dir, directory_name)
            files: Dict[str, str] = {}
            if os.path.isdir(directory):
                for filename in os.listdir(directory):
                    path = os.path.join(directory, filename)
                    if not os.path.isfile(path):
                        continue
                    try:
                        with open(path, "r", encoding="utf-8") as chat_file:
                            files[filename] = chat_file.read()
                    except OSError:
                        continue
            plan_chat_files[directory_name] = files
        meta_path = os.path.join(nm.get_novel_dir(novel_name), "meta.json")
        try:
            with open(meta_path, "r", encoding="utf-8") as meta_file:
                novel_meta = json.load(meta_file)
        except Exception:
            novel_meta = None
        return {
            "state_dir": state_dir,
            "meta_path": meta_path,
            "novel_meta": novel_meta,
            "world_state": state_manager.load_world_state(),
            "volume_outlines": nm.get_volume_outlines(novel_name),
            "block_outlines": nm.get_block_outlines(novel_name),
            "chapter_outlines": state_manager._load_json(
                state_manager.chapter_outlines_file,
                [],
            ),
            "chapter_titles": nm.load_chapter_titles(novel_name),
            "plan_chat_files": plan_chat_files,
        }

    def restore_mutation_snapshot(snapshot: Dict[str, Any]) -> None:
        from utils.state_manager import StateManager

        state_dir = str(snapshot.get("state_dir") or nm.get_state_path(novel_name))
        state_manager = StateManager(state_dir)
        state_manager.save_world_state(snapshot.get("world_state") or {})
        state_manager._save_json(
            os.path.join(state_dir, "volume_outlines.json"),
            snapshot.get("volume_outlines") or {},
        )
        state_manager._save_json(
            os.path.join(state_dir, "block_outlines.json"),
            snapshot.get("block_outlines") or {},
        )
        state_manager._save_json(
            state_manager.chapter_outlines_file,
            snapshot.get("chapter_outlines") or [],
        )
        nm.save_chapter_titles(
            novel_name,
            snapshot.get("chapter_titles") or {},
        )
        data_dir = os.path.join(nm.get_novel_dir(novel_name), "data")
        chat_snapshots = snapshot.get("plan_chat_files")
        if isinstance(chat_snapshots, dict):
            for directory_name in ("chapter_plan_chats", "plan_workbench_chats"):
                directory = os.path.join(data_dir, directory_name)
                expected = chat_snapshots.get(directory_name)
                expected = expected if isinstance(expected, dict) else {}
                os.makedirs(directory, exist_ok=True)
                for filename in os.listdir(directory):
                    path = os.path.join(directory, filename)
                    if os.path.isfile(path) and filename not in expected:
                        os.remove(path)
                for filename, content in expected.items():
                    atomic_write_text(
                        os.path.join(directory, str(filename)),
                        str(content),
                    )
        if isinstance(snapshot.get("novel_meta"), dict):
            state_manager._save_json(
                str(snapshot.get("meta_path") or os.path.join(nm.get_novel_dir(novel_name), "meta.json")),
                snapshot["novel_meta"],
            )

    async def stream():
        nonlocal mutation_snapshot, mutation_committed
        yield _sse_payload({
            "type": "plan_window",
            "window_label": ctx["range_label"],
            "win_start": ctx["win_start"],
            "win_end": ctx["win_end"],
        })
        yield _sse_payload({"type": "thinking", "message": "AI 正在处理剧情规划…"})
        full_parts: List[str] = []
        try:
            router = _novel_router(novel_name)
            client = router._get_client_for_agent("BlockOutlineAgent")
            messages = build_continue_outline_messages(system_prompt, user_payload)
            kwargs: Dict[str, Any] = {
                "model": client.model,
                "messages": messages,
                "stream": True,
                "timeout": client.timeout,
            }
            kwargs.update(client._token_limit_kwargs())
            kwargs.update(client._thinking_request_kwargs())
            if client.temperature is not None and not client.thinking.get("enabled"):
                kwargs["temperature"] = client.temperature
            async for chunk in _iterate_blocking_stream(
                lambda: client._client.chat.completions.create(**kwargs),
            ):
                try:
                    delta = chunk.choices[0].delta.content
                except Exception:
                    delta = ""
                if not delta:
                    continue
                full_parts.append(delta)
                yield _sse_payload({"type": "delta", "delta": delta})
        except Exception as e:
            detail = format_llm_exception_message(e, context="novel", agent_name="BlockOutlineAgent")
            yield _sse_payload({"type": "error", "message": detail})
            return

        full_text = "".join(full_parts).strip()
        parsed = _extract_best_json_object(
            full_text,
            prefer_keys=[
                "type", "scope", "message", "operations", "delete_operations",
                "block_outline", "block_outlines_patches", "outline_patch",
                "volume_outline_patch", "volume_outlines_patches", "章节列表",
            ],
        )
        if not isinstance(parsed, dict):
            yield _sse_payload({"type": "error", "message": "模型输出未包含可解析 JSON"})
            return

        msg_type = str(parsed.get("type", "") or "").strip()
        msg = parsed.get("message", {}) if isinstance(parsed.get("message"), dict) else {}
        from utils.chapter_plan_helpers import (
            extract_plot_plan_message_text,
            is_generic_plot_plan_message,
            is_plot_plan_analysis_request,
            plot_plan_work_has_patch,
            resolve_plot_plan_display_message,
        )

        message_text = extract_plot_plan_message_text(parsed, full_text)
        user_msg = str(body.message or "").strip()
        scope = str(parsed.get("scope") or "chapter").strip().lower()
        if scope not in ("volume", "block", "chapter"):
            scope = "chapter"
        from utils.chapter_plan_helpers import normalize_plot_plan_work
        scope, parsed = normalize_plot_plan_work(parsed, msg if isinstance(msg, dict) else {})

        # 分析/复盘类请求误标 work 或无有效 patch 时，降级为 chating，保留完整分析文本
        if msg_type == "work" and is_plot_plan_analysis_request(user_msg):
            if not plot_plan_work_has_patch(parsed, scope, msg if isinstance(msg, dict) else {}):
                msg_type = "chating"

        _PLOT_PLAN_EMPTY_FALLBACK = (
            "我暂时没能解析出完整回复。请换一种问法，或直接说「分析第1-3章钩子强度」。"
        )

        if msg_type == "chating":
            display = resolve_plot_plan_display_message(parsed, full_text) or _PLOT_PLAN_EMPTY_FALLBACK
            try:
                nm.append_chapter_plan_chat(
                    novel_name, body.vol_key, body.block_index,
                    [{"role": "assistant", "content": display}],
                )
            except Exception:
                pass
            yield _sse_payload({
                "type": "chating",
                "message": {"message": display},
                "stream_text": full_text,
            })
            return

        from utils.chapter_plan_helpers import (
            apply_agent_volume_outline_patches,
            extract_block_outlines_patches,
            extract_outline_patch,
            extract_plot_plan_delete_operations,
            extract_removed_volume_keys,
            extract_volume_outlines_patches,
            find_block_outline_for_window,
            merge_block_outline_work,
            merge_outline_patch_full,
            merge_outline_volume_patch,
            merge_volume_outline_block_patch,
            sync_block_power_anchors_from_outline_level_change,
        )
        from utils.state_manager import StateManager

        work_msg = resolve_plot_plan_display_message(parsed, full_text, fallback=message_text)
        if not work_msg:
            if plot_plan_work_has_patch(parsed, scope, msg if isinstance(msg, dict) else {}):
                work_msg = "规划内容已写入，详见右侧章节列表。"
            else:
                work_msg = resolve_plot_plan_display_message(parsed, full_text) or _PLOT_PLAN_EMPTY_FALLBACK
                try:
                    nm.append_chapter_plan_chat(
                        novel_name, body.vol_key, body.block_index,
                        [{"role": "assistant", "content": work_msg}],
                    )
                except Exception:
                    pass
                yield _sse_payload({
                    "type": "chating",
                    "message": {"message": work_msg},
                    "stream_text": full_text,
                })
                return
        result_payload: Dict[str, Any] = {
            "type": "work",
            "scope": scope,
            "message": {"message": work_msg},
        }
        mutation_snapshot = capture_mutation_snapshot()

        msg_obj = msg if isinstance(msg, dict) else {}
        common_outline_patch = extract_outline_patch(parsed, msg_obj)
        common_extra_vo_patches = extract_volume_outlines_patches(parsed, msg_obj)
        common_block_patches = extract_block_outlines_patches(parsed, msg_obj)
        delete_operations = extract_plot_plan_delete_operations(parsed, msg_obj)
        raw_removed_volumes = extract_removed_volume_keys(
            parsed,
            msg_obj,
            outline_patch=common_outline_patch,
        )
        for removed_vol_key in raw_removed_volumes:
            delete_operations.append({
                "op": "delete",
                "scope": "volume",
                "vol_key": removed_vol_key,
                "block_index": 0,
                "chapter_num": None,
            })
        deduped_delete_operations: List[Dict[str, Any]] = []
        delete_seen: set = set()
        for operation in delete_operations:
            signature = (
                operation.get("scope"),
                operation.get("vol_key"),
                operation.get("block_index"),
                operation.get("chapter_num"),
            )
            if signature in delete_seen:
                continue
            delete_seen.add(signature)
            deduped_delete_operations.append(operation)
        delete_operations = deduped_delete_operations

        deleted_volume_keys = {
            str(operation.get("vol_key") or "")
            for operation in delete_operations
            if operation.get("scope") == "volume"
        }
        if deleted_volume_keys:
            outline_targets = set(
                ((common_outline_patch or {}).get("卷结构") or {}).keys()
                if isinstance((common_outline_patch or {}).get("卷结构"), dict)
                else []
            )
            conflicting = deleted_volume_keys & (
                outline_targets | set(common_extra_vo_patches.keys())
            )
            if conflicting:
                raise HTTPException(
                    status_code=400,
                    detail=f"同一次操作不能同时删除并更新卷：{'、'.join(sorted(conflicting))}",
                )

        operation_results: List[Dict[str, Any]] = []
        if delete_operations:
            scope_order = {"chapter": 0, "block": 1, "volume": 2}
            delete_operations.sort(key=lambda item: (
                scope_order.get(str(item.get("scope") or ""), 9),
                str(item.get("vol_key") or ""),
                -int(item.get("block_index") or 0),
                -int(item.get("chapter_num") or 0),
            ))
            for operation in delete_operations:
                delete_result = delete_chapter_plan_structure.__wrapped__(
                    novel_name,
                    ChapterPlanDeleteRequest(
                        scope=str(operation.get("scope") or ""),
                        vol_key=str(operation.get("vol_key") or ""),
                        block_index=int(operation.get("block_index") or 0),
                        chapter_num=operation.get("chapter_num"),
                    ),
                )
                operation_results.append({
                    "op": "delete",
                    "target": operation,
                    "result": delete_result,
                })
            result_payload["operations_applied"] = operation_results
            removed_from_results = [
                key
                for item in operation_results
                for key in ((item.get("result") or {}).get("removed_volumes") or [])
            ]
            if removed_from_results:
                result_payload["removed_volumes"] = removed_from_results
            warnings = [
                str((item.get("result") or {}).get("warning") or "").strip()
                for item in operation_results
                if str((item.get("result") or {}).get("warning") or "").strip()
            ]
            if warnings:
                result_payload["cascade_warning"] = "\n".join(warnings)

        non_delete_outline_patch = {
            key: value
            for key, value in (common_outline_patch or {}).items()
            if key not in ("删除卷", "remove_volumes")
        }
        current_vo_patch = msg_obj.get("volume_outline_patch")
        if not isinstance(current_vo_patch, dict):
            current_vo_patch = parsed.get("volume_outline_patch")
        current_block_outline = msg_obj.get("block_outline")
        if not isinstance(current_block_outline, dict):
            current_block_outline = parsed.get("block_outline")
        has_non_delete_patch = bool(
            non_delete_outline_patch
            or common_extra_vo_patches
            or common_block_patches
            or (isinstance(current_vo_patch, dict) and current_vo_patch)
            or (isinstance(current_block_outline, dict) and current_block_outline.get("章节列表"))
        )
        operation_only = bool(delete_operations) and not has_non_delete_patch
        outline_info_patch = non_delete_outline_patch.get("小说信息")
        outline_volume_patch = non_delete_outline_patch.get("卷结构")
        def patch_changes_chapter_ranges(patch: Any) -> bool:
            if not isinstance(patch, dict):
                return False
            if "对应章节" in patch:
                return True
            blocks_patch = patch.get("卷剧情块")
            return isinstance(blocks_patch, list) and any(
                isinstance(block_patch, dict) and "对应章节" in block_patch
                for block_patch in blocks_patch
            )

        range_sensitive = bool(
            isinstance(outline_info_patch, dict)
            and "总章节数" in outline_info_patch
        )
        if isinstance(outline_volume_patch, dict):
            range_sensitive = range_sensitive or any(
                patch_changes_chapter_ranges(entry)
                for entry in outline_volume_patch.values()
            )
        range_sensitive = range_sensitive or any(
            patch_changes_chapter_ranges(patch)
            for patch in common_extra_vo_patches.values()
        )
        if isinstance(current_vo_patch, dict):
            range_sensitive = range_sensitive or patch_changes_chapter_ranges(current_vo_patch)

        if operation_only:
            pass
        elif scope == "volume":
            outline_patch = common_outline_patch
            if not isinstance(outline_patch, dict):
                outline_patch = msg.get("outline_patch") if isinstance(msg.get("outline_patch"), dict) else None
            if not isinstance(outline_patch, dict):
                outline_patch = parsed.get("outline_patch") if isinstance(parsed.get("outline_patch"), dict) else None
            extra_vo_patches = common_extra_vo_patches
            removed_vol_keys = raw_removed_volumes
            if (
                (not isinstance(outline_patch, dict) or not outline_patch)
                and not extra_vo_patches
                and not removed_vol_keys
            ):
                fallback = work_msg if not is_generic_plot_plan_message(work_msg) else (
                    message_text or "卷级修改需要 outline_patch；你可以先让我分析本卷故事节奏，或明确说要改什么。"
                )
                try:
                    nm.append_chapter_plan_chat(
                        novel_name, body.vol_key, body.block_index,
                        [{"role": "assistant", "content": fallback}],
                    )
                except Exception:
                    pass
                yield _sse_payload({"type": "chating", "message": {"message": fallback}})
                return
            sm = StateManager(nm.get_state_path(novel_name))
            state = sm.load_world_state()
            merged_outline = merge_outline_patch_full(state.get("大纲") or {}, outline_patch or {})
            state["大纲"] = merged_outline
            sm.save_world_state(state)
            result_payload["outline"] = merged_outline

            all_vos = nm.get_volume_outlines(novel_name) or {}
            if removed_vol_keys:
                all_vos = nm.get_volume_outlines(novel_name) or {}
                result_payload["removed_volumes"] = removed_vol_keys
            all_vos, vo_changes = apply_agent_volume_outline_patches(
                all_vos,
                outline_patch=outline_patch,
                volume_outlines_patches=extra_vo_patches,
            )
            volume_outlines_updated: Dict[str, Any] = {}
            for vk, vout in vo_changes.items():
                nm.save_volume_outline(novel_name, vk, vout)
                volume_outlines_updated[vk] = vout
            if volume_outlines_updated:
                result_payload["volume_outlines_updated"] = volume_outlines_updated
                if body.vol_key in volume_outlines_updated:
                    result_payload["volume_outline"] = volume_outlines_updated[body.vol_key]

            vol_basic = (merged_outline.get("卷结构") or {}).get(body.vol_key) or {}
            cur_vo = all_vos.get(body.vol_key) or (nm.get_volume_outlines_resolved(novel_name) or {}).get(body.vol_key) or {}
            synced_vo, vo_changed = sync_block_power_anchors_from_outline_level_change(
                cur_vo,
                vol_basic,
                overwrite=False,
            )
            if vo_changed:
                nm.save_volume_outline(novel_name, body.vol_key, synced_vo)
                result_payload["volume_outline"] = synced_vo
                volume_outlines_updated[body.vol_key] = synced_vo
                result_payload["volume_outlines_updated"] = volume_outlines_updated
        elif scope == "block":
            vo_patch = msg.get("volume_outline_patch") if isinstance(msg.get("volume_outline_patch"), dict) else None
            if not isinstance(vo_patch, dict):
                vo_patch = parsed.get("volume_outline_patch") if isinstance(parsed.get("volume_outline_patch"), dict) else None
            outline_patch = common_outline_patch
            extra_vo_patches = common_extra_vo_patches
            if not isinstance(vo_patch, dict) or not vo_patch:
                if not outline_patch and not extra_vo_patches:
                    fallback = work_msg if not is_generic_plot_plan_message(work_msg) else (
                        message_text or "块级修改需要 volume_outline_patch（本卷块）；跨卷顺延时另附 outline_patch 与 volume_outlines_patches。"
                    )
                    try:
                        nm.append_chapter_plan_chat(
                            novel_name, body.vol_key, body.block_index,
                            [{"role": "assistant", "content": fallback}],
                        )
                    except Exception:
                        pass
                    yield _sse_payload({"type": "chating", "message": {"message": fallback}})
                    return
                vo_patch = {}
            all_vos: Dict[str, Any] = dict(nm.get_volume_outlines(novel_name) or {})
            cur_vo = (nm.get_volume_outlines_resolved(novel_name) or {}).get(body.vol_key) or all_vos.get(body.vol_key) or {}
            if isinstance(vo_patch, dict) and vo_patch:
                all_vos[body.vol_key] = merge_volume_outline_block_patch(cur_vo, vo_patch)
            merged_vo = all_vos.get(body.vol_key) or dict(cur_vo)

            sm = StateManager(nm.get_state_path(novel_name))
            state = sm.load_world_state()
            outline = state.get("大纲") or {}

            if isinstance(outline_patch, dict) and outline_patch:
                outline = merge_outline_patch_full(outline, outline_patch)

            state["大纲"] = outline
            sm.save_world_state(state)
            result_payload["outline"] = outline

            all_vos, vo_changes = apply_agent_volume_outline_patches(
                all_vos,
                outline_patch=outline_patch,
                volume_outlines_patches=extra_vo_patches,
            )
            merged_vo = all_vos.get(body.vol_key) or merged_vo

            volume_outlines_updated: Dict[str, Any] = {}
            save_keys: set = set(vo_changes.keys())
            if isinstance(vo_patch, dict) and vo_patch:
                save_keys.add(body.vol_key)
            for vk in save_keys:
                vout = all_vos.get(vk)
                if isinstance(vout, dict):
                    nm.save_volume_outline(novel_name, vk, vout)
                    volume_outlines_updated[vk] = vout
            if volume_outlines_updated:
                result_payload["volume_outlines_updated"] = volume_outlines_updated
                result_payload["volume_outline"] = volume_outlines_updated.get(body.vol_key) or merged_vo

            synced_vo, _ = sync_block_power_anchors_from_outline_level_change(
                merged_vo,
                (outline.get("卷结构") or {}).get(body.vol_key) or {},
                overwrite=False,
            )
            if synced_vo != merged_vo:
                nm.save_volume_outline(novel_name, body.vol_key, synced_vo)
                result_payload["volume_outline"] = synced_vo
                volume_outlines_updated[body.vol_key] = synced_vo
                result_payload["volume_outlines_updated"] = volume_outlines_updated
        else:
            raw_bo = current_block_outline if isinstance(current_block_outline, dict) else None
            chapter_fallback = (
                work_msg
                if not is_generic_plot_plan_message(work_msg)
                else (
                    message_text
                    or extract_plot_plan_message_text(parsed, full_text)
                    or (
                        "我注意到你还没有指定要规划的章节范围。"
                        "请告诉我具体章号（如「第5章」或「前三章」），我先帮你分析并给出建议，不会直接改稿。"
                    )
                )
            )
            chapter_patch_targets = list(common_block_patches)
            if isinstance(raw_bo, dict) and raw_bo.get("章节列表"):
                chapter_patch_targets.insert(0, {
                    "vol_key": body.vol_key,
                    "block_index": body.block_index,
                    "block_outline": raw_bo,
                })
            if not chapter_patch_targets:
                try:
                    nm.append_chapter_plan_chat(
                        novel_name, body.vol_key, body.block_index,
                        [{"role": "assistant", "content": chapter_fallback}],
                    )
                except Exception:
                    pass
                yield _sse_payload({"type": "chating", "message": {"message": chapter_fallback}})
                return
            from utils.chapter_plan_helpers import (
                chapter_num_from_card,
                explicitly_allows_written_plan_update,
                filter_block_outline_to_range,
                reconcile_plan_window_for_persist,
            )

            updated_block_outlines: List[Dict[str, Any]] = []
            clipped_warnings: List[str] = []
            for target in chapter_patch_targets:
                target_vol_key = str(target.get("vol_key") or "").strip()
                target_block_index = int(target.get("block_index") or 0)
                target_bo = target.get("block_outline")
                if not isinstance(target_bo, dict):
                    raise HTTPException(status_code=400, detail="跨块章卡 patch 缺少 block_outline")
                target_window = str(target_bo.get("段落") or "").strip()
                target_ctx = _chapter_plan_context(
                    novel_name,
                    target_vol_key,
                    target_block_index,
                    target_window,
                    user_msg,
                )
                incoming_count = len(target_bo.get("章节列表") or [])
                persist_ws, persist_we, persist_label = reconcile_plan_window_for_persist(
                    win_start=target_ctx["win_start"],
                    win_end=target_ctx["win_end"],
                    range_label=target_ctx["range_label"],
                    raw_bo=target_bo,
                    user_message=user_msg,
                    block=target_ctx["block"],
                    block_outlines=target_ctx["block_outlines"],
                    vol_key=target_vol_key,
                    written_chapters=target_ctx["written"],
                    vol_chapter_range=target_ctx.get("vol_chapter_range") or "",
                )
                filtered_bo = filter_block_outline_to_range(target_bo, persist_ws, persist_we)
                if not filtered_bo.get("章节列表"):
                    block_range = str(
                        target_ctx["block"].get("对应章节")
                        or target_ctx.get("vol_chapter_range")
                        or ""
                    ).strip()
                    raise HTTPException(
                        status_code=400,
                        detail=(
                            f"{target_vol_key}第{target_block_index + 1}块输出的 {incoming_count} 张章卡"
                            f"均不在目标范围 {persist_label}"
                            f"{f'（块范围 {block_range}）' if block_range else ''}"
                        ),
                    )
                incoming_chapters = {
                    chapter_number
                    for card in filtered_bo.get("章节列表") or []
                    if isinstance(card, dict)
                    for chapter_number in [chapter_num_from_card(card)]
                    if chapter_number is not None
                }
                protected_chapters = sorted(
                    incoming_chapters.intersection(
                        int(number)
                        for number in (target_ctx.get("written") or [])
                    )
                )
                if (
                    protected_chapters
                    and not explicitly_allows_written_plan_update(user_msg)
                ):
                    preview = "、".join(
                        f"第{number}章"
                        for number in protected_chapters[:8]
                    )
                    suffix = "等" if len(protected_chapters) > 8 else ""
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            f"{preview}{suffix}已有正文，已阻止 Agent 批量覆盖其规划。"
                            "若确需修改，请明确说明“允许修改已写章节规划”，"
                            "系统只会更新规划，不会改动正文。"
                        ),
                    )
                merged, storage_key = _persist_chapter_block_plan(
                    novel_name,
                    vol_key=target_vol_key,
                    block=target_ctx["block"],
                    block_outlines=target_ctx["block_outlines"],
                    range_label=persist_label,
                    raw_bo=filtered_bo,
                    win_start=persist_ws,
                )
                updated_block_outlines.append({
                    "vol_key": target_vol_key,
                    "block_index": target_block_index,
                    "block_outline": merged,
                    "storage_key": storage_key,
                    "window_label": persist_label,
                    "win_start": persist_ws,
                    "win_end": persist_we,
                })
                if incoming_count > len(filtered_bo.get("章节列表") or []):
                    clipped_warnings.append(
                        f"{target_vol_key}第{target_block_index + 1}块已裁剪为 {persist_label}"
                    )

            if updated_block_outlines:
                result_payload["block_outlines_updated"] = updated_block_outlines
                primary = updated_block_outlines[0]
                result_payload.update({
                    "block_outline": primary["block_outline"],
                    "storage_key": primary["storage_key"],
                    "window_label": primary["window_label"],
                    "win_start": primary["win_start"],
                    "win_end": primary["win_end"],
                })
            if clipped_warnings:
                existing_warning = str(result_payload.get("cascade_warning") or "").strip()
                result_payload["cascade_warning"] = "\n".join(
                    ([existing_warning] if existing_warning else []) + clipped_warnings
                )

        if range_sensitive:
            from utils.chapter_plan_helpers import (
                prune_plan_data_above_chapter_limit,
                validate_chapter_count_and_ranges,
            )

            final_sm = StateManager(nm.get_state_path(novel_name))
            final_state = final_sm.load_world_state()
            final_outline = final_state.get("大纲") or {}
            try:
                total_chapters = validate_chapter_count_and_ranges(
                    final_outline,
                    nm.get_volume_outlines_resolved(novel_name) or {},
                    nm.list_written_chapter_numbers(novel_name),
                )
            except ValueError as error:
                raise HTTPException(status_code=400, detail=str(error)) from error
            current_block_outlines = nm.get_block_outlines(novel_name)
            current_chapter_outlines = final_sm._load_json(
                final_sm.chapter_outlines_file,
                [],
            )
            current_titles = nm.load_chapter_titles(novel_name)
            (
                bounded_block_outlines,
                bounded_chapter_outlines,
                bounded_titles,
                pruned_count,
            ) = prune_plan_data_above_chapter_limit(
                current_block_outlines,
                current_chapter_outlines,
                current_titles,
                total_chapters,
            )
            if bounded_block_outlines != current_block_outlines:
                final_sm._save_json(
                    os.path.join(nm.get_state_path(novel_name), "block_outlines.json"),
                    bounded_block_outlines,
                )
            if bounded_chapter_outlines != current_chapter_outlines:
                final_sm._save_json(
                    final_sm.chapter_outlines_file,
                    bounded_chapter_outlines,
                )
            if bounded_titles != current_titles:
                nm.save_chapter_titles(novel_name, bounded_titles)
            meta_path = os.path.join(nm.get_novel_dir(novel_name), "meta.json")
            try:
                with open(meta_path, "r", encoding="utf-8") as meta_file:
                    meta = json.load(meta_file)
            except Exception:
                meta = {}
            meta = dict(meta or {})
            meta_config = dict(meta.get("config") or {})
            meta_config["chapters"] = total_chapters
            meta["config"] = meta_config
            final_sm._save_json(meta_path, meta)
            result_payload["outline"] = final_outline
            result_payload["target_chapters"] = total_chapters
            if pruned_count:
                result_payload["pruned_out_of_range_plan_records"] = pruned_count

        cascade = str(parsed.get("cascade_warning") or "").strip()
        if cascade:
            existing_warning = str(result_payload.get("cascade_warning") or "").strip()
            result_payload["cascade_warning"] = "\n".join(
                ([existing_warning] if existing_warning else []) + [cascade]
            )

        result_payload["stream_text"] = full_text

        if work_msg:
            try:
                nm.append_chapter_plan_chat(
                    novel_name, body.vol_key, body.block_index,
                    [{"role": "assistant", "content": work_msg}],
                )
            except Exception:
                pass
        mutation_committed = True
        yield _sse_payload(result_payload)

    async def guarded_stream():
        try:
            async for item in stream():
                yield item
        except Exception as ex:
            rollback_error = None
            restored = False
            if mutation_snapshot is not None and not mutation_committed:
                try:
                    restore_mutation_snapshot(mutation_snapshot)
                    restored = True
                except Exception as restore_error:
                    rollback_error = restore_error
            if mutation_committed:
                message = f"剧情规划已写入，但返回结果时连接异常，请刷新查看：{ex}"
            elif restored:
                message = f"剧情规划写入失败，已恢复修改前数据：{ex}"
            elif rollback_error is not None:
                message = (
                    f"剧情规划写入失败，自动恢复也未完全成功：{ex}；"
                    f"恢复错误：{rollback_error}"
                )
            else:
                message = f"剧情规划处理失败，未写入规划数据：{ex}"
            yield _sse_payload({
                "type": "error",
                "step": "plot_plan_persist",
                "message": message,
                "code": "PLOT_PLAN_PERSIST_FAILED",
            })
        finally:
            release_continue_prepare(novel_name, "AI 剧情规划", job_id)

    return _sse_stream(guarded_stream())


# ── 工作台通用对话 API ────────────────────────────────────────────────────────

WORKBENCH_SCOPE_AGENTS = {
    "chapter": "WriterAgent",
    "plan": "BlockOutlineAgent",
    "state": "StateUpdateAgent",
    "memory": "StateUpdateAgent",
}


def _workbench_agent_system_prompt(scope: str) -> str:
    from utils.workbench_agent_helpers import WORKBENCH_AGENT_SYSTEM
    return WORKBENCH_AGENT_SYSTEM.get(scope) or WORKBENCH_AGENT_SYSTEM["chapter"]


# 兼容旧引用
WORKBENCH_SYSTEM_PROMPTS = {
    "chapter": _workbench_agent_system_prompt("chapter"),
    "plan": _workbench_agent_system_prompt("plan"),
    "state": _workbench_agent_system_prompt("state"),
    "memory": _workbench_agent_system_prompt("memory"),
}


def _build_workbench_context(novel_name: str, body: "WorkbenchChatRequest") -> Dict[str, Any]:
    """按 scope 收集差异化上下文。"""
    ctx: Dict[str, Any] = {"scope": body.scope}
    try:
        from utils.state_manager import StateManager
        state_dir = nm.get_state_path(novel_name)
        sm = StateManager(state_dir)
        world = sm.load_world_state() or {}
    except Exception:
        world = {}

    # 通用：大纲摘要、当前剧情
    ctx["大纲摘要"] = {
        "全书故事": (world.get("大纲") or {}).get("全书故事") or (world.get("大纲") or {}).get("全书梗概") or "",
        "世界背景": (world.get("大纲") or {}).get("世界背景") or "",
    }
    ctx["当前剧情"] = world.get("当前剧情") or {}

    if body.scope == "chapter" and body.chapter_num:
        # 提供本章正文 + 相邻章节摘要（优先使用前端编辑器实时快照）
        try:
            from utils.chapter_word_count import chapter_body_char_count

            extra = body.extra if isinstance(body.extra, dict) else {}
            snapshot = str(extra.get("chapter_snapshot") or "").strip()
            if not snapshot:
                snapshot = str(
                    nm.get_chapter_content(novel_name, int(body.chapter_num))
                    or ""
                ).strip()
            ctx["本章"] = {
                "章节号": body.chapter_num,
                "正文": snapshot[:8000],
                "字数": chapter_body_char_count(snapshot),
                "字数说明": "不含空白字符",
            }
            ctx["会话绑定"] = {
                "当前章号": int(body.chapter_num),
                "上一章": int(body.chapter_num) - 1 if int(body.chapter_num) > 1 else None,
                "下一章": int(body.chapter_num) + 1,
                "说明": (
                    "本对话仅服务当前章号。"
                    "系统 write_chapter/refine_chapter/logic_check/state_update/generate_plan "
                    "只会读写该章；用户若要对其它章做正文/润色/检验/规划/状态/正文体检，"
                    "须引导其切换到目标章创作对话。"
                ),
            }
        except Exception:
            pass
        # 邻章
        try:
            chapters = nm.list_chapters(novel_name) or []
            adj = []
            for c in chapters:
                num = int(c.get("chapter_number") or 0)
                if num and abs(num - int(body.chapter_num)) <= 2 and num != int(body.chapter_num):
                    adj.append({
                        "章节号": num,
                        "标题": c.get("title") or "",
                        "字数": c.get("word_count") or 0,
                    })
            ctx["邻近章节"] = adj
        except Exception:
            pass
        # 章节规划卡
        try:
            blocks = nm.get_block_outlines(novel_name) or {}
            ch_num = int(body.chapter_num)
            for bo in blocks.values():
                if not isinstance(bo, dict):
                    continue
                for ch in bo.get("章节列表") or []:
                    if not isinstance(ch, dict):
                        continue
                    from utils.chapter_plan_helpers import chapter_num_from_card
                    if chapter_num_from_card(ch) == ch_num:
                        ctx["章节规划卡"] = ch
                        break
                if ctx.get("章节规划卡"):
                    break
        except Exception:
            pass
        # 逻辑检验摘要
        try:
            logic_path = os.path.join(
                nm.get_state_path(novel_name),
                "logic_reviews",
                f"chapter_{int(body.chapter_num):03d}.json",
            )
            if os.path.isfile(logic_path):
                with open(logic_path, "r", encoding="utf-8") as f:
                    lr = json.load(f)
                if isinstance(lr, dict):
                    ctx["逻辑检验"] = {
                        "结论": lr.get("verdict") or lr.get("结论") or "",
                        "问题数": len(lr.get("问题列表") or lr.get("issues") or []),
                    }
        except Exception:
            pass
        # 润色稿状态（便于 Agent 识别本章是否已有润色结果）
        try:
            refine_content = nm.get_refine_chapter_content(novel_name, int(body.chapter_num)) or ""
            refine_text = str(refine_content).strip()
            if refine_text:
                ctx["润色稿"] = {
                    "exists": True,
                    "字数": len(refine_text),
                    "摘要": refine_text[:400],
                }
        except Exception:
            pass
        # Layer 0：默认上一章规划承接
        try:
            from utils.chapter_plan_helpers import build_layer0_prev_chapter_context
            block_outlines_l0 = nm.get_block_outlines(novel_name) or {}
            vol_key_l0 = str(body.vol_key or "").strip()
            layer0 = build_layer0_prev_chapter_context(
                int(body.chapter_num), block_outlines_l0, vol_key_l0,
            )
            if layer0:
                ctx["承接上下文"] = {"上一章规划": layer0}
        except Exception:
            pass
    elif body.scope == "plan":
        try:
            if body.vol_key:
                ctx["当前卷名"] = body.vol_key
            ctx["卷大纲"] = (world.get("大纲") or {}).get("卷结构") or {}
            try:
                vols = nm.get_volume_outlines_resolved(novel_name) or {}
            except Exception:
                vols = {}
            ctx["全书卷纲"] = vols
            vo = {}
            if body.vol_key and body.vol_key in vols:
                vo = vols[body.vol_key]
                ctx["当前卷规划"] = vo
            try:
                blocks = nm.get_block_outlines(novel_name) or {}
            except Exception:
                blocks = {}
            ctx["剧情块"] = blocks
            if isinstance(body.extra, dict):
                session_level = str(body.extra.get("plan_session_level") or "").strip().lower()
                if session_level in ("volume", "blocks", "chapters"):
                    ctx["当前规划会话级别"] = session_level
                    from utils.workbench_agent_helpers import build_plan_session_level_hint
                    ctx["规划会话说明"] = build_plan_session_level_hint(session_level)
            if body.block_index is not None and body.vol_key:
                try:
                    bi = int(body.block_index)
                    ctx["焦点块索引"] = bi
                    ctx["焦点块序号"] = bi + 1
                    vol_blocks = vo.get("卷剧情块") if isinstance(vo, dict) else None
                    if isinstance(vol_blocks, list) and 0 <= bi < len(vol_blocks):
                        focus_block = vol_blocks[bi]
                        ctx["当前焦点块"] = focus_block
                        if bi > 0:
                            ctx["上一剧情块"] = vol_blocks[bi - 1]
                        if bi + 1 < len(vol_blocks):
                            ctx["下一剧情块"] = vol_blocks[bi + 1]
                except (TypeError, ValueError):
                    pass
            if body.chapter_num:
                ctx["焦点章节号"] = body.chapter_num
                try:
                    blocks_data = ctx.get("剧情块") or {}
                    ch_num = int(body.chapter_num)
                    from utils.chapter_plan_helpers import resolve_chapter_card
                    focus_card = resolve_chapter_card(
                        ch_num,
                        blocks_data,
                        str(body.vol_key or "").strip(),
                    )
                    if focus_card:
                        ctx["焦点章节规划"] = focus_card
                except Exception:
                    pass
            # Layer 0：默认上一章规划承接
            if body.chapter_num:
                try:
                    from utils.chapter_plan_helpers import build_layer0_prev_chapter_context
                    block_outlines_l0 = nm.get_block_outlines(novel_name) or {}
                    vol_key_l0 = str(body.vol_key or "").strip()
                    layer0 = build_layer0_prev_chapter_context(
                        int(body.chapter_num), block_outlines_l0, vol_key_l0,
                    )
                    if layer0:
                        ctx["承接上下文"] = {"上一章规划": layer0}
                except Exception:
                    pass
        except Exception:
            pass
    elif body.scope == "state":
        try:
            trace_file = os.path.join(nm.get_state_path(novel_name), "state_traces.json")
            if os.path.isfile(trace_file):
                with open(trace_file, "r", encoding="utf-8") as f:
                    data = json.load(f) or []
                if isinstance(data, list):
                    if body.chapter_num:
                        sel = [t for t in data if isinstance(t, dict) and int(t.get("chapter") or 0) == int(body.chapter_num)]
                        ctx["当前章追踪"] = sel[0] if len(sel) == 1 else sel
                    ctx["最近追踪"] = sorted(
                        [t for t in data if isinstance(t, dict)],
                        key=lambda x: int(x.get("chapter") or 0),
                        reverse=True,
                    )[:5]
            if body.chapter_num:
                ch_num = int(body.chapter_num)
                ctx["焦点章节号"] = ch_num
                try:
                    from utils.chapter_word_count import chapter_body_char_count

                    extra = body.extra if isinstance(body.extra, dict) else {}
                    snapshot = str(extra.get("chapter_snapshot") or "").strip()
                    if not snapshot:
                        snapshot = str(
                            nm.get_chapter_content(novel_name, ch_num)
                            or ""
                        ).strip()
                    if snapshot:
                        ctx["本章正文"] = snapshot[:12000]
                        ctx["本章字数"] = chapter_body_char_count(snapshot)
                except Exception:
                    pass
                try:
                    blocks_data = nm.get_block_outlines(novel_name) or {}
                    from utils.chapter_plan_helpers import chapter_num_from_card
                    for bo in blocks_data.values():
                        if not isinstance(bo, dict):
                            continue
                        for ch in bo.get("章节列表") or []:
                            if isinstance(ch, dict) and chapter_num_from_card(ch) == ch_num:
                                ctx["本章剧情规划"] = ch
                                break
                        if ctx.get("本章剧情规划"):
                            break
                except Exception:
                    pass
        except Exception:
            pass
    elif body.scope == "memory":
        try:
            ent_type = body.entity_type or "characters"
            ent_id = body.entity_id
            if ent_id:
                em, _, _, _, _ = nm.get_memory_instances(novel_name)
                card = em.get_entity_card(ent_id, ent_type) or {}
                ctx["实体卡片"] = card
                ctx["实体类型"] = ent_type
                ctx["实体ID"] = ent_id
                extra = body.extra if isinstance(body.extra, dict) else {}
                prev_span = extra.get("entity_context_prev_span")
                if prev_span is None:
                    prev_span = 2
                try:
                    from utils.entity_context_helpers import (
                        build_entity_chapter_context,
                        load_entity_index_info,
                    )
                    index_info = load_entity_index_info(em, ent_id, ent_type)
                    chapter_ctx = build_entity_chapter_context(
                        novel_name,
                        nm,
                        card,
                        prev_span=int(prev_span),
                        entity_index_info=index_info,
                    )
                    if chapter_ctx:
                        ctx["实体章节上下文"] = chapter_ctx
                except Exception:
                    pass
        except Exception:
            pass

    if isinstance(body.extra, dict):
        ctx["附加上下文"] = body.extra
        plan_disc = str(body.extra.get("plan_discussion") or "").strip()
        if plan_disc:
            ctx["剧情规划讨论摘要"] = plan_disc[:8000]
        neighbor_cfg = body.extra.get("neighbor_context_config")
        neighbor_ctx = None
        if neighbor_cfg and body.chapter_num:
            vol_key_nc = str(body.vol_key or "").strip()
            neighbor_ctx = _build_neighbor_context_from_config(
                novel_name, int(body.chapter_num), vol_key_nc, neighbor_cfg,
            )
        if neighbor_ctx:
            ctx["已加载邻章记忆"] = neighbor_ctx
        else:
            loaded_ctx = body.extra.get("loaded_plan_context")
            if isinstance(loaded_ctx, dict) and loaded_ctx:
                ctx["已加载邻章记忆"] = loaded_ctx
    return ctx


def _build_neighbor_context_from_config(
    novel_name: str,
    chapter_num: int,
    vol_key: str,
    config: Any,
) -> Optional[Dict[str, Any]]:
    """按前端邻章配置构建 Layer 1 邻章记忆。"""
    if not isinstance(config, dict):
        if hasattr(config, "model_dump"):
            config = config.model_dump()
        else:
            return None
    prev_span = max(0, min(int(config.get("prev_span", 0) or 0), 10))
    next_span = max(0, min(int(config.get("next_span", 0) or 0), 10))
    include: List[str] = []
    if config.get("include_plan", True):
        include.append("plan_cards")
    if config.get("include_traces", True):
        include.append("state_traces")
    if not include or (prev_span <= 0 and next_span <= 0) or chapter_num < 1:
        return None
    from utils.chapter_plan_helpers import build_neighbor_plan_context
    from utils.state_manager import StateManager

    block_outlines = nm.get_block_outlines(novel_name) or {}
    sm = StateManager(nm.get_state_path(novel_name))
    return build_neighbor_plan_context(
        int(chapter_num),
        block_outlines,
        str(vol_key or "").strip(),
        prev_span=prev_span,
        next_span=next_span,
        include=include,
        state_manager=sm,
    )


@app.post("/api/novels/{novel_name}/workbench/load-plan-context")
def load_plan_context_api(novel_name: str, body: PlanContextLoadRequest):
    """按需加载焦点章前后若干章的规划卡与状态追踪（需用户确认后由前端调用）。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    chapter_num = int(body.chapter_num)
    if chapter_num < 1:
        raise HTTPException(status_code=400, detail="chapter_num 无效")
    from utils.chapter_plan_helpers import build_neighbor_plan_context
    from utils.state_manager import StateManager

    vol_key = str(body.vol_key or "").strip()
    block_outlines = nm.get_block_outlines(novel_name) or {}
    sm = StateManager(nm.get_state_path(novel_name))
    include = [str(x).strip() for x in (body.include or []) if str(x).strip()]
    if not include:
        include = ["plan_cards", "state_traces"]
    context = build_neighbor_plan_context(
        chapter_num,
        block_outlines,
        vol_key,
        prev_span=body.prev_span,
        next_span=body.next_span,
        include=include,
        state_manager=sm,
    )
    stats = context.get("章数统计") if isinstance(context.get("章数统计"), dict) else {}
    summary = (
        f"已读取 {context.get('读取范围', '')}："
        f"{stats.get('规划卡数', 0)} 条规划卡、"
        f"{stats.get('状态追踪数', 0)} 条状态追踪"
    )
    return {"success": True, "context": context, "summary": summary}


def _wb_step(step_id: str, label: str, status: str = "running", detail: str = "") -> Dict[str, Any]:
    """构造一个对话区可视化的执行步骤事件。"""
    return {
        "type": "step",
        "step": {"id": step_id, "label": label, "status": status, "detail": str(detail or "")},
    }


def _stream_workbench_context(
    novel_name: str,
    body: "WorkbenchChatRequest",
    holder: Dict[str, Any],
):
    """分步骤加载澄清用上下文（供 Agent 分析，不替代系统工作流执行）。"""
    scope = (body.scope or "chapter").strip().lower()
    steps = [
        ("ctx", "检索工作台上下文", lambda: _build_workbench_context(novel_name, body)),
    ]
    for step_id, label, loader in steps:
        yield _wb_step(step_id, label, "running")
        try:
            holder["ctx"] = loader()
            yield _wb_step(step_id, label, "done", "已加载")
        except Exception:
            holder["ctx"] = holder.get("ctx") or {}
            yield _wb_step(step_id, label, "done", "部分加载")


@app.get("/api/novels/{novel_name}/workbench/chapter-chats")
def list_workbench_chapter_chats_api(
    novel_name: str,
    scope: Optional[str] = None,
    q: str = "",
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    items = nm.list_workbench_chapter_chats(novel_name, scope=scope, query=q)
    return {"items": items, "count": len(items)}


@app.get("/api/novels/{novel_name}/workbench/chapter-chat")
def get_workbench_chapter_chat_api(
    novel_name: str,
    chapter_num: int,
    scope: str = "chapter",
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    if int(chapter_num) < 1:
        raise HTTPException(status_code=400, detail="chapter_num 无效")
    data = nm.get_workbench_chapter_chat(novel_name, int(chapter_num), scope)
    return {"success": True, **data}


@app.put("/api/novels/{novel_name}/workbench/chapter-chat")
def save_workbench_chapter_chat_api(
    novel_name: str,
    body: WorkbenchChapterChatSaveRequest,
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    try:
        saved = nm.save_workbench_chapter_chat(
            novel_name,
            int(body.chapter_num),
            scope=body.scope,
            messages=body.messages,
            session=body.session,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, **saved}


@app.delete("/api/novels/{novel_name}/workbench/chapter-chat")
def clear_workbench_chapter_chat_api(
    novel_name: str,
    chapter_num: int,
    scope: str = "chapter",
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    if int(chapter_num) < 1:
        raise HTTPException(status_code=400, detail="chapter_num 无效")
    ok = nm.clear_workbench_chapter_chat(novel_name, int(chapter_num), scope)
    return {"success": ok}


@app.get("/api/novels/{novel_name}/workbench/plan-chat")
def get_workbench_plan_chat_api(
    novel_name: str,
    session_level: str = "volume",
    vol_key: str = "",
    block_index: Optional[int] = None,
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    level = str(session_level or "volume").strip().lower()
    vk = str(vol_key or "").strip()
    bi = int(block_index) if block_index is not None else None
    if level in ("blocks", "chapters") and not vk:
        raise HTTPException(status_code=400, detail="vol_key 不能为空")
    if level == "chapters" and bi is None:
        raise HTTPException(status_code=400, detail="block_index 无效")
    data = nm.get_workbench_plan_chat(novel_name, level, vk, bi)
    return {"success": True, **data}


@app.put("/api/novels/{novel_name}/workbench/plan-chat")
def save_workbench_plan_chat_api(
    novel_name: str,
    body: WorkbenchPlanChatSaveRequest,
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    level = str(body.session_level or "volume").strip().lower()
    vk = str(body.vol_key or "").strip()
    bi = int(body.block_index) if body.block_index is not None else None
    try:
        saved = nm.save_workbench_plan_chat(
            novel_name,
            level,
            vk,
            block_index=bi,
            messages=body.messages,
            session=body.session,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, **saved}


@app.delete("/api/novels/{novel_name}/workbench/plan-chat")
def clear_workbench_plan_chat_api(
    novel_name: str,
    session_level: str = "volume",
    vol_key: str = "",
    block_index: Optional[int] = None,
):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    level = str(session_level or "volume").strip().lower()
    vk = str(vol_key or "").strip()
    bi = int(block_index) if block_index is not None else None
    ok = nm.clear_workbench_plan_chat(novel_name, level, vk, bi)
    return {"success": ok}


@app.get("/api/novels/{novel_name}/workbench/state-chat")
def get_workbench_state_chat_api(novel_name: str, vol_key: str = ""):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    vk = str(vol_key or "").strip()
    if not vk:
        raise HTTPException(status_code=400, detail="vol_key 不能为空")
    data = nm.get_workbench_state_chat(novel_name, vk)
    return {"success": True, **data}


@app.put("/api/novels/{novel_name}/workbench/state-chat")
def save_workbench_state_chat_api(novel_name: str, body: WorkbenchStateChatSaveRequest):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    vk = str(body.vol_key or "").strip()
    if not vk:
        raise HTTPException(status_code=400, detail="vol_key 不能为空")
    try:
        saved = nm.save_workbench_state_chat(
            novel_name,
            vk,
            messages=body.messages,
            session=body.session,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, **saved}


@app.delete("/api/novels/{novel_name}/workbench/state-chat")
def clear_workbench_state_chat_api(novel_name: str, vol_key: str = ""):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    vk = str(vol_key or "").strip()
    if not vk:
        raise HTTPException(status_code=400, detail="vol_key 不能为空")
    ok = nm.clear_workbench_state_chat(novel_name, vk)
    return {"success": ok}


@app.post("/api/novels/{novel_name}/workbench/trace-patch")
def apply_trace_patch_api(novel_name: str, body: TracePatchRequest):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    num = int(body.chapter_num)
    if num < 1:
        raise HTTPException(status_code=400, detail="chapter_num 无效")
    try:
        result = nm.apply_chapter_trace_patch(
            novel_name,
            num,
            body.trace_suggestions or [],
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, **result}


@app.post("/api/novels/{novel_name}/workbench/trace-review/stream")
def trace_review_stream_api(novel_name: str, body: TraceReviewRequest):
    if not nm.get_novel_info(novel_name):
        return _sse_stream(iter([_sse_payload({"type": "error", "message": "小说不存在"})]))
    num = int(body.chapter_num)
    if num < 1:
        return _sse_stream(iter([_sse_payload({"type": "error", "message": "chapter_num 无效"})]))

    novel_dir = nm.get_novel_dir(novel_name)
    content = str(body.content or "").strip()
    if not content:
        content = str(
            nm.get_chapter_content(novel_name, num)
            or ""
        ).strip()

    def stream():
        try:
            from agents.trace_review_agent import iter_review_chapter_trace
            from utils.state_manager import StateManager
            from utils.file_manager import FileManager

            sm = StateManager(nm.get_state_path(novel_name))
            fm = FileManager(nm.get_data_dir(novel_name))
            for evt in iter_review_chapter_trace(
                num,
                content,
                chapter_name=body.chapter_name or "",
                state_manager=sm,
                file_manager=fm,
                novel_dir=novel_dir,
                user_hint=body.user_hint or "",
            ):
                yield _sse_payload(evt)
        except Exception as e:
            yield _sse_payload({"type": "error", "message": str(e)})

    return _sse_stream(stream())


@app.post("/api/novels/{novel_name}/workbench/trace-patch-suggest/stream")
def trace_patch_suggest_stream_api(novel_name: str, body: TracePatchSuggestRequest):
    """流式生成本章状态追踪补录建议（结构化 trace_suggestions，不写库）。"""
    if not nm.get_novel_info(novel_name):
        return _sse_stream(iter([_sse_payload({"type": "error", "message": "小说不存在"})]))
    num = int(body.chapter_num)
    if num < 1:
        return _sse_stream(iter([_sse_payload({"type": "error", "message": "chapter_num 无效"})]))

    novel_dir = nm.get_novel_dir(novel_name)
    content = str(body.content or "").strip()
    if not content:
        content = str(
            nm.get_chapter_content(novel_name, num)
            or ""
        ).strip()

    def stream():
        try:
            from agents.trace_patch_suggest_agent import iter_suggest_chapter_trace_patch
            from utils.state_manager import StateManager
            from utils.file_manager import FileManager

            sm = StateManager(nm.get_state_path(novel_name))
            fm = FileManager(nm.get_data_dir(novel_name))
            for evt in iter_suggest_chapter_trace_patch(
                num,
                content,
                chapter_name=body.chapter_name or "",
                state_manager=sm,
                file_manager=fm,
                novel_dir=novel_dir,
                user_hint=body.user_hint or "",
            ):
                yield _sse_payload(evt)
        except Exception as e:
            yield _sse_payload({"type": "error", "message": str(e)})

    return _sse_stream(stream())


@app.post("/api/novels/{novel_name}/workbench/entity-enrich/stream")
def entity_enrich_stream_api(novel_name: str, body: EntityEnrichRequest):
    if not nm.get_novel_info(novel_name):
        return _sse_stream(iter([_sse_payload({"type": "error", "message": "小说不存在"})]))
    eid = str(body.entity_id or "").strip()
    if not eid:
        return _sse_stream(iter([_sse_payload({"type": "error", "message": "entity_id 无效"})]))

    novel_dir = nm.get_novel_dir(novel_name)
    ent_type = str(body.entity_type or "characters").strip() or "characters"
    prev_span = max(0, min(int(body.prev_span or 2), 5))

    def stream():
        try:
            from agents.entity_enrich_agent import iter_enrich_entity_card
            from utils.entity_context_helpers import (
                build_entity_chapter_context,
                load_entity_index_info,
            )

            em, _, _, _, _ = nm.get_memory_instances(novel_name)
            card = em.get_entity_card(eid, ent_type) or {}
            if not card:
                yield _sse_payload({"type": "error", "message": "实体卡片不存在"})
                return
            index_info = load_entity_index_info(em, eid, ent_type)
            chapter_ctx = build_entity_chapter_context(
                novel_name,
                nm,
                card,
                prev_span=prev_span,
                entity_index_info=index_info,
            )
            for evt in iter_enrich_entity_card(
                card,
                chapter_ctx,
                entity_type=ent_type,
                novel_dir=novel_dir,
                user_hint=body.user_hint or "",
            ):
                yield _sse_payload(evt)
        except Exception as e:
            yield _sse_payload({"type": "error", "message": str(e)})

    return _sse_stream(stream())


@app.post("/api/novels/{novel_name}/workbench/entity-patch")
def apply_entity_patch_api(novel_name: str, body: EntityPatchRequest):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    eid = str(body.entity_id or "").strip()
    if not eid:
        raise HTTPException(status_code=400, detail="entity_id 不能为空")
    try:
        result = nm.apply_entity_patch(
            novel_name,
            eid,
            body.entity_type or "characters",
            body.entity_fields or {},
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, **result}


@app.get("/api/novels/{novel_name}/workbench/memory-chat")
def get_workbench_memory_chat_api(novel_name: str):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    data = nm.get_workbench_memory_chat(novel_name)
    return {"success": True, **data}


@app.put("/api/novels/{novel_name}/workbench/memory-chat")
def save_workbench_memory_chat_api(novel_name: str, body: WorkbenchMemoryChatSaveRequest):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    try:
        saved = nm.save_workbench_memory_chat(
            novel_name,
            messages=body.messages,
            session=body.session,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, **saved}


@app.delete("/api/novels/{novel_name}/workbench/memory-chat")
def clear_workbench_memory_chat_api(novel_name: str):
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    ok = nm.clear_workbench_memory_chat(novel_name)
    return {"success": ok}


@app.post("/api/novels/{novel_name}/workbench/chat/stream")
def workbench_chat_stream(novel_name: str, body: WorkbenchChatRequest):
    user_msg = str(body.message or "").strip()
    if not user_msg:
        raise HTTPException(status_code=400, detail="message 不能为空")
    scope = (body.scope or "chapter").strip().lower()
    if scope not in WORKBENCH_SYSTEM_PROMPTS:
        scope = "chapter"

    history: List[Dict[str, str]] = []
    for m in (body.history or [])[-max(4, min(int(body.max_history or 12), 200)):]:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "").strip()
        if role not in ("user", "assistant"):
            continue
        content = str(m.get("content") or "").strip()
        if content:
            history.append({"role": role, "content": content})

    from utils.workbench_agent_helpers import (
        build_workbench_agent_instruction,
        parse_workbench_agent_response,
        resolve_streaming_agent_display,
    )
    from utils.workbench_skills import build_agent_system_prompt

    task_hint = str(body.task_hint or "").strip()
    if not task_hint and isinstance(body.extra, dict):
        task_hint = str(body.extra.get("task_hint") or "").strip()

    plan_session_level = ""
    if scope == "plan" and isinstance(body.extra, dict):
        plan_session_level = str(body.extra.get("plan_session_level") or "").strip().lower()

    # 渐进式 system prompt：意图由 LLM 在 JSON task 中声明（task_hint 仅弱先验）
    system_prompt, routing_info = build_agent_system_prompt(
        scope, user_msg, task_hint, plan_session_level,
    )

    user_payload = {
        "scope": scope,
        "context": {},
        "history": history,
        "user_message": user_msg,
        "task_hint": task_hint,
        "instruction": build_workbench_agent_instruction(
            scope,
            task_hint,
            body.chapter_num,
            body.block_index,
            plan_session_level,
        ),
    }

    agent_name = WORKBENCH_SCOPE_AGENTS.get(scope, "WriterAgent")

    async def stream():
        yield _sse_payload({"type": "thinking", "scope": scope, "agent": agent_name})
        if routing_info.get("task_hint") or routing_info.get("hinted_skill"):
            yield _sse_payload({"type": "routing", "routing": routing_info})

        ctx_holder: Dict[str, Any] = {}
        for step_evt in _stream_workbench_context(novel_name, body, ctx_holder):
            yield _sse_payload(step_evt)
        user_payload["context"] = ctx_holder.get("ctx") or {}

        router = _novel_router(novel_name)
        bound_model_id = ""
        try:
            bound_model_id, _ = router._get_model_config_for_agent(agent_name)
            client = router._get_client_for_agent(agent_name)
            messages = build_continue_outline_messages(system_prompt, user_payload)
            full_parts: List[str] = []
            display_partial = ""
            last_display_parse_at = 0.0
            async for piece in _iterate_blocking_stream(
                lambda: client.iter_stream_text_parts(messages),
            ):
                reasoning = piece.get("reasoning") or ""
                if reasoning:
                    yield _sse_payload({"type": "thinking_delta", "delta": reasoning})
                delta = piece.get("content") or ""
                if not delta:
                    continue
                full_parts.append(delta)
                now = time.monotonic()
                if now - last_display_parse_at >= 0.05:
                    last_display_parse_at = now
                    display_partial = resolve_streaming_agent_display("".join(full_parts))
                yield _sse_payload({"type": "delta", "delta": delta, "display": display_partial})
            full_text = "".join(full_parts).strip()
            display_text, task_meta = parse_workbench_agent_response(full_text, scope)
            yield _sse_payload({
                "type": "message",
                "message": display_text,
                "task": task_meta,
            })
            ai_routing = {
                "mode": "ai_declared",
                "task": task_meta.get("task"),
                "task_label": task_meta.get("task_label"),
                "intent_reason": task_meta.get("intent_reason") or "",
                "phase": task_meta.get("phase"),
            }
            yield _sse_payload({"type": "routing", "routing": ai_routing})
            if task_meta.get("task") and task_meta.get("task") != "chat":
                yield _sse_payload({"type": "task", "task": task_meta})
            if task_meta.get("system_action"):
                yield _sse_payload({"type": "system_action", "system_action": task_meta["system_action"], "task": task_meta})
            yield _sse_payload({"type": "done", "task": task_meta})
        except Exception as e:
            detail = format_llm_exception_message(
                e,
                context="novel",
                agent_name=agent_name,
                model_id=bound_model_id or getattr(locals().get("client"), "model", ""),
            )
            yield _sse_payload({"type": "error", "message": detail})

    return _sse_stream(stream())


# ── 配置 API ──────────────────────────────────────────────────────────────────

@app.get("/api/config/defaults")
def get_default_config():
    """获取全局默认配置（新建小说时的初始值）"""
    return load_config()


def _writer_l1_prompt_path() -> str:
    """WriterAgent L1（persona）：优先用户 override，否则官方 hard_rules。"""
    from utils.user_prompt import resolve_writer_hard_rules_path
    return resolve_writer_hard_rules_path()


def _writer_l1_prompt_write_path() -> str:
    from utils.user_prompt import get_user_writer_hard_rules_path
    return get_user_writer_hard_rules_path()


def _writer_prompt_presets_user_dir() -> str:
    from utils.user_prompt import get_user_writer_dir
    return get_user_writer_dir()


def _writer_prompt_active_path() -> str:
    from utils.user_prompt import get_writer_active_preset_path
    return get_writer_active_preset_path()


def _writer_prompt_groups_path() -> str:
    from utils.user_prompt import get_writer_groups_path
    return get_writer_groups_path()


def _safe_md_filename(name: str) -> str:
    s = str(name or "").strip()
    if not s:
        raise HTTPException(status_code=400, detail="name 不能为空")
    # 禁止路径分隔符，限制字符集合（保留中文/英文/数字/常见符号）
    s = s.replace("\\", "/").split("/")[-1].strip()
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"[<>:\"|?*\u0000-\u001f]+", "_", s).strip()
    if not s:
        raise HTTPException(status_code=400, detail="name 非法")
    if not s.lower().endswith(".md"):
        s += ".md"
    # 控制长度，避免文件系统问题
    if len(s) > 80:
        base = s[:-3][:76]
        s = base + ".md"
    if s in ("_active.json", "_groups.json", "hard_rules.md", "exec_guide.md"):
        raise HTTPException(status_code=400, detail="name 非法")
    return s


def _load_writer_active_preset() -> str:
    fp = _writer_prompt_active_path()
    if not os.path.exists(fp):
        return ""
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            return str(data.get("active", "") or "").strip()
        return ""
    except Exception:
        return ""


def _save_writer_active_preset(filename: str) -> None:
    from utils.user_prompt import get_user_writer_dir
    os.makedirs(get_user_writer_dir(), exist_ok=True)
    fp = _writer_prompt_active_path()
    payload = {"active": str(filename or "").strip(), "updated_at": datetime.now().isoformat()}
    try:
        atomic_write_json(fp, payload)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存 active 记录失败：{e}")


_WRITER_PROMPT_BUILTIN_GROUPS: List[Dict[str, Any]] = [
    {"id": "grp_style", "name": "文风", "order": 10},
    {"id": "grp_persona", "name": "人设", "order": 15},
    {"id": "grp_plot", "name": "情节与节奏", "order": 20},
    {"id": "grp_world", "name": "世界观与设定", "order": 30},
    {"id": "grp_scene", "name": "对话与场景", "order": 40},
    {"id": "grp_deai", "name": "去AI化", "order": 50},
    {"id": "grp_rules", "name": "规则与禁忌", "order": 60},
]

_WRITER_PROMPT_PERSONA_FILENAMES: frozenset = frozenset({
    "人设提示词-老周.md",
    "人设-毒舌编辑.md",
    "人设-热血爽文写手.md",
    "人设-女频情感写手.md",
    "人设-悬疑信息写手.md",
})

_WRITER_PROMPT_DEFAULT_ASSIGNMENTS: Dict[str, str] = {
    "文风控制提示词.md": "grp_style",
    "第一人称代入.md": "grp_style",
    "文风-短句网感.md": "grp_style",
    "人设提示词-老周.md": "grp_persona",
    "人设-毒舌编辑.md": "grp_persona",
    "人设-热血爽文写手.md": "grp_persona",
    "人设-女频情感写手.md": "grp_persona",
    "人设-悬疑信息写手.md": "grp_persona",
    "快节奏爽文.md": "grp_plot",
    "章末钩子.md": "grp_plot",
    "爽感控制提示词.md": "grp_plot",
    "情节-双线并进.md": "grp_plot",
    "世界观释出.md": "grp_world",
    "设定-规则可视化.md": "grp_world",
    "设定-势力伏笔.md": "grp_world",
    "设定-金手指边界.md": "grp_world",
    "对话与动作.md": "grp_scene",
    "环境描写提示词.md": "grp_scene",
    "场景-五感切入.md": "grp_scene",
    "对话-潜台词交锋.md": "grp_scene",
    "去除AI味道.md": "grp_deai",
    "去AI-句式替换表.md": "grp_deai",
    "去AI-节奏人工化.md": "grp_deai",
    "规则提示词.md": "grp_rules",
    "禁忌-视角信息.md": "grp_rules",
    "禁忌-情感桥段.md": "grp_rules",
}

# 仅当仓库内尚无对应 .md 时由 _ensure_writer_prompt_groups 创建（内容以 agent_prompt 仓库文件为准）
_WRITER_PROMPT_BUILTIN_TEMPLATES: Dict[str, Dict[str, str]] = {}


def _load_writer_prompt_groups_data() -> Dict[str, Any]:
    fp = _writer_prompt_groups_path()
    if not os.path.exists(fp):
        return {"version": 1, "groups": [], "assignments": {}}
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return {"version": 1, "groups": [], "assignments": {}}
        groups = data.get("groups")
        assignments = data.get("assignments")
        if not isinstance(groups, list):
            groups = []
        if not isinstance(assignments, dict):
            assignments = {}
        clean_groups: List[Dict[str, Any]] = []
        for g in groups:
            if not isinstance(g, dict):
                continue
            gid = str(g.get("id") or "").strip()
            name = str(g.get("name") or "").strip()
            if not gid or not name:
                continue
            clean_groups.append({
                "id": gid,
                "name": name,
                "order": int(g.get("order") or 0),
                "builtin": bool(g.get("builtin")),
                "collapsed": bool(g.get("collapsed", True)),
            })
        clean_assign: Dict[str, str] = {}
        for k, v in assignments.items():
            kk = str(k or "").strip()
            vv = str(v or "").strip()
            if kk and vv:
                clean_assign[kk] = vv
        return {"version": 1, "groups": clean_groups, "assignments": clean_assign}
    except Exception:
        return {"version": 1, "groups": [], "assignments": {}}


def _save_writer_prompt_groups_data(data: Dict[str, Any]) -> None:
    os.makedirs(_writer_prompt_presets_user_dir(), exist_ok=True)
    fp = _writer_prompt_groups_path()
    groups = data.get("groups") if isinstance(data.get("groups"), list) else []
    assignments = data.get("assignments") if isinstance(data.get("assignments"), dict) else {}
    payload = {
        "version": 1,
        "groups": groups,
        "assignments": assignments,
        "updated_at": datetime.now().isoformat(),
    }
    try:
        atomic_write_json(fp, payload)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存分组失败：{e}")


def _ensure_writer_prompt_groups() -> Dict[str, Any]:
    """初始化内置分组、模板文件，并补全已知文件的默认归属。"""
    from utils.user_prompt import ensure_user_prompt_migrated, list_writer_preset_entries, preset_exists

    ensure_user_prompt_migrated()
    os.makedirs(_writer_prompt_presets_user_dir(), exist_ok=True)
    data = _load_writer_prompt_groups_data()
    groups: List[Dict[str, Any]] = list(data.get("groups") or [])
    assignments: Dict[str, str] = dict(data.get("assignments") or {})
    existing_ids = {str(g.get("id") or "") for g in groups}

    for bg in _WRITER_PROMPT_BUILTIN_GROUPS:
        if bg["id"] not in existing_ids:
            groups.append({
                "id": bg["id"],
                "name": bg["name"],
                "order": bg["order"],
                "builtin": True,
                "collapsed": True,
            })
            existing_ids.add(bg["id"])

    # 兼容旧版「文风与人设」合并分组 → 拆为「文风」「人设」
    for g in groups:
        if str(g.get("id") or "") == "grp_style" and str(g.get("name") or "") == "文风与人设":
            g["name"] = "文风"
    if "grp_persona" not in existing_ids:
        groups.append({
            "id": "grp_persona",
            "name": "人设",
            "order": 15,
            "builtin": True,
            "collapsed": True,
        })
        existing_ids.add("grp_persona")
    for fn, gid in list(assignments.items()):
        if gid != "grp_style":
            continue
        if fn in _WRITER_PROMPT_PERSONA_FILENAMES or "人设" in fn:
            assignments[fn] = "grp_persona"

    for fn, meta in _WRITER_PROMPT_BUILTIN_TEMPLATES.items():
        if preset_exists("writer", fn) and fn not in assignments:
            gid = str(meta.get("group_id") or "").strip()
            if gid:
                assignments[fn] = gid

    for fn, gid in _WRITER_PROMPT_DEFAULT_ASSIGNMENTS.items():
        if preset_exists("writer", fn) and fn not in assignments:
            assignments[fn] = gid

    # 清理已删除文件的归属记录
    known_filenames = {e["filename"] for e in list_writer_preset_entries()}
    for fn in list(assignments.keys()):
        if fn not in known_filenames:
            assignments.pop(fn, None)

    data["groups"] = groups
    data["assignments"] = assignments
    _save_writer_prompt_groups_data(data)
    return data


def _writer_prompt_groups_sorted(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    groups = list(data.get("groups") or [])
    groups.sort(key=lambda g: (int(g.get("order") or 0), str(g.get("name") or "")))
    return groups


def _writer_group_id_exists(data: Dict[str, Any], group_id: str) -> bool:
    gid = str(group_id or "").strip()
    if not gid:
        return False
    return any(str(g.get("id") or "") == gid for g in (data.get("groups") or []))


def _new_writer_group_id(name: str) -> str:
    base = re.sub(r"[^a-zA-Z0-9\u4e00-\u9fff]+", "_", str(name or "group")).strip("_")[:24] or "group"
    return f"grp_{base}_{secrets.token_hex(3)}"


def _prompt_projects_root() -> str:
    """提示词工程根目录（与 agent_prompt 同级）。"""
    from utils.paths import get_writable_root
    return os.path.normpath(os.path.join(get_writable_root(), "prompt_projects"))


def _prompt_project_dir(project_id: str) -> str:
    pid = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(project_id or "")).strip("_")
    if not pid:
        raise HTTPException(status_code=400, detail="project_id 不能为空")
    return os.path.join(_prompt_projects_root(), pid)


def _prompt_project_meta_path(project_id: str) -> str:
    return os.path.join(_prompt_project_dir(project_id), "meta.json")


def _prompt_project_files_root(project_id: str) -> str:
    return os.path.join(_prompt_project_dir(project_id), "files")


def _prompt_project_mapping_path() -> str:
    """全局 Agent->prompt_project_id 映射（保存在 config/prompt_project_mapping.json）。"""
    from utils.paths import get_writable_config
    return get_writable_config("config/prompt_project_mapping.json")


def _load_prompt_project_mapping() -> Dict[str, str]:
    fp = _prompt_project_mapping_path()
    if not os.path.exists(fp):
        return {}
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return {}
        out: Dict[str, str] = {}
        for k, v in data.items():
            kk = str(k or "").strip()
            vv = str(v or "").strip()
            if kk:
                out[kk] = vv
        return out
    except Exception:
        return {}


def _save_prompt_project_mapping(mapping: Dict[str, str]) -> Dict[str, str]:
    fp = _prompt_project_mapping_path()
    os.makedirs(os.path.dirname(fp), exist_ok=True)
    clean: Dict[str, str] = {}
    for k, v in (mapping or {}).items():
        kk = str(k or "").strip()
        vv = str(v or "").strip()
        if not kk:
            continue
        # vv 允许为空字符串：表示回退内置默认
        clean[kk] = vv
    try:
        atomic_write_json(fp, clean)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存映射失败：{e}")
    return clean


@app.get("/api/prompts/writer/l1")
def get_writer_l1_prompt():
    """读取 WriterAgent L1（persona）提示词原文。"""
    path = _writer_l1_prompt_path()
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Writer L1 提示词文件不存在")
    try:
        with open(path, "r", encoding="utf-8") as f:
            content = f.read()
        mtime = os.path.getmtime(path)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取提示词失败：{e}")
    return {"content": content, "mtime": mtime}


@app.put("/api/prompts/writer/l1")
def put_writer_l1_prompt(body: PromptUpdateRequest):
    """更新 WriterAgent L1（persona）提示词原文。"""
    path = _writer_l1_prompt_write_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        content = (body.content or "").replace("\r\n", "\n")
        atomic_write_text(path, content)
        mtime = os.path.getmtime(path)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存提示词失败：{e}")
    return {"success": True, "content": content, "mtime": mtime}


# ── Writer 备用提示词（列表 / 新增 / 编辑 / 启用同步）───────────────────────────

class WriterPresetCreateRequest(BaseModel):
    name: str = ""
    content: str = ""
    group_id: str = ""

class WriterPresetRenameRequest(BaseModel):
    new_name: str = ""

class WriterPresetGroupCreateRequest(BaseModel):
    name: str = ""

class WriterPresetGroupUpdateRequest(BaseModel):
    name: str = ""
    order: Optional[int] = None
    collapsed: Optional[bool] = None

class WriterPresetAssignGroupRequest(BaseModel):
    group_id: str = ""


class WriterPresetActivateRequest(BaseModel):
    filename: str = ""
    enabled: Optional[bool] = None


def _load_novel_writer_preset_names(novel_name: str) -> List[str]:
    if not novel_name:
        return []
    cfg = nm.get_novel_config(novel_name)
    gen = cfg.get("generation") or {}
    if not isinstance(gen, dict):
        return []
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


def _load_novel_writer_preset_name(novel_name: str) -> str:
    presets = _load_novel_writer_preset_names(novel_name)
    return presets[0] if presets else ""


def _save_novel_writer_preset_names(novel_name: str, filenames: List[str]) -> List[str]:
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    out: List[str] = []
    seen: set = set()
    for fn in filenames:
        fn = str(fn or "").strip()
        if fn and fn not in seen:
            out.append(fn)
            seen.add(fn)
    nm.update_novel_config(novel_name, {
        "generation": {
            "writer_prompt_presets": out,
            "writer_prompt_preset": out[0] if len(out) == 1 else "",
        }
    })
    return out


def _save_novel_writer_preset_name(novel_name: str, filename: str) -> str:
    fn = str(filename or "").strip()
    saved = _save_novel_writer_preset_names(novel_name, [fn] if fn else [])
    return saved[0] if saved else ""


def _writer_preset_response_payload(
    novel_active_list: List[str],
    global_active: str,
) -> Dict[str, Any]:
    effective_list = novel_active_list if novel_active_list else ([global_active] if global_active else [])
    effective_source = "novel" if novel_active_list else ("global" if global_active else "")
    return {
        "active": effective_list[0] if effective_list else "",
        "active_presets": effective_list,
        "novel_active": novel_active_list[0] if novel_active_list else "",
        "novel_active_presets": novel_active_list,
        "global_active": global_active,
        "effective_source": effective_source,
    }


def _rename_novel_writer_preset_refs(old_fn: str, new_fn: str) -> None:
    for meta in nm.list_novels():
        name = str(meta.get("name") or "").strip()
        if not name:
            continue
        presets = _load_novel_writer_preset_names(name)
        if old_fn not in presets:
            continue
        updated = [new_fn if x == old_fn else x for x in presets]
        _save_novel_writer_preset_names(name, updated)


def _writer_preset_used_by_novels(basename: str) -> bool:
    for meta in nm.list_novels():
        name = str(meta.get("name") or "").strip()
        if not name:
            continue
        if basename in _load_novel_writer_preset_names(name):
            return True
    return False


@app.get("/api/prompts/writer/presets")
def list_writer_prompt_presets(novel_name: Optional[str] = None):
    from utils.user_prompt import ensure_user_prompt_migrated, list_writer_preset_entries

    ensure_user_prompt_migrated()
    groups_data = _ensure_writer_prompt_groups()
    global_active = _load_writer_active_preset()
    novel_active_list = _load_novel_writer_preset_names(novel_name) if novel_name else []
    effective_active_list = novel_active_list if novel_active_list else ([global_active] if global_active else [])
    effective_source = "novel" if novel_active_list else ("global" if global_active else "")
    effective_active_set = set(effective_active_list)
    novel_active_set = set(novel_active_list)
    assignments: Dict[str, str] = dict(groups_data.get("assignments") or {})
    items: List[Dict[str, Any]] = []
    for entry in list_writer_preset_entries():
        fn = entry["filename"]
        fp = entry["path"]
        try:
            mtime = os.path.getmtime(fp)
            size = os.path.getsize(fp)
        except Exception:
            mtime, size = None, None
        items.append({
            "filename": fn,
            "active": fn in effective_active_set,
            "novel_active": fn in novel_active_set,
            "global_active": (fn == global_active),
            "mtime": mtime,
            "size": size,
            "group_id": assignments.get(fn, ""),
            "source": entry.get("source", "builtin"),
            "deletable": bool(entry.get("deletable", False)),
        })
    payload = _writer_preset_response_payload(novel_active_list, global_active)
    return {
        "presets": items,
        **payload,
        "groups": _writer_prompt_groups_sorted(groups_data),
    }


@app.post("/api/prompts/writer/presets")
def create_writer_prompt_preset(body: WriterPresetCreateRequest):
    from utils.user_prompt import ensure_user_prompt_migrated, preset_exists

    ensure_user_prompt_migrated()
    root = _writer_prompt_presets_user_dir()
    os.makedirs(root, exist_ok=True)
    fn = _safe_md_filename(body.name)
    if preset_exists("writer", fn):
        raise HTTPException(status_code=409, detail="同名提示词已存在")
    fp = os.path.join(root, fn)
    try:
        content = (body.content or "").replace("\r\n", "\n")
        atomic_write_text(fp, content)
        mtime = os.path.getmtime(fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"创建提示词失败：{e}")
    gid = str(body.group_id or "").strip()
    if gid:
        data = _ensure_writer_prompt_groups()
        if not _writer_group_id_exists(data, gid):
            raise HTTPException(status_code=400, detail="分组不存在")
        assignments = dict(data.get("assignments") or {})
        assignments[fn] = gid
        data["assignments"] = assignments
        _save_writer_prompt_groups_data(data)
    return {"success": True, "filename": fn, "content": content, "mtime": mtime, "group_id": gid}


def _writer_preset_read_path(filename: str) -> str:
    from utils.user_prompt import ensure_user_prompt_migrated, resolve_writer_preset_path

    ensure_user_prompt_migrated()
    fn = _safe_md_filename(filename)
    try:
        fp, _ = resolve_writer_preset_path(fn)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="提示词不存在")
    return fp


def _writer_preset_write_path(filename: str) -> str:
    from utils.user_prompt import resolve_writer_preset_path, writer_preset_write_path

    fn = _safe_md_filename(filename)
    try:
        src_fp, source = resolve_writer_preset_path(fn)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="提示词不存在")
    return writer_preset_write_path(fn, copy_from=src_fp if source == "builtin" else None)


def _writer_preset_path(filename: str) -> str:
    return _writer_preset_read_path(filename)


@app.post("/api/prompts/writer/presets/groups")
def create_writer_prompt_group(body: WriterPresetGroupCreateRequest):
    name = str(body.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="分组名称不能为空")
    if len(name) > 40:
        raise HTTPException(status_code=400, detail="分组名称过长")
    data = _ensure_writer_prompt_groups()
    groups: List[Dict[str, Any]] = list(data.get("groups") or [])
    max_order = max((int(g.get("order") or 0) for g in groups), default=0)
    gid = _new_writer_group_id(name)
    groups.append({
        "id": gid,
        "name": name,
        "order": max_order + 10,
        "builtin": False,
        "collapsed": True,
    })
    data["groups"] = groups
    _save_writer_prompt_groups_data(data)
    return {"success": True, "group": groups[-1], "groups": _writer_prompt_groups_sorted(data)}


@app.put("/api/prompts/writer/presets/groups/{group_id}")
def update_writer_prompt_group(group_id: str, body: WriterPresetGroupUpdateRequest):
    gid = str(group_id or "").strip()
    if not gid:
        raise HTTPException(status_code=400, detail="group_id 不能为空")
    data = _ensure_writer_prompt_groups()
    groups: List[Dict[str, Any]] = list(data.get("groups") or [])
    found = False
    for g in groups:
        if str(g.get("id") or "") != gid:
            continue
        found = True
        if body.name is not None and str(body.name).strip():
            g["name"] = str(body.name).strip()[:40]
        if body.order is not None:
            g["order"] = int(body.order)
        if body.collapsed is not None:
            g["collapsed"] = bool(body.collapsed)
        break
    if not found:
        raise HTTPException(status_code=404, detail="分组不存在")
    data["groups"] = groups
    _save_writer_prompt_groups_data(data)
    updated = next((g for g in groups if str(g.get("id") or "") == gid), None)
    return {"success": True, "group": updated, "groups": _writer_prompt_groups_sorted(data)}


@app.delete("/api/prompts/writer/presets/groups/{group_id}")
def delete_writer_prompt_group(group_id: str):
    gid = str(group_id or "").strip()
    if not gid:
        raise HTTPException(status_code=400, detail="group_id 不能为空")
    data = _ensure_writer_prompt_groups()
    groups: List[Dict[str, Any]] = list(data.get("groups") or [])
    target = next((g for g in groups if str(g.get("id") or "") == gid), None)
    if not target:
        raise HTTPException(status_code=404, detail="分组不存在")
    if target.get("builtin"):
        raise HTTPException(status_code=400, detail="内置分组不可删除")
    groups = [g for g in groups if str(g.get("id") or "") != gid]
    assignments = dict(data.get("assignments") or {})
    for fn, agid in list(assignments.items()):
        if agid == gid:
            assignments.pop(fn, None)
    data["groups"] = groups
    data["assignments"] = assignments
    _save_writer_prompt_groups_data(data)
    return {"success": True, "groups": _writer_prompt_groups_sorted(data)}


@app.put("/api/prompts/writer/presets/{filename:path}/group")
def assign_writer_prompt_preset_group(filename: str, body: WriterPresetAssignGroupRequest):
    fp = _writer_preset_path(filename)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    fn = os.path.basename(fp)
    gid = str(body.group_id or "").strip()
    data = _ensure_writer_prompt_groups()
    assignments = dict(data.get("assignments") or {})
    if gid:
        if not _writer_group_id_exists(data, gid):
            raise HTTPException(status_code=400, detail="分组不存在")
        assignments[fn] = gid
    else:
        assignments.pop(fn, None)
    data["assignments"] = assignments
    _save_writer_prompt_groups_data(data)
    return {"success": True, "filename": fn, "group_id": gid}


@app.get("/api/prompts/writer/presets/{filename:path}")
def get_writer_prompt_preset(filename: str):
    fp = _writer_preset_path(filename)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    try:
        with open(fp, "r", encoding="utf-8") as f:
            content = f.read()
        mtime = os.path.getmtime(fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取提示词失败：{e}")
    active = (_safe_md_filename(filename) == _load_writer_active_preset())
    return {"filename": os.path.basename(fp), "content": content, "mtime": mtime, "active": active}


@app.put("/api/prompts/writer/presets/{filename:path}")
def put_writer_prompt_preset(filename: str, body: PromptUpdateRequest):
    fp = _writer_preset_write_path(filename)
    try:
        content = (body.content or "").replace("\r\n", "\n")
        os.makedirs(os.path.dirname(fp), exist_ok=True)
        atomic_write_text(fp, content)
        mtime = os.path.getmtime(fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存提示词失败：{e}")
    active = (_safe_md_filename(filename) == _load_writer_active_preset())
    return {"success": True, "filename": os.path.basename(fp), "content": content, "mtime": mtime, "active": active}


@app.post("/api/prompts/writer/presets/{filename:path}/activate")
def activate_writer_prompt_preset(filename: str):
    """
    启用全局默认写作提示词（兜底）：把该 md 内容同步写入 hard_rules.md，并记录到 _active.json。
    未单独配置写作提示词的小说将使用此全局默认。
    """
    fp = _writer_preset_path(filename)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    persona_path = _writer_l1_prompt_write_path()
    try:
        with open(fp, "r", encoding="utf-8") as f:
            content = f.read().replace("\r\n", "\n")
        os.makedirs(os.path.dirname(persona_path), exist_ok=True)
        atomic_write_text(persona_path, content)
        persona_mtime = os.path.getmtime(persona_path)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"启用失败：{e}")
    _save_writer_active_preset(os.path.basename(fp))
    return {
        "success": True,
        "active": os.path.basename(fp),
        "global_active": os.path.basename(fp),
        "synced_to": "hard_rules.md",
        "persona_mtime": persona_mtime,
    }


@app.post("/api/novels/{novel_name}/writer_prompt_preset/activate")
def activate_novel_writer_prompt_preset(novel_name: str, body: WriterPresetActivateRequest):
    """为指定小说启用/停用写作提示词（支持多选；未配置时将回退全局默认）。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    filename = str(body.filename or "").strip()
    if not filename:
        raise HTTPException(status_code=400, detail="filename 不能为空")
    fp = _writer_preset_path(filename)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    fn = os.path.basename(fp)
    current = _load_novel_writer_preset_names(novel_name)
    enabled = body.enabled
    if enabled is None:
        if fn in current:
            current = [x for x in current if x != fn]
        else:
            current = list(current) + [fn]
    elif enabled:
        if fn not in current:
            current = list(current) + [fn]
    else:
        current = [x for x in current if x != fn]
    active_list = _save_novel_writer_preset_names(novel_name, current)
    global_active = _load_writer_active_preset()
    return {
        "success": True,
        **_writer_preset_response_payload(active_list, global_active),
    }


@app.post("/api/novels/{novel_name}/writer_prompt_preset/clear")
def clear_novel_writer_prompt_preset(novel_name: str):
    """清除小说的专属写作提示词，回退使用全局默认。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    active_list = _save_novel_writer_preset_names(novel_name, [])
    global_active = _load_writer_active_preset()
    return {
        "success": True,
        **_writer_preset_response_payload(active_list, global_active),
    }


@app.get("/api/novels/{novel_name}/writer_prompt_preset")
def get_novel_writer_prompt_preset(novel_name: str):
    """获取小说当前生效的写作提示词（含全局兜底信息）。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    novel_active_list = _load_novel_writer_preset_names(novel_name)
    global_active = _load_writer_active_preset()
    return _writer_preset_response_payload(novel_active_list, global_active)


@app.delete("/api/prompts/writer/presets/{filename:path}")
def delete_writer_prompt_preset(filename: str):
    """删除指定备用提示词文件。内置官方 preset 不可删除；用户 override 删除后回退官方版本。"""
    from utils.user_prompt import get_user_writer_dir, is_writer_preset_deletable

    fp = _writer_preset_path(filename)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    active = _load_writer_active_preset()
    src_fn = os.path.basename(fp)
    if src_fn == active:
        raise HTTPException(status_code=400, detail="该提示词正在启用中，请先启用其它提示词再删除")
    if _writer_preset_used_by_novels(src_fn):
        raise HTTPException(status_code=400, detail="该提示词正在被某本小说使用，请先取消启用再删除")
    if not is_writer_preset_deletable(src_fn):
        raise HTTPException(status_code=400, detail="内置官方提示词不可删除")
    user_fp = os.path.join(get_user_writer_dir(), src_fn)
    if not os.path.isfile(user_fp):
        raise HTTPException(status_code=400, detail="该提示词为官方内置，不可删除")
    try:
        os.remove(user_fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"删除失败：{e}")
    groups_data = _load_writer_prompt_groups_data()
    assignments = dict(groups_data.get("assignments") or {})
    if os.path.basename(fp) in assignments:
        assignments.pop(os.path.basename(fp), None)
        groups_data["assignments"] = assignments
        _save_writer_prompt_groups_data(groups_data)
    return {"success": True, "filename": src_fn}


@app.post("/api/prompts/writer/presets/{filename:path}/rename")
def rename_writer_prompt_preset(filename: str, body: WriterPresetRenameRequest):
    """重命名指定备用提示词文件（如 xxx.md -> yyy.md）。若该文件正在启用中，会同步更新 active 记录。"""
    from utils.user_prompt import preset_exists, resolve_writer_preset_path

    src_fp = _writer_preset_path(filename)
    if not os.path.exists(src_fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    root = _writer_prompt_presets_user_dir()
    os.makedirs(root, exist_ok=True)

    new_fn = _safe_md_filename(body.new_name)
    if preset_exists("writer", new_fn):
        raise HTTPException(status_code=409, detail="目标文件名已存在")

    active = _load_writer_active_preset()
    src_fn = os.path.basename(src_fp)
    try:
        src_resolved, source = resolve_writer_preset_path(src_fn)
        dst_fp = os.path.join(root, new_fn)
        if source == "user" and os.path.isfile(src_resolved):
            os.rename(src_resolved, dst_fp)
        else:
            with open(src_resolved, "r", encoding="utf-8") as f:
                content = f.read()
            atomic_write_text(dst_fp, content)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"重命名失败：{e}")

    if src_fn == active:
        _save_writer_active_preset(new_fn)
    _rename_novel_writer_preset_refs(src_fn, new_fn)

    groups_data = _load_writer_prompt_groups_data()
    assignments = dict(groups_data.get("assignments") or {})
    if src_fn in assignments:
        assignments[new_fn] = assignments.pop(src_fn)
        groups_data["assignments"] = assignments
        _save_writer_prompt_groups_data(groups_data)

    return {"success": True, "old_filename": src_fn, "filename": new_fn, "active": (new_fn == _load_writer_active_preset())}


# ── Refine 备用提示词（列表 / 启用同步到 exec_guide.md）────────────────────────

def _refine_exec_guide_path() -> str:
    """RefineAgent 执行指导：优先用户 override。"""
    from utils.user_prompt import resolve_refine_exec_guide_path
    return resolve_refine_exec_guide_path()


def _refine_exec_guide_write_path() -> str:
    from utils.user_prompt import get_user_refine_exec_guide_path
    return get_user_refine_exec_guide_path()


def _refine_prompt_presets_user_dir() -> str:
    from utils.user_prompt import get_user_refine_dir
    return get_user_refine_dir()


def _refine_prompt_active_path() -> str:
    from utils.user_prompt import get_refine_active_preset_path
    return get_refine_active_preset_path()


def _load_refine_active_preset() -> str:
    fp = _refine_prompt_active_path()
    if not os.path.exists(fp):
        return ""
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            return str(data.get("active", "") or "").strip()
        return ""
    except Exception:
        return ""


def _save_refine_active_preset(filename: str) -> None:
    os.makedirs(_refine_prompt_presets_user_dir(), exist_ok=True)
    fp = _refine_prompt_active_path()
    payload = {"active": str(filename or "").strip(), "updated_at": datetime.now().isoformat()}
    try:
        atomic_write_json(fp, payload)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存 active 记录失败：{e}")


def _extract_refine_preset_intro(content: str, max_len: int = 120) -> str:
    text = str(content or "").strip()
    if not text:
        return "（暂无介绍）"
    intro = ""
    m = re.search(
        r"##\s*一[、.]?\s*角色定义\s*\n+([\s\S]*?)(?=\n---|\n##\s*二|\n##\s*[二2]|$)",
        text,
        re.IGNORECASE,
    )
    if m:
        intro = m.group(1).strip()
    if not intro:
        m = re.search(r"##[^\n]+\n+([\s\S]*?)(?=\n---|\n##|$)", text)
        if m:
            intro = m.group(1).strip()
    if not intro:
        lines = [
            ln.strip()
            for ln in text.split("\n")
            if ln.strip() and not ln.strip().startswith("|") and not ln.strip().startswith("```") and not ln.strip().startswith("#")
        ]
        intro = "\n".join(lines[:5])
    intro = re.sub(r"^#+\s*", "", intro, flags=re.MULTILINE)
    intro = intro.replace("**", "")
    intro = re.sub(r"^[-*]\s+", "• ", intro, flags=re.MULTILINE)
    intro = re.sub(r"\n{3,}", "\n\n", intro).strip()
    if len(intro) > max_len:
        intro = intro[:max_len].rsplit(" ", 1)[0] + "…" if " " in intro[:max_len] else intro[:max_len] + "…"
    return intro or "（暂无介绍）"


def _refine_preset_read_path(filename: str) -> str:
    from utils.user_prompt import ensure_user_prompt_migrated, resolve_refine_preset_path

    ensure_user_prompt_migrated()
    fn = _safe_md_filename(filename)
    try:
        fp, _ = resolve_refine_preset_path(fn)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="提示词不存在")
    return fp


def _refine_preset_write_path(filename: str) -> str:
    from utils.user_prompt import resolve_refine_preset_path, refine_preset_write_path

    fn = _safe_md_filename(filename)
    try:
        src_fp, source = resolve_refine_preset_path(fn)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="提示词不存在")
    return refine_preset_write_path(fn, copy_from=src_fp if source == "builtin" else None)


def _refine_preset_path(filename: str) -> str:
    return _refine_preset_read_path(filename)


def _load_novel_refine_preset_name(novel_name: str) -> str:
    if not novel_name:
        return ""
    cfg = nm.get_novel_config(novel_name)
    gen = cfg.get("generation") or {}
    if not isinstance(gen, dict):
        return ""
    return str(gen.get("refine_prompt_preset", "") or "").strip()


def _save_novel_refine_preset_name(novel_name: str, filename: str) -> str:
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    fn = str(filename or "").strip()
    nm.update_novel_config(novel_name, {"generation": {"refine_prompt_preset": fn}})
    return fn


@app.get("/api/prompts/refine/presets")
def list_refine_prompt_presets(novel_name: Optional[str] = None):
    from utils.user_prompt import ensure_user_prompt_migrated, list_refine_preset_entries

    ensure_user_prompt_migrated()
    global_active = _load_refine_active_preset()
    novel_active = _load_novel_refine_preset_name(novel_name) if novel_name else ""
    effective_active = novel_active or global_active
    effective_source = "novel" if novel_active else ("global" if global_active else "")
    items: List[Dict[str, Any]] = []
    for entry in list_refine_preset_entries():
        fn = entry["filename"]
        fp = entry["path"]
        try:
            mtime = os.path.getmtime(fp)
            size = os.path.getsize(fp)
            with open(fp, "r", encoding="utf-8") as f:
                intro = _extract_refine_preset_intro(f.read(), max_len=96)
        except Exception:
            mtime, size, intro = None, None, "（暂无介绍）"
        items.append({
            "filename": fn,
            "active": (fn == effective_active),
            "novel_active": bool(novel_active and fn == novel_active),
            "global_active": (fn == global_active),
            "mtime": mtime,
            "size": size,
            "intro": intro,
            "source": entry.get("source", "builtin"),
            "deletable": bool(entry.get("deletable", False)),
        })
    return {
        "presets": items,
        "active": effective_active,
        "global_active": global_active,
        "novel_active": novel_active,
        "effective_source": effective_source,
    }


@app.post("/api/prompts/refine/presets")
def create_refine_prompt_preset(body: WriterPresetCreateRequest):
    from utils.user_prompt import ensure_user_prompt_migrated, preset_exists

    ensure_user_prompt_migrated()
    root = _refine_prompt_presets_user_dir()
    os.makedirs(root, exist_ok=True)
    fn = _safe_md_filename(body.name)
    if preset_exists("refine", fn):
        raise HTTPException(status_code=409, detail="同名提示词已存在")
    fp = os.path.join(root, fn)
    try:
        content = (body.content or "").replace("\r\n", "\n")
        atomic_write_text(fp, content)
        mtime = os.path.getmtime(fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"创建提示词失败：{e}")
    return {"success": True, "filename": fn, "content": content, "mtime": mtime}


@app.get("/api/prompts/refine/presets/{filename:path}")
def get_refine_prompt_preset(filename: str):
    fp = _refine_preset_path(filename)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    try:
        with open(fp, "r", encoding="utf-8") as f:
            content = f.read()
        mtime = os.path.getmtime(fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取提示词失败：{e}")
    active = (_safe_md_filename(filename) == _load_refine_active_preset())
    return {"filename": os.path.basename(fp), "content": content, "mtime": mtime, "active": active}


@app.put("/api/prompts/refine/presets/{filename:path}")
def put_refine_prompt_preset(filename: str, body: PromptUpdateRequest):
    fp = _refine_preset_write_path(filename)
    try:
        content = (body.content or "").replace("\r\n", "\n")
        os.makedirs(os.path.dirname(fp), exist_ok=True)
        atomic_write_text(fp, content)
        mtime = os.path.getmtime(fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存提示词失败：{e}")
    active = (_safe_md_filename(filename) == _load_refine_active_preset())
    return {"success": True, "filename": os.path.basename(fp), "content": content, "mtime": mtime, "active": active}


@app.post("/api/prompts/refine/presets/{filename:path}/activate")
def activate_refine_prompt_preset(filename: str):
    """启用全局默认润色提示词（兜底）：同步写入 refine/exec_guide.md。"""
    from core.agent_prompt_loader import clear_system_prompt_cache

    fp = _refine_preset_path(filename)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    guide_path = _refine_exec_guide_write_path()
    try:
        with open(fp, "r", encoding="utf-8") as f:
            content = f.read().replace("\r\n", "\n")
        os.makedirs(os.path.dirname(guide_path), exist_ok=True)
        atomic_write_text(guide_path, content)
        guide_mtime = os.path.getmtime(guide_path)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"启用失败：{e}")
    _save_refine_active_preset(os.path.basename(fp))
    clear_system_prompt_cache()
    return {
        "success": True,
        "active": os.path.basename(fp),
        "global_active": os.path.basename(fp),
        "synced_to": "refine/exec_guide.md",
        "guide_mtime": guide_mtime,
    }


@app.post("/api/novels/{novel_name}/refine_prompt_preset/activate")
def activate_novel_refine_prompt_preset(novel_name: str, body: WriterPresetActivateRequest):
    """为指定小说启用润色提示词（仅作用于本书；未配置时将回退全局默认）。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    filename = str(body.filename or "").strip()
    if not filename:
        raise HTTPException(status_code=400, detail="filename 不能为空")
    fp = _refine_preset_path(filename)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    active = _save_novel_refine_preset_name(novel_name, os.path.basename(fp))
    return {
        "success": True,
        "active": active,
        "novel_active": active,
        "global_active": _load_refine_active_preset(),
        "effective_source": "novel",
    }


@app.post("/api/novels/{novel_name}/refine_prompt_preset/clear")
def clear_novel_refine_prompt_preset(novel_name: str):
    """清除小说的专属润色提示词，回退使用全局默认。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    _save_novel_refine_preset_name(novel_name, "")
    global_active = _load_refine_active_preset()
    return {
        "success": True,
        "active": global_active,
        "novel_active": "",
        "global_active": global_active,
        "effective_source": "global" if global_active else "",
    }


@app.get("/api/novels/{novel_name}/refine_prompt_preset")
def get_novel_refine_prompt_preset(novel_name: str):
    """获取小说当前生效的润色提示词（含全局兜底信息）。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    novel_active = _load_novel_refine_preset_name(novel_name)
    global_active = _load_refine_active_preset()
    effective = novel_active or global_active
    return {
        "novel_active": novel_active,
        "global_active": global_active,
        "active": effective,
        "effective_source": "novel" if novel_active else ("global" if global_active else ""),
    }


@app.delete("/api/prompts/refine/presets/{filename:path}")
def delete_refine_prompt_preset(filename: str):
    from utils.user_prompt import get_user_refine_dir, is_refine_preset_deletable

    fp = _refine_preset_path(filename)
    if not os.path.exists(fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    active = _load_refine_active_preset()
    src_fn = os.path.basename(fp)
    if src_fn == active:
        raise HTTPException(status_code=400, detail="该提示词正在启用中，请先启用其它提示词再删除")
    if not is_refine_preset_deletable(src_fn):
        raise HTTPException(status_code=400, detail="内置官方提示词不可删除")
    user_fp = os.path.join(get_user_refine_dir(), src_fn)
    if not os.path.isfile(user_fp):
        raise HTTPException(status_code=400, detail="该提示词为官方内置，不可删除")
    try:
        os.remove(user_fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"删除失败：{e}")
    return {"success": True, "filename": src_fn}


@app.post("/api/prompts/refine/presets/{filename:path}/rename")
def rename_refine_prompt_preset(filename: str, body: WriterPresetRenameRequest):
    from utils.user_prompt import preset_exists, resolve_refine_preset_path

    src_fp = _refine_preset_path(filename)
    if not os.path.exists(src_fp):
        raise HTTPException(status_code=404, detail="提示词不存在")
    root = _refine_prompt_presets_user_dir()
    os.makedirs(root, exist_ok=True)
    new_fn = _safe_md_filename(body.new_name)
    if preset_exists("refine", new_fn):
        raise HTTPException(status_code=409, detail="目标文件名已存在")
    active = _load_refine_active_preset()
    src_fn = os.path.basename(src_fp)
    try:
        src_resolved, source = resolve_refine_preset_path(src_fn)
        dst_fp = os.path.join(root, new_fn)
        if source == "user" and os.path.isfile(src_resolved):
            os.rename(src_resolved, dst_fp)
        else:
            with open(src_resolved, "r", encoding="utf-8") as f:
                content = f.read()
            atomic_write_text(dst_fp, content)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"重命名失败：{e}")
    if src_fn == active:
        _save_refine_active_preset(new_fn)
    return {
        "success": True,
        "old_filename": src_fn,
        "filename": new_fn,
        "active": (new_fn == _load_refine_active_preset()),
    }

# ── 提示词工程（Prompt Projects）API ───────────────────────────────────────────

class PromptProjectCreateRequest(BaseModel):
    name: str = ""
    description: str = ""


class PromptProjectMetaUpdateRequest(BaseModel):
    name: str = ""
    description: Optional[str] = None


class PromptProjectFileUpdateRequest(BaseModel):
    content: str = ""


class PromptProjectMappingRequest(BaseModel):
    mapping: Dict[str, str] = {}


def _now_iso() -> str:
    return datetime.now().isoformat()


def _safe_project_id_from_name(name: str) -> str:
    base = re.sub(r"\s+", "_", str(name or "").strip())
    base = re.sub(r"[^a-zA-Z0-9_-]+", "_", base).strip("_")
    base = base[:40] if base else "project"
    return f"p_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{base}_{secrets.token_hex(3)}"


@app.get("/api/prompts/projects")
def list_prompt_projects():
    root = _prompt_projects_root()
    os.makedirs(root, exist_ok=True)
    items: List[Dict[str, Any]] = []
    for fn in sorted(os.listdir(root)):
        pdir = os.path.join(root, fn)
        if not os.path.isdir(pdir):
            continue
        meta_fp = os.path.join(pdir, "meta.json")
        meta = {}
        if os.path.exists(meta_fp):
            try:
                with open(meta_fp, "r", encoding="utf-8") as f:
                    loaded_meta = json.load(f)
                    meta = loaded_meta if isinstance(loaded_meta, dict) else {}
            except Exception:
                meta = {}
        items.append({
            "id": fn,
            "name": str(meta.get("name", "") or fn),
            "description": str(meta.get("description", "") or ""),
            "updated_at": str(meta.get("updated_at", "") or ""),
        })
    return {"projects": items}


@app.post("/api/prompts/projects")
def create_prompt_project(body: PromptProjectCreateRequest):
    name = str(body.name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="name 不能为空")
    pid = _safe_project_id_from_name(name)
    pdir = _prompt_project_dir(pid)
    files_root = _prompt_project_files_root(pid)
    os.makedirs(files_root, exist_ok=True)
    meta = {
        "id": pid,
        "name": name,
        "description": str(body.description or "").strip(),
        "created_at": _now_iso(),
        "updated_at": _now_iso(),
    }
    try:
        atomic_write_json(_prompt_project_meta_path(pid), meta)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"创建工程失败：{e}")
    return {"project": meta}


@app.get("/api/prompts/projects/{project_id}")
def get_prompt_project(project_id: str):
    pdir = _prompt_project_dir(project_id)
    if not os.path.isdir(pdir):
        raise HTTPException(status_code=404, detail="工程不存在")
    meta_fp = _prompt_project_meta_path(project_id)
    try:
        with open(meta_fp, "r", encoding="utf-8") as f:
            meta = json.load(f)
        if not isinstance(meta, dict):
            meta = {}
    except Exception:
        meta = {}
    files_root = _prompt_project_files_root(project_id)
    os.makedirs(files_root, exist_ok=True)
    file_keys: List[str] = []
    for root, _dirs, files in os.walk(files_root):
        for f in files:
            if not f.lower().endswith(".md"):
                continue
            rel = os.path.relpath(os.path.join(root, f), files_root)
            file_keys.append(rel.replace("\\", "/"))
    file_keys.sort()
    out = {
        "id": project_id,
        "meta": {
            "id": project_id,
            "name": str(meta.get("name", "") or project_id),
            "description": str(meta.get("description", "") or ""),
            "created_at": str(meta.get("created_at", "") or ""),
            "updated_at": str(meta.get("updated_at", "") or ""),
        },
        "files": file_keys,
    }
    return out


@app.put("/api/prompts/projects/{project_id}/meta")
def update_prompt_project_meta(project_id: str, body: PromptProjectMetaUpdateRequest):
    pdir = _prompt_project_dir(project_id)
    if not os.path.isdir(pdir):
        raise HTTPException(status_code=404, detail="工程不存在")
    meta_fp = _prompt_project_meta_path(project_id)
    meta: Dict[str, Any] = {}
    if os.path.exists(meta_fp):
        try:
            with open(meta_fp, "r", encoding="utf-8") as f:
                loaded = json.load(f)
            meta = loaded if isinstance(loaded, dict) else {}
        except Exception:
            meta = {}
    if str(body.name or "").strip():
        meta["name"] = str(body.name).strip()
    if body.description is not None:
        meta["description"] = str(body.description or "").strip()
    meta["updated_at"] = _now_iso()
    meta["id"] = project_id
    try:
        atomic_write_json(meta_fp, meta)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存 meta 失败：{e}")
    return {"success": True, "meta": meta}


def _safe_project_file_path(project_id: str, file_key: str) -> str:
    files_root = os.path.abspath(_prompt_project_files_root(project_id))
    rel = str(file_key or "").strip().lstrip("/").replace("\\", "/")
    if not rel or ".." in rel.split("/"):
        raise HTTPException(status_code=400, detail="file_key 非法")
    if not rel.lower().endswith(".md"):
        raise HTTPException(status_code=400, detail="仅允许编辑 .md 文件")
    fp = os.path.abspath(os.path.join(files_root, rel))
    if not fp.startswith(files_root + os.sep) and fp != files_root:
        raise HTTPException(status_code=400, detail="file_key 越界")
    return fp


@app.get("/api/prompts/projects/{project_id}/files")
def list_prompt_project_files(project_id: str):
    _ = _prompt_project_dir(project_id)
    data = get_prompt_project(project_id)
    return {"files": data.get("files", [])}


@app.get("/api/prompts/projects/{project_id}/files/{file_key:path}")
def get_prompt_project_file(project_id: str, file_key: str):
    pdir = _prompt_project_dir(project_id)
    if not os.path.isdir(pdir):
        raise HTTPException(status_code=404, detail="工程不存在")
    fp = _safe_project_file_path(project_id, file_key)
    if not os.path.exists(fp):
        # 不存在允许返回空，便于“从空开始编辑”
        return {"file_key": file_key, "content": "", "exists": False}
    try:
        with open(fp, "r", encoding="utf-8") as f:
            content = f.read()
        mtime = os.path.getmtime(fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取文件失败：{e}")
    return {"file_key": file_key, "content": content, "exists": True, "mtime": mtime}


@app.put("/api/prompts/projects/{project_id}/files/{file_key:path}")
def put_prompt_project_file(project_id: str, file_key: str, body: PromptProjectFileUpdateRequest):
    pdir = _prompt_project_dir(project_id)
    if not os.path.isdir(pdir):
        raise HTTPException(status_code=404, detail="工程不存在")
    fp = _safe_project_file_path(project_id, file_key)
    os.makedirs(os.path.dirname(fp), exist_ok=True)
    try:
        content = (body.content or "").replace("\r\n", "\n")
        atomic_write_text(fp, content)
        mtime = os.path.getmtime(fp)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"保存文件失败：{e}")
    # 更新 meta.updated_at
    try:
        _ = update_prompt_project_meta(
            project_id,
            PromptProjectMetaUpdateRequest(name="", description=None),
        )
    except Exception:
        pass
    return {"success": True, "file_key": file_key, "content": content, "mtime": mtime}


@app.get("/api/prompts/agent_mapping")
def get_prompt_agent_mapping():
    return {"mapping": _load_prompt_project_mapping()}


@app.put("/api/prompts/agent_mapping")
def put_prompt_agent_mapping(body: PromptProjectMappingRequest):
    saved = _save_prompt_project_mapping(body.mapping or {})
    return {"success": True, "mapping": saved}


# =========================
# LLM Gateway & Catalog
# =========================

@app.get("/api/llm/gateway-info")
def get_llm_gateway_info():
    """供模型选择器使用的自定义模型目录。"""
    return get_gateway_info_payload()


@app.get("/api/llm/custom-models")
def get_llm_custom_models():
    """读取用户手动添加的模型列表。"""
    return {"success": True, **list_custom_models_payload()}


@app.post("/api/llm/custom-models")
def post_llm_custom_model(body: CustomModelRequest):
    """手动添加自定义模型（写入 config/custom_gateway_models.json）。"""
    try:
        option = add_custom_model(
            model=body.model,
            label=body.label,
            base_url=body.base_url,
            api_key=body.api_key,
            thinking_enabled=body.thinking_enabled,
            reasoning_effort=body.reasoning_effort,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    reset_client_cache()
    return {
        "success": True,
        "model": option,
        "gateway_info": get_gateway_info_payload(),
    }


@app.put("/api/llm/custom-models/{option_id}")
def put_llm_custom_model(option_id: str, body: CustomModelUpdateRequest):
    """修改手动添加的自定义模型（保留 catalog id，更新 API model 名称与展示名）。"""
    try:
        option = update_custom_model(
            option_id,
            model=body.model,
            label=body.label,
            base_url=body.base_url,
            api_key=body.api_key,
            thinking_enabled=body.thinking_enabled,
            reasoning_effort=body.reasoning_effort or None,
            clear_base_url=body.clear_base_url,
            clear_api_key=body.clear_api_key,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    reset_client_cache()
    return {
        "success": True,
        "model": option,
        "gateway_info": get_gateway_info_payload(),
    }


@app.post("/api/llm/custom-models/{option_id}/test")
def post_llm_custom_model_test(option_id: str):
    """使用模型自身配置发送「你好」探测连通性。"""
    try:
        result = test_custom_model(option_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return {"success": True, **result}


@app.delete("/api/llm/custom-models/{option_id}")
def delete_llm_custom_model(option_id: str):
    """删除手动添加的自定义模型。"""
    try:
        removed = remove_custom_model(option_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not removed:
        raise HTTPException(status_code=404, detail="模型不存在")
    bindings = load_agent_model_map()
    if option_id in bindings.values():
        save_agent_model_map({key: value for key, value in bindings.items() if value != option_id})
    reset_client_cache()
    return {
        "success": True,
        "gateway_info": get_gateway_info_payload(),
    }


# =========================
# Agent model mapping
# =========================

@app.get("/api/novels/{novel_name}/llm/agent_models")
def get_novel_llm_agent_models(novel_name: str):
    """兼容旧路径：返回全局 Agent 映射（config/generation_config.json）。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    return {
        "agent_models": load_agent_model_map(novel_dir=None),
        "scope": "global",
    }


@app.put("/api/novels/{novel_name}/llm/agent_models")
def put_novel_llm_agent_models(novel_name: str, body: AgentModelMapRequest):
    """兼容旧路径：写入全局 config/generation_config.json（不再写本书 novel_config）。"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    try:
        saved = save_agent_model_map(body.agent_models or {}, novel_dir=None)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    reset_client_cache()
    return {"success": True, "agent_models": saved, "scope": "global"}


@app.get("/api/novels/{novel_name}/config")
def get_novel_config(novel_name: str):
    """获取小说专属配置"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    return nm.get_novel_config(novel_name)


@app.put("/api/novels/{novel_name}/config")
def update_novel_config(novel_name: str, body: Dict[str, Any]):
    """更新小说专属配置"""
    if not nm.get_novel_info(novel_name):
        raise HTTPException(status_code=404, detail="小说不存在")
    try:
        updated = nm.update_novel_config(novel_name, body)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return {"success": True, "config": updated}


# ── 静态前端托管（打包模式 & 开发模式兼容）────────────────────────────────────
# 必须放在所有 API 路由之后注册，避免通配路由拦截 API
def _mount_frontend():
    from utils.paths import get_resource_path
    frontend_dist = get_resource_path("frontend/dist")
    if not os.path.isdir(frontend_dist):
        return  # 开发时若没有 dist 则跳过（前端单独 vite dev 运行）

    assets_dir = os.path.join(frontend_dist, "assets")
    if os.path.isdir(assets_dir):
        app.mount("/assets", StaticFiles(directory=assets_dir), name="static_assets")

    themes_dir = os.path.join(frontend_dist, "themes")
    if os.path.isdir(themes_dir):
        app.mount("/themes", StaticFiles(directory=themes_dir), name="static_themes")

    @app.get("/", include_in_schema=False)
    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str = ""):
        """非 API 路由返回前端入口。"""
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="接口不存在")
        index = os.path.join(frontend_dist, "index.html")
        # 入口页必须每次重验证；其引用的带哈希静态资源仍可长期缓存。
        # 避免升级后旧 index.html 指向已经被新版本替换的资源而出现白屏。
        return FileResponse(
            index,
            headers={"Cache-Control": "no-cache, must-revalidate"},
        )


_mount_frontend()


if __name__ == "__main__":
    import uvicorn
    # 直接传 app 对象，兼容 PyInstaller 打包环境（字符串方式在打包后不可靠）
    uvicorn.run(app, host="127.0.0.1", port=8000, reload=False)
