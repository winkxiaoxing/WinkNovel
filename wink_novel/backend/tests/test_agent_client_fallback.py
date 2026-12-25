from unittest.mock import patch

import pytest

from core import agent_client
from core.coze_client import MockCozeClient


def setup_function():
    agent_client.reset_client_cache()


def teardown_function():
    agent_client.reset_client_cache()


def test_production_does_not_silently_fall_back_to_mock():
    with (
        patch.dict("os.environ", {}, clear=True),
        patch("core.deepseek_router.DeepSeekRouterClient", side_effect=ValueError("bad config")),
    ):
        with pytest.raises(RuntimeError) as caught:
            agent_client.get_client()

    assert "未启动模型调用" in str(caught.value)


def test_mock_fallback_requires_explicit_test_flag():
    with (
        patch.dict("os.environ", {"WINKNOVEL_ALLOW_MOCK_LLM": "1"}, clear=True),
        patch("core.deepseek_router.DeepSeekRouterClient", side_effect=ValueError("bad config")),
    ):
        client = agent_client.get_client()

    assert isinstance(client, MockCozeClient)
