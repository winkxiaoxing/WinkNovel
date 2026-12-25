from __future__ import annotations

import json

from typing import Any, Callable, Dict, Optional

from core.deepseek_client import DeepSeekChatClient
from core.llm_registry import get_model_config, load_agent_model_map
from core.llm_user_errors import build_llm_config_message, infer_config_context

WORKFLOW_AGENT_NAMES = frozenset({
    "WorkflowAgent",
    "TransformAgent",
    "JudgeAgent",
    "EditorAgent",
    "CharacterAgent",
    "SceneContextAgent",
})


class DeepSeekRouterClient:
    """
    按 agent_models 映射选择用户配置的模型。
    """

    def __init__(
        self,
        novel_dir: Optional[str] = None,
        agent_map_override: Optional[Dict[str, str]] = None,
        config_context: Optional[str] = None,
    ):
        self.novel_dir = novel_dir
        self.agent_map_override = dict(agent_map_override or {}) if agent_map_override else {}
        self.config_context = config_context or infer_config_context(
            novel_dir=novel_dir,
            agent_map_override=agent_map_override if agent_map_override else None,
        )
        self._client_cache: Dict[str, DeepSeekChatClient] = {}

    def _resolve_agent_model_id(self, agent_name: str) -> str:
        amap = load_agent_model_map(novel_dir=self.novel_dir)
        global_default = str(amap.get("*") or "").strip()
        if global_default:
            return global_default
        if self.agent_map_override:
            override_default = str(self.agent_map_override.get("*") or "").strip()
            if override_default:
                return override_default
            direct = str(self.agent_map_override.get(agent_name) or "").strip()
            if direct:
                return direct
        direct = str(amap.get(agent_name) or "").strip()
        if direct:
            return direct
        # 剧情规划对话复用块纲 Agent 模型，避免单独配置 chapter_plan_brainstorm
        _fallback_keys = {
            "chapter_plan_brainstorm": ("BlockOutlineAgent", "block_outline"),
            "plot_plan_brainstorm": ("BlockOutlineAgent", "block_outline"),
            "WriterAgent": ("writer",),
            "BlockOutlineAgent": ("block_outline",),
            "VolumeOutlineAgent": ("volume_outline",),
            "LogicCheckAgent": ("logic_check", "quality_check"),
            "StateUpdateAgent": ("state_update",),
            "RefineAgent": ("refine",),
            "TraceReviewAgent": ("trace_review", "StateUpdateAgent", "state_update"),
            "TracePatchSuggestAgent": (
                "trace_patch_suggest",
                "TraceReviewAgent",
                "trace_review",
                "StateUpdateAgent",
                "state_update",
            ),
            "EntityEnrichAgent": ("entity_enrich", "StateUpdateAgent", "state_update"),
            "WorkflowAgent": ("TransformAgent", "WriterAgent", "OutlineAgent", "BlockOutlineAgent", "writer"),
            "TransformAgent": ("WorkflowAgent", "WriterAgent", "OutlineAgent", "BlockOutlineAgent", "writer"),
            "JudgeAgent": ("WorkflowAgent", "LogicCheckAgent", "quality_check", "WriterAgent", "OutlineAgent"),
            "EditorAgent": ("WorkflowAgent", "RefineAgent", "WriterAgent", "OutlineAgent"),
            "CharacterAgent": ("WorkflowAgent", "WriterAgent", "OutlineAgent", "BlockOutlineAgent"),
            "SceneContextAgent": ("WorkflowAgent", "OutlineAgent", "BlockOutlineAgent", "WriterAgent"),
        }
        for alt in _fallback_keys.get(agent_name, ()):
            fb = str(amap.get(alt) or "").strip()
            if fb:
                return fb
        if agent_name in WORKFLOW_AGENT_NAMES:
            for alt in ("WorkflowAgent", "WriterAgent", "OutlineAgent", "BlockOutlineAgent", "RefineAgent"):
                fb = str(amap.get(alt) or "").strip()
                if fb:
                    return fb
            for value in amap.values():
                fb = str(value or "").strip()
                if fb:
                    return fb
        return str(amap.get("*") or "").strip()

    def _get_model_config_for_agent(self, agent_name: str) -> tuple[str, Optional[Dict[str, Any]]]:
        model_id = self._resolve_agent_model_id(agent_name)
        if not model_id:
            return "", None
        cfg = get_model_config(model_id)
        if not cfg:
            return model_id, None
        return model_id, cfg

    @staticmethod
    def _is_catalog_model_available(model_id: str) -> bool:
        """运行前检查目录状态，避免把已下线模型的网关 401 误判成 Key 错误。"""
        mid = str(model_id or "").strip()
        if not mid:
            return False
        try:
            from core.gateway_catalog import get_catalog_option

            opt = get_catalog_option(mid)
        except Exception:
            return False
        if not isinstance(opt, dict):
            return False
        return str(opt.get("status") or "active").strip().lower() == "active"

    def _log_agent_model_selection(
        self,
        agent_name: str,
        client: DeepSeekChatClient,
        cfg: Optional[Dict[str, Any]],
        source: str,
    ) -> None:
        try:
            payload = {
                "type": "agent_model_selection",
                "agent_name": agent_name,
                "model_id": str((cfg or {}).get("id") or ""),
                "resolved_model": str(getattr(client, "model", "") or ""),
                "label": str((cfg or {}).get("label") or ""),
                "provider": str((cfg or {}).get("provider") or ""),
                "model_series": str(getattr(client, "model_series", "") or ((cfg or {}).get("model_series") or "")),
                "source": source,
                "novel_dir": self.novel_dir,
            }
            print("[AGENT MODEL] " + json.dumps(payload, ensure_ascii=False))
        except Exception as e:
            print(f"[AGENT MODEL] log failed: {e}")

    def _create_client_from_config(self, cfg: Dict[str, Any], agent_name: str) -> DeepSeekChatClient:
        cache_key = str(cfg.get("id") or "")
        if cache_key in self._client_cache:
            client = self._client_cache[cache_key]
            self._log_agent_model_selection(agent_name, client, cfg, "gateway_catalog")
            return client
        try:
            c = DeepSeekChatClient(novel_dir=self.novel_dir, config=cfg)
        except ValueError as e:
            if "API Key" in str(e):
                raise ValueError(
                    build_llm_config_message(
                        "no_api_key",
                        context=self.config_context,
                        agent_name=agent_name,
                        model_id=cache_key,
                    )
                ) from e
            raise
        self._client_cache[cache_key] = c
        self._log_agent_model_selection(agent_name, c, cfg, "gateway_catalog")
        return c

    def _get_client_for_agent(self, agent_name: str) -> DeepSeekChatClient:
        model_id, cfg = self._get_model_config_for_agent(agent_name)

        if model_id and not self._is_catalog_model_available(model_id):
            raise ValueError(
                build_llm_config_message(
                    "invalid_model",
                    context=self.config_context,
                    agent_name=agent_name,
                    model_id=model_id,
                )
            )

        if not model_id:
            raise ValueError(
                build_llm_config_message(
                    "no_agent",
                    context=self.config_context,
                    agent_name=agent_name,
                )
            )

        if not cfg:
            raise ValueError(
                build_llm_config_message(
                    "no_api_key",
                    context=self.config_context,
                    agent_name=agent_name,
                    model_id=model_id,
                )
            )

        return self._create_client_from_config(cfg, agent_name)

    def call_agent_stream(
        self,
        agent_name: str,
        payload: Dict[str, Any],
        on_delta: Optional[Callable[[str], None]] = None,
    ) -> str:
        cli = self._get_client_for_agent(agent_name)
        return cli.call_agent_stream(agent_name, payload, on_delta=on_delta)

    def call_agent_stream_with_overrides(
        self,
        agent_name: str,
        payload: Dict[str, Any],
        on_delta: Optional[Callable[[str], None]] = None,
        overrides: Optional[Dict[str, Any]] = None,
    ) -> str:
        overrides = dict(overrides or {})
        mo = str(overrides.get("model_override") or overrides.get("model_id") or "").strip()
        model_id = ""
        cfg: Optional[Dict[str, Any]] = None
        if mo:
            if not self._is_catalog_model_available(mo):
                raise ValueError(
                    build_llm_config_message(
                        "invalid_model",
                        context=self.config_context,
                        agent_name=agent_name,
                        model_id=mo,
                    )
                )
            alt = get_model_config(mo)
            if not alt:
                raise ValueError(
                    build_llm_config_message(
                        "no_api_key",
                        context=self.config_context,
                        agent_name=agent_name,
                        model_id=mo,
                    )
                )
            model_id = mo
            cfg = dict(alt)
        else:
            model_id, cfg = self._get_model_config_for_agent(agent_name)
        if model_id and not self._is_catalog_model_available(model_id):
            raise ValueError(
                build_llm_config_message(
                    "invalid_model",
                    context=self.config_context,
                    agent_name=agent_name,
                    model_id=model_id,
                )
            )
        if not model_id:
            raise ValueError(
                build_llm_config_message(
                    "no_agent",
                    context=self.config_context,
                    agent_name=agent_name,
                )
            )
        if not cfg:
            raise ValueError(
                build_llm_config_message(
                    "no_api_key",
                    context=self.config_context,
                    agent_name=agent_name,
                    model_id=model_id,
                )
            )
        cfg = dict(cfg or {})
        if overrides.get("temperature") is not None:
            try:
                cfg["temperature"] = float(overrides["temperature"])
            except Exception:
                pass
        if overrides.get("max_tokens") is not None:
            try:
                cfg["max_tokens"] = int(overrides["max_tokens"])
            except Exception:
                pass
        cli = DeepSeekChatClient(novel_dir=self.novel_dir, config=cfg)
        return cli.call_agent_stream(agent_name, payload, on_delta=on_delta)

    def iter_stream_text_parts(self, messages: list, agent_name: str = "LogicCheckAgent"):
        """与 DeepSeekChatClient 对齐，供 logic_check 等流式消费。"""
        cli = self._get_client_for_agent(agent_name)
        if not hasattr(cli, "iter_stream_text_parts"):
            return
        yield from cli.iter_stream_text_parts(messages)
