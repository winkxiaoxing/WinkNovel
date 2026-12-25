"""
统一创建小说工作流使用的「大模型客户端」：用户配置的 OpenAI 兼容服务。
"""

from __future__ import annotations

import os
from typing import Any, Optional

from core.coze_client import MockCozeClient

_client: Optional[Any] = None
_cached_novel_dir: Optional[str] = None


def _mock_llm_explicitly_enabled() -> bool:
    return str(os.environ.get("WINKNOVEL_ALLOW_MOCK_LLM") or "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def get_client(novel_dir: Optional[str] = None) -> Any:
    """
    返回具备 call_agent_stream(agent_name, payload) -> str 的客户端。
    所有 LLM 调用统一经自定义模型路由。
    """
    global _client, _cached_novel_dir
    if _client is not None and novel_dir == _cached_novel_dir:
        return _client

    try:
        from core.deepseek_router import DeepSeekRouterClient
        from core.llm_registry import (
            build_continue_agent_override,
            is_continue_novel_dir,
            load_continue_agent_models,
        )

        agent_map_override = None
        if novel_dir and is_continue_novel_dir(novel_dir):
            override = build_continue_agent_override(
                load_continue_agent_models(novel_dir),
                novel_dir,
            )
            if override:
                agent_map_override = override
        _client = DeepSeekRouterClient(
            novel_dir=novel_dir,
            agent_map_override=agent_map_override,
            config_context=(
                "continue"
                if (novel_dir and is_continue_novel_dir(novel_dir))
                else ("novel" if novel_dir else "global")
            ),
        )
        _cached_novel_dir = novel_dir
        print("🤖 LLM 提供方: 自定义 OpenAI 兼容 API")
        return _client
    except Exception as e:
        if _mock_llm_explicitly_enabled():
            print(f"⚠️ 网关客户端初始化失败，测试模式回退 Mock: {e}")
            _client = MockCozeClient()
            _cached_novel_dir = novel_dir
            return _client
        print(f"❌ 网关客户端初始化失败，已阻止静默 Mock 降级: {e}")
        raise RuntimeError(
            "AI 客户端初始化失败，未启动模型调用。"
            "请检查顶部「AI 配置」中的模型与接入设置后重试。"
        ) from e


def reset_client_cache() -> None:
    global _client, _cached_novel_dir
    _client = None
    _cached_novel_dir = None
