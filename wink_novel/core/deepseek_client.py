"""
DeepSeek Chat API（OpenAI SDK 兼容）。system 来自 agent_prompt，user 为注入 Markdown。
"""

from __future__ import annotations

import json
import os
import time
from typing import Any, Callable, Dict, Optional

from utils.agent_trace import append_agent_trace
from backend.novel_manager import WORKSPACE_ROOT
from core.llm_agent_messages import resolve_agent_messages
from core.llm_user_errors import empty_llm_response_message
from core.llm_registry import (
    MODEL_SERIES_DEFAULT,
    MODEL_SERIES_OPENAI_COMPAT,
    MODEL_SERIES_OPENAI_GPT5,
    REASONING_EFFORT_OPTIONS,
    finalize_llm_model_row,
    is_deepseek_model,
    model_omit_temperature,
    model_series_uses_max_completion_tokens,
    supports_thinking,
)

try:
    from openai import OpenAI
except ImportError as e:  # pragma: no cover
    OpenAI = None  # type: ignore
    _IMPORT_ERROR = e
else:
    _IMPORT_ERROR = None


class StreamAborted(Exception):
    """on_delta / 业务侧请求立刻中止流式接收时抛出。"""


def _deepseek_config_path() -> str:
    """已废弃：保留符号避免旧代码 import 失败。"""
    from utils.paths import get_writable_config
    return get_writable_config("config/deepseek_config.json")


class DeepSeekChatClient:
    """与 CozeClient 对齐的最小接口：call_agent_stream(agent_name, payload) -> 助手纯文本。"""

    def __init__(self, novel_dir: Optional[str] = None, config: Optional[Dict[str, Any]] = None):
        if OpenAI is None:
            raise ImportError(
                "请安装 openai 包: pip install openai\n"
                f"原始错误: {_IMPORT_ERROR}"
            )
        if not isinstance(config, dict):
            raise ValueError(
                "未配置模型：请在「AI 配置」中添加自定义模型并绑定到对应 Agent。"
            )
        self.novel_dir = novel_dir
        self.config = dict(config)
        self.api_key = str(self.config.get("api_key") or "").strip()
        if not self.api_key:
            raise ValueError(
                "未配置 API Key：请在「AI 配置」中填写模型的 API Key，"
                "并确保对应 Agent 已绑定有效模型。"
            )
        self.base_url = str(self.config.get("base_url") or "").strip().rstrip("/")
        if not self.base_url:
            raise ValueError("未配置模型 API 地址")
        self.model = str(self.config.get("model") or "deepseek-chat")
        self.timeout = float(self.config.get("timeout", 300))
        self.max_retries = int(self.config.get("max_retries", 3))
        # 默认 true：与 Coze 侧始终发 stream 请求一致；仍聚合成整段字符串再返回给解析器
        self.stream = bool(self.config.get("stream", True))
        # 单次回复最大生成 token（防止大纲等长 JSON 被截断）；见 config/deepseek_config.json
        self.max_tokens: Optional[int] = self._parse_optional_int(self.config.get("max_tokens"))
        _fin = finalize_llm_model_row(dict(self.config))
        self.model_series: str = str(_fin.get("model_series") or MODEL_SERIES_DEFAULT)
        self.use_max_completion_tokens: bool = model_series_uses_max_completion_tokens(self.model_series)
        self.temperature: Optional[float] = self._parse_optional_float(self.config.get("temperature"))
        if self.config.get("supports_temperature") is False or model_omit_temperature(
            self.model, {"id": self.config.get("id"), "model": self.model}
        ):
            self.temperature = None
        self.thinking: Dict[str, Any] = self._normalize_thinking_config(self.config.get("thinking"))
        if self.thinking.get("enabled"):
            self.temperature = None
        self._client = OpenAI(api_key=self.api_key, base_url=self.base_url)

    @staticmethod
    def _parse_optional_int(value: Any) -> Optional[int]:
        if value is None or value == "":
            return None
        try:
            n = int(value)
            return n if n > 0 else None
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _parse_optional_float(value: Any) -> Optional[float]:
        if value is None or value == "":
            return None
        try:
            n = float(value)
            return n if 0.0 <= n <= 2.0 else None
        except (TypeError, ValueError):
            return None

    def _normalize_thinking_config(self, thinking: Any) -> Dict[str, Any]:
        cfg = thinking if isinstance(thinking, dict) else {}
        effort = str(cfg.get("reasoning_effort", "high") or "high").strip().lower()
        if effort not in REASONING_EFFORT_OPTIONS:
            effort = "high"
        enabled = bool(cfg.get("enabled", False))
        if enabled and not supports_thinking(self.model_series, self.model):
            enabled = False
        return {
            "enabled": enabled,
            "reasoning_effort": effort,
            "supported": supports_thinking(self.model_series, self.model),
        }

    def _thinking_request_kwargs(self) -> Dict[str, Any]:
        # DeepSeek V4 默认开启 thinking；catalog 未选「思考」时必须显式 disabled，
        # 否则仍会生成 reasoning_content（拖慢首字、多计费）。
        if self.model_series == MODEL_SERIES_OPENAI_COMPAT and is_deepseek_model(self.model):
            if not self.thinking.get("supported"):
                return {}
            if self.thinking.get("enabled"):
                effort = self.thinking.get("reasoning_effort", "high")
                return {
                    "reasoning_effort": effort,
                    "extra_body": {
                        "thinking": {"type": "enabled"},
                    },
                }
            return {
                "extra_body": {
                    "thinking": {"type": "disabled"},
                },
            }

        if not self.thinking.get("enabled"):
            return {}
        if not self.thinking.get("supported"):
            return {}

        # GPT-5 系列沿用直接 thinking 参数
        if self.model_series == MODEL_SERIES_OPENAI_GPT5:
            return {
                "thinking": {
                    "type": "enabled",
                }
            }

        return {}

    def _resolve_api_key(self) -> str:
        return str(self.config.get("api_key") or "").strip()

    def _token_limit_kwargs(self) -> Dict[str, Any]:
        """OpenAI 兼容 Chat Completions：仅 openai_gpt5 用 max_completion_tokens，其余系列用 max_tokens。"""
        if self.max_tokens is None:
            return {}
        if self.use_max_completion_tokens:
            return {"max_completion_tokens": self.max_tokens}
        return {"max_tokens": self.max_tokens}

    @staticmethod
    def _payload_to_user_text(payload: Dict[str, Any]) -> str:
        if not isinstance(payload, dict):
            return str(payload)
        injected = payload.get("注入文档内容")
        if isinstance(injected, str) and injected.strip():
            return injected.strip()
        return json.dumps(payload, ensure_ascii=False)

    @staticmethod
    def _finalize_agent_text(content: str, reasoning: str) -> str:
        """优先 content；思考型模型有时只在 reasoning 通道返回正文。"""
        text = (content or "").strip()
        if text:
            return text
        return (reasoning or "").strip()

    def call_agent_stream(
        self,
        agent_name: str,
        payload: Dict[str, Any],
        on_delta: Optional[Callable[[str], None]] = None,
    ) -> str:
        user_data = self._payload_to_user_text(payload)
        t0 = time.time()
        agent_key_map = {
            "OutlineAgent": "outline",
            "VolumeOutlineAgent": "volume_outline",
            "BlockOutlineAgent": "block_outline",
            "WriterAgent": "writer",
            "LogicCheckAgent": "quality_check",
            "StateUpdateAgent": "state_update",
            "RefineAgent": "refine",
        }

        messages = resolve_agent_messages(
            agent_name,
            payload,
            novel_dir=self.novel_dir,
            user_data_fallback=user_data,
        )

        trace_agent = agent_key_map.get(agent_name)
        novel_name = str((payload or {}).get("novel_name") or "")
        chap = (payload or {}).get("chapter_number")
        try:
            chapter_number = int(chap) if chap is not None and str(chap).strip() != "" else None
        except Exception:
            chapter_number = None

        last_err: Optional[BaseException] = None
        for attempt in range(self.max_retries):
            try:
                if self.stream:
                    out = self._complete_stream(messages, on_delta=on_delta)
                else:
                    out = self._complete_sync(messages)
                if trace_agent:
                    try:
                        append_agent_trace(
                            WORKSPACE_ROOT,
                            agent=trace_agent,
                            kind="llm_call",
                            novel_name=novel_name,
                            chapter_number=chapter_number,
                            request={"agent_name": agent_name, "payload": payload, "messages": messages},
                            response={"text": out},
                            status="success",
                            duration_ms=(time.time() - t0) * 1000,
                            extra_meta={
                                "model": self.model,
                                "timeout": self.timeout,
                                "max_tokens": self.max_tokens,
                                "model_series": self.model_series,
                                "use_max_completion_tokens": self.use_max_completion_tokens,
                                "temperature": self.temperature,
                                "stream": bool(self.stream),
                            },
                        )
                    except Exception:
                        pass
                if not out:
                    label = agent_name or "Agent"
                    raise ValueError(empty_llm_response_message(context_label=label))
                return out
            except Exception as e:
                last_err = e
                if trace_agent and attempt >= self.max_retries - 1:
                    try:
                        append_agent_trace(
                            WORKSPACE_ROOT,
                            agent=trace_agent,
                            kind="llm_call",
                            novel_name=novel_name,
                            chapter_number=chapter_number,
                            request={"agent_name": agent_name, "payload": payload, "messages": messages},
                            response=None,
                            status="error",
                            duration_ms=(time.time() - t0) * 1000,
                            error=str(e),
                            extra_meta={
                                "model": self.model,
                                "timeout": self.timeout,
                                "max_tokens": self.max_tokens,
                                "model_series": self.model_series,
                                "use_max_completion_tokens": self.use_max_completion_tokens,
                                "temperature": self.temperature,
                                "stream": bool(self.stream),
                            },
                        )
                    except Exception:
                        pass
                if attempt < self.max_retries - 1:
                    time.sleep(2**attempt)
                    continue
                raise
        raise RuntimeError(str(last_err))

    def _debug_request_payload(self, mode: str, kwargs: Dict[str, Any]) -> None:
        try:
            safe_messages = []
            for msg in kwargs.get("messages") or []:
                if not isinstance(msg, dict):
                    safe_messages.append(msg)
                    continue
                content = msg.get("content")
                if isinstance(content, str) and len(content) > 800:
                    content = content[:800] + "\n...[truncated]"
                safe_messages.append({
                    "role": msg.get("role"),
                    "content": content,
                })

            payload = {
                "type": "llm_request",
                "client": self.__class__.__name__,
                "mode": mode,
                "model_series": self.model_series,
                "model": kwargs.get("model"),
                "stream": kwargs.get("stream"),
                "timeout": kwargs.get("timeout"),
                "max_tokens": kwargs.get("max_tokens"),
                "max_completion_tokens": kwargs.get("max_completion_tokens"),
                "temperature": kwargs.get("temperature"),
                "thinking": kwargs.get("thinking"),
                "reasoning_effort": kwargs.get("reasoning_effort"),
                "extra_body": kwargs.get("extra_body"),
                "message_count": len(kwargs.get("messages") or []),
                "messages": safe_messages,
            }
            # print("[LLM REQUEST] " + json.dumps(payload, ensure_ascii=False, indent=2))
        except Exception as e:
            print(f"[LLM REQUEST] debug print failed: {e}")

    def build_stream_request_kwargs(self, messages: list) -> Dict[str, Any]:
        kwargs: Dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": True,
            "timeout": self.timeout,
        }
        kwargs.update(self._token_limit_kwargs())
        kwargs.update(self._thinking_request_kwargs())
        if self.temperature is not None and not self.thinking.get("enabled"):
            kwargs["temperature"] = self.temperature
        return kwargs

    @staticmethod
    def extract_chunk_text_parts(chunk: Any) -> Dict[str, str]:
        content_parts: list[str] = []
        reasoning_parts: list[str] = []
        try:
            choices = getattr(chunk, "choices", None) or []
            delta = choices[0].delta if choices else None
        except Exception:
            delta = None

        def _collect_text(value: Any, bucket: list[str]) -> None:
            if value is None:
                return
            if isinstance(value, str):
                if value:
                    bucket.append(value)
                return
            if isinstance(value, list):
                for item in value:
                    _collect_text(item, bucket)
                return
            if isinstance(value, dict):
                text = value.get("text") or value.get("content") or value.get("value")
                if isinstance(text, str) and text:
                    bucket.append(text)
                return
            text = getattr(value, "text", None) or getattr(value, "content", None) or getattr(value, "value", None)
            if isinstance(text, str) and text:
                bucket.append(text)

        if delta is not None:
            _collect_text(getattr(delta, "content", None), content_parts)
            _collect_text(getattr(delta, "reasoning_content", None), reasoning_parts)
            _collect_text(getattr(delta, "reasoning", None), reasoning_parts)

        return {
            "content": "".join(content_parts),
            "reasoning": "".join(reasoning_parts),
        }

    def iter_stream_text_parts(self, messages: list):
        kwargs = self.build_stream_request_kwargs(messages)
        self._debug_request_payload("stream", kwargs)
        stream = self._client.chat.completions.create(**kwargs)
        try:
            for chunk in stream:
                parts = self.extract_chunk_text_parts(chunk)
                if parts["content"] or parts["reasoning"]:
                    yield parts
        finally:
            closer = getattr(stream, "close", None)
            if callable(closer):
                try:
                    closer()
                except Exception:
                    pass

    def _complete_sync(self, messages: list) -> str:
        kwargs: Dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": False,
            "timeout": self.timeout,
        }
        kwargs.update(self._token_limit_kwargs())
        kwargs.update(self._thinking_request_kwargs())
        if self.temperature is not None and not self.thinking.get("enabled"):
            kwargs["temperature"] = self.temperature
        self._debug_request_payload("sync", kwargs)
        resp = self._client.chat.completions.create(**kwargs)
        if not resp.choices:
            return ""
        msg = resp.choices[0].message
        content = getattr(msg, "content", None) or ""
        reasoning = (
            getattr(msg, "reasoning_content", None)
            or getattr(msg, "reasoning", None)
            or ""
        )
        return self._finalize_agent_text(str(content), str(reasoning))

    def _complete_stream(self, messages: list, on_delta: Optional[Callable[[str], None]] = None) -> str:
        content_parts: list[str] = []
        reasoning_parts: list[str] = []
        aborted = False
        try:
            for piece in self.iter_stream_text_parts(messages):
                ch = piece.get("content") or ""
                rs = piece.get("reasoning") or ""
                if ch:
                    content_parts.append(ch)
                    if on_delta:
                        try:
                            on_delta(ch)
                        except StreamAborted:
                            aborted = True
                            break
                        except Exception:
                            pass
                if rs:
                    reasoning_parts.append(rs)
        except StreamAborted:
            aborted = True
        text = self._finalize_agent_text("".join(content_parts), "".join(reasoning_parts)).strip()
        if aborted and not text:
            return ""
        return text
