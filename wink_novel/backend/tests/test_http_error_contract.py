import asyncio
import errno
import json

from fastapi import HTTPException, Request
from backend.main import (
    _http_error_metadata,
    _local_storage_error_detail,
    _sse_payload,
    http_error_handler,
)
from utils.atomic_io import JsonDataCorruptionError


def test_model_error_has_stable_code_and_recovery_action():
    result = _http_error_metadata(
        "正文写作 Agent 调用未启动：绑定模型当前不可用（绑定模型 ID：demo）",
        400,
        "req-model",
    )

    assert result == {
        "code": "model_unavailable",
        "message": "正文写作 Agent 调用未启动：绑定模型当前不可用（绑定模型 ID：demo）",
        "user_action": "open_ai_config",
        "action_message": "",
        "retryable": False,
        "request_id": "req-model",
    }


def test_server_error_is_retryable_without_exposing_implementation_details():
    result = _http_error_metadata("服务暂时无法完成操作，请稍后重试", 500, "req-server")

    assert result["code"] == "server_error"
    assert result["retryable"] is True
    assert result["user_action"] == "retry"
    assert result["request_id"] == "req-server"


def test_chinese_invalid_key_message_has_credentials_error_contract():
    result = _http_error_metadata("API Key 无效或已过期，请检查后重新测试", 400, "req-key")

    assert result["code"] == "llm_credentials_rejected"
    assert result["user_action"] == "open_ai_config"
    assert result["retryable"] is False


def _decode_sse(payload):
    assert payload.startswith("data: ")
    return json.loads(payload[6:].strip())


def test_sse_error_gets_stable_recovery_metadata_without_losing_existing_fields():
    result = _decode_sse(_sse_payload({
        "type": "error",
        "step": "busy",
        "message": "已有生成任务在执行，请稍后再试",
    }))

    assert result["type"] == "error"
    assert result["step"] == "busy"
    assert result["code"] == "operation_busy"
    assert result["can_retry"] is True
    assert result["retryable"] is True
    assert result["user_action"] == "retry"
    assert result["request_id"].startswith("sse-")


def test_sse_error_sanitizes_technical_exception_text():
    result = _decode_sse(_sse_payload({
        "type": "error",
        "message": "Traceback in /home/demo/private.py: OSError",
    }))

    assert result["message"] == "服务暂时无法完成操作，请稍后重试"
    assert "/home/demo" not in result["message"]


def test_local_storage_errors_have_specific_recovery_guidance():
    corrupted = _local_storage_error_detail(JsonDataCorruptionError("broken"))
    disk_full = _local_storage_error_detail(OSError(errno.ENOSPC, "full"))
    wrapped_disk_full = _local_storage_error_detail(
        "保存文件失败：[Errno 28] No space left on device"
    )
    windows_disk_full = _local_storage_error_detail(
        "保存文件失败：[WinError 112] There is not enough space on the disk"
    )
    read_only = _local_storage_error_detail(OSError(errno.EROFS, "read-only"))

    assert corrupted["code"] == "local_data_corrupt"
    assert corrupted["retryable"] is False
    assert disk_full["code"] == "workspace_disk_full"
    assert disk_full["retryable"] is True
    assert wrapped_disk_full["code"] == "workspace_disk_full"
    assert windows_disk_full["code"] == "workspace_disk_full"
    assert read_only["code"] == "workspace_not_writable"


def test_wrapped_disk_full_http_error_keeps_specific_contract():
    request = Request({"type": "http"})
    response = asyncio.run(http_error_handler(
        request,
        HTTPException(
            status_code=500,
            detail="保存文件失败：[Errno 28] No space left on device",
        ),
    ))
    body = json.loads(response.body)

    assert response.status_code == 507
    assert body["error"]["code"] == "workspace_disk_full"
    assert body["error"]["retryable"] is True
    assert body["error"]["action_message"] == "请释放磁盘空间后重试"
