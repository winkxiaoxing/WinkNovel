from unittest.mock import patch

import pytest

from core.deepseek_router import DeepSeekRouterClient


def test_maintenance_model_is_rejected_before_creating_client():
    router = DeepSeekRouterClient(config_context="novel")
    config = {
        "id": "deepseek-v3.2",
        "model": "deepseek-v3.2",
        "api_key": "test-only",
        "base_url": "https://example.invalid/v1",
    }

    with (
        patch.object(router, "_resolve_agent_model_id", return_value="deepseek-v3.2"),
        patch("core.deepseek_router.get_model_config", return_value=config),
        patch(
            "core.gateway_catalog.get_catalog_option",
            return_value={"id": "deepseek-v3.2", "status": "maintenance"},
        ),
        patch.object(router, "_create_client_from_config") as create_client,
    ):
        with pytest.raises(ValueError) as caught:
            router._get_client_for_agent("WriterAgent")

    message = str(caught.value)
    assert "绑定模型当前不可用" in message
    assert "deepseek-v3.2" in message
    assert "API Key" not in message
    create_client.assert_not_called()


def test_active_model_with_missing_credentials_reports_api_configuration():
    router = DeepSeekRouterClient(config_context="novel")

    with (
        patch.object(router, "_resolve_agent_model_id", return_value="active-model"),
        patch("core.deepseek_router.get_model_config", return_value=None),
        patch(
            "core.gateway_catalog.get_catalog_option",
            return_value={"id": "active-model", "status": "active"},
        ),
    ):
        with pytest.raises(ValueError) as caught:
            router._get_client_for_agent("WriterAgent")

    message = str(caught.value)
    assert "未配置 API Key" in message
    assert "模型无效" not in message
