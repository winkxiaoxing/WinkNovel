from __future__ import annotations

import json
import os
import secrets
import threading
from typing import Any, Callable, Dict, List, Optional

# 与前端「模型系列」下拉一致：除 openai_gpt5 外均走 max_tokens（OpenAI 兼容 Chat Completions）
MODEL_SERIES_OPENAI_COMPAT = "openai_compat"
MODEL_SERIES_OPENAI_GPT5 = "openai_gpt5"
MODEL_SERIES_GOOGLE_GEMINI = "google_gemini"
MODEL_SERIES_ANTHROPIC_CLAUDE = "anthropic_claude"
MODEL_SERIES_ZHIPU_GLM = "zhipu_glm"
MODEL_SERIES_DEFAULT = MODEL_SERIES_OPENAI_COMPAT

# 支持思考模式的模型系列（GPT-5 系列天然支持）
THINKING_SUPPORTED_SERIES = frozenset({MODEL_SERIES_OPENAI_GPT5})

# 支持思考模式的 DeepSeek 模型关键词
DEEPSEEK_MODEL_KEYWORDS = ("deepseek", "ds-")

# 思考模式支持的推理强度选项
REASONING_EFFORT_OPTIONS = ["high", "max"]


def is_deepseek_model(model: str) -> bool:
    """判断是否为 DeepSeek 系列模型（支持思考模式）"""
    if not model:
        return False
    model_lower = str(model).strip().lower()
    return any(kw in model_lower for kw in DEEPSEEK_MODEL_KEYWORDS)


def normalize_reasoning_effort(value: Any) -> str:
    effort = str(value or "high").strip().lower()
    return effort if effort in REASONING_EFFORT_OPTIONS else "high"


def supports_thinking(model_series: str, model: str) -> bool:
    """判断模型是否支持思考模式"""
    s = normalize_model_series(model_series)
    # openai_gpt5 系列天然支持
    if s == MODEL_SERIES_OPENAI_GPT5:
        return True
    # openai_compat 系列需要检查是否为 DeepSeek 模型
    if s == MODEL_SERIES_OPENAI_COMPAT and is_deepseek_model(model):
        return True
    return False

MODEL_SERIES_CHOICES = frozenset(
    {
        MODEL_SERIES_OPENAI_COMPAT,
        MODEL_SERIES_OPENAI_GPT5,
        MODEL_SERIES_GOOGLE_GEMINI,
        MODEL_SERIES_ANTHROPIC_CLAUDE,
        MODEL_SERIES_ZHIPU_GLM,
    }
)


def normalize_model_series(value: Any) -> str:
    s = str(value or "").strip().lower()
    return s if s in MODEL_SERIES_CHOICES else MODEL_SERIES_DEFAULT


def model_series_uses_max_completion_tokens(series: str) -> bool:
    return normalize_model_series(series) == MODEL_SERIES_OPENAI_GPT5


# 不支持 temperature 参数的模型（请求体中不应携带该字段）
TEMPERATURE_OMIT_MODEL_IDS = frozenset(
    {
        "claude-opus-4-8",
    }
)


def model_omit_temperature(model: str, catalog_opt: Optional[Dict[str, Any]] = None) -> bool:
    """判断 Chat Completions 请求是否应省略 temperature。"""
    opt = catalog_opt if isinstance(catalog_opt, dict) else {}
    if opt.get("supports_temperature") is False or opt.get("omit_temperature") is True:
        return True
    mid = str(opt.get("id") or "").strip().lower()
    m = str(model or "").strip().lower()
    return mid in TEMPERATURE_OMIT_MODEL_IDS or m in TEMPERATURE_OMIT_MODEL_IDS


def resolve_catalog_temperature(catalog_opt: Dict[str, Any]) -> Optional[float]:
    """
    从 catalog option 解析 temperature。
    返回 None 表示请求中不携带 temperature（上游已废弃或不适用）。
    """
    opt = catalog_opt if isinstance(catalog_opt, dict) else {}
    thinking = opt.get("thinking") if isinstance(opt.get("thinking"), dict) else {}
    if thinking.get("enabled"):
        return None
    model = str(opt.get("model") or opt.get("id") or "").strip()
    if model_omit_temperature(model, opt):
        return None
    if "temperature" in opt:
        raw = opt.get("temperature")
        if raw is None or raw == "":
            return None
        try:
            n = float(raw)
            return n if 0.0 <= n <= 2.0 else None
        except (TypeError, ValueError):
            return None
    return 0.85


def finalize_llm_model_row(row: Dict[str, Any]) -> Dict[str, Any]:
    """写入/返回前统一 model_series，并去掉已废弃的 use_max_completion_tokens。"""
    r = dict(row)
    s = str(r.get("model_series") or "").strip().lower()
    if s in MODEL_SERIES_CHOICES:
        series = s
    elif bool(r.get("use_max_completion_tokens", False)):
        series = MODEL_SERIES_OPENAI_GPT5
    else:
        series = MODEL_SERIES_DEFAULT
    r["model_series"] = series
    r.pop("use_max_completion_tokens", None)
    return r


def _generation_config_path() -> str:
    from utils.paths import get_writable_config
    return get_writable_config("config/generation_config.json")


_GENERATION_CONFIG_LOCK = threading.RLock()


def _atomic_write_json(path: str, data: Dict[str, Any]) -> None:
    """同目录临时文件 + replace，避免写一半崩溃留下半截 JSON。"""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    temp_path = f"{path}.{os.getpid()}.{secrets.token_hex(4)}.tmp"
    try:
        with open(temp_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp_path, path)
    finally:
        try:
            if os.path.exists(temp_path):
                os.remove(temp_path)
        except OSError:
            pass


def mutate_generation_config(mutator: Callable[[Dict[str, Any]], None]) -> Dict[str, Any]:
    """线程安全地读写 config/generation_config.json（读-改-写）。

    供 Agent 模型和生成设置等入口共用，降低并发保存互相覆盖字段的风险。
    """
    with _GENERATION_CONFIG_LOCK:
        fp = _generation_config_path()
        cfg = _read_json_cfg(fp)
        if not isinstance(cfg, dict):
            cfg = {}
        mutator(cfg)
        _atomic_write_json(fp, cfg)
        return cfg


def _novel_config_path_from_dir(novel_dir: str) -> str:
    return os.path.normpath(os.path.join(str(novel_dir), "_novelState", "novel_config.json"))


def _is_external_refine_dir(novel_dir: Optional[str]) -> bool:
    """外书润色项目（润色工作室创建，meta.json source=external_refine）。"""
    if not novel_dir:
        return False
    fp = os.path.normpath(os.path.join(str(novel_dir), "meta.json"))
    if not os.path.isfile(fp):
        return False
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        return isinstance(data, dict) and data.get("source") == "external_refine"
    except Exception:
        return False


def is_gateway_catalog_model_id(model_id: str) -> bool:
    """校验模型是否存在于自定义模型目录。"""
    from core.custom_gateway.models import is_custom_model_id

    return is_custom_model_id(model_id)


def validate_agent_model_bindings(agent_models: Dict[str, str]) -> Dict[str, str]:
    """校验 agent->model_id 映射，拒绝非 catalog 模型（含旧版 model_xxx）。"""
    clean: Dict[str, str] = {}
    for k, v in (agent_models or {}).items():
        kk = str(k or "").strip()
        vv = str(v or "").strip()
        if not kk or not vv:
            continue
        if not is_gateway_catalog_model_id(vv):
            raise ValueError(
                f"Agent「{kk}」绑定的模型「{vv}」无效。"
                "请在「AI 配置」中选择有效模型。"
            )
        clean[kk] = vv
    return clean


def novel_llm_for_response(llm: Dict[str, Any]) -> Dict[str, Any]:
    """读取/返回 novel_config 的 llm 节：不含 agent_models（统一走全局 generation_config）。"""
    src = llm if isinstance(llm, dict) else {}
    return {
        "provider": str(src.get("provider") or "deepseek").strip() or "deepseek",
        "agent_models": {},
    }


def sanitize_novel_llm_section(llm: Dict[str, Any]) -> Dict[str, Any]:
    """写入 novel_config 前清理 llm 节：仅保留 provider。

    Agent→模型映射只存在全局 config/generation_config.json，不再写入本书。
    """
    return {"provider": "deepseek"}


def validate_continue_agent_model_bindings(raw: Dict[str, str]) -> Dict[str, str]:
    """校验续写 continue_agent_models，仅允许 catalog option id。"""
    normalized = normalize_continue_agent_models(raw)
    prep = str(normalized.get("continue_prepare") or "").strip()
    if prep and not is_gateway_catalog_model_id(prep):
        raise ValueError(
            f"续写准备阶段模型「{prep}」无效。"
            "请在「AI 配置」中选择有效模型。"
        )
    return normalized


def _read_json_cfg(fp: str) -> Dict[str, Any]:
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _agent_models_from_cfg(cfg: Dict[str, Any]) -> Dict[str, str]:
    llm = cfg.get("llm") if isinstance(cfg.get("llm"), dict) else {}
    amap = llm.get("agent_models") if isinstance(llm.get("agent_models"), dict) else {}
    out: Dict[str, str] = {}
    for k, v in amap.items():
        kk = str(k or "").strip()
        vv = str(v or "").strip()
        if kk and vv:
            out[kk] = vv
    return out


GLOBAL_AGENT_MODEL_KEY = "*"

_GLOBAL_AGENT_MODEL_FALLBACK_KEYS: List[str] = [
    GLOBAL_AGENT_MODEL_KEY,
    "global_agent",
    "WriterAgent",
    "OutlineAgent",
    "RefineAgent",
    "outline_draft_brainstorm",
    "outline_draft_deconstruct",
    "BlockOutlineAgent",
    "VolumeOutlineAgent",
    "LogicCheckAgent",
    "StateUpdateAgent",
]

_GLOBAL_AGENT_RUNTIME_KEYS: List[str] = [
    GLOBAL_AGENT_MODEL_KEY,
    "outline_draft_brainstorm",
    "outline_draft_deconstruct",
    "questionnaire_brainstorm",
    "OutlineAgent",
    "VolumeOutlineAgent",
    "BlockOutlineAgent",
    "WriterAgent",
    "LogicCheckAgent",
    "StateUpdateAgent",
    "RefineAgent",
    "TraceReviewAgent",
    "TracePatchSuggestAgent",
    "EntityEnrichAgent",
    "WorkflowAgent",
    "TransformAgent",
    "JudgeAgent",
    "EditorAgent",
    "CharacterAgent",
    "SceneContextAgent",
    "chapter_plan_brainstorm",
    "plot_plan_brainstorm",
    "continue_prepare",
    "ContinueOutlineFormat",
    "ContinueOutlineDeconstruct",
]


def resolve_global_agent_model_id(agent_models: Dict[str, str]) -> str:
    for key in _GLOBAL_AGENT_MODEL_FALLBACK_KEYS:
        v = str((agent_models or {}).get(key) or "").strip()
        if v:
            return v
    return ""


def expand_global_agent_model_map(model_id: str) -> Dict[str, str]:
    mid = str(model_id or "").strip()
    if not mid:
        return {}
    return {key: mid for key in _GLOBAL_AGENT_RUNTIME_KEYS}


def load_agent_model_map(novel_dir: Optional[str] = None) -> Dict[str, str]:
    """Load agent→model mapping from global config/generation_config.json only.

    ``novel_dir`` is accepted for call-site compatibility but ignored: Agent 模型
    不再按书覆盖，读写统一走全局配置。
    """
    _ = novel_dir
    # UI / 旧配置里可能使用短 key；运行时真正传入 call_agent_stream 的是带 Agent 后缀的名字。
    # 这里做“别名 -> 规范名”补全：仅当规范名尚未显式配置时才继承别名对应的 model_id。
    _agent_model_key_aliases: Dict[str, str] = {
        "writer": "WriterAgent",
        "block_outline": "BlockOutlineAgent",
        "chapter_plan_brainstorm": "BlockOutlineAgent",
        "volume_outline": "VolumeOutlineAgent",
        "outline_agent": "OutlineAgent",
        "quality_check": "LogicCheckAgent",
        "logic_check": "LogicCheckAgent",
        "state_update": "StateUpdateAgent",
        "trace_review": "TraceReviewAgent",
        "trace_patch_suggest": "TracePatchSuggestAgent",
        "entity_enrich": "EntityEnrichAgent",
        "refine": "RefineAgent",
        "outline_draft_brainstorm": "outline_draft_brainstorm",
        "outline_draft_deconstruct": "outline_draft_deconstruct",
        "questionnaire_brainstorm": "questionnaire_brainstorm",
    }

    global_amap = _agent_models_from_cfg(_read_json_cfg(_generation_config_path()))
    global_model_id = resolve_global_agent_model_id(global_amap)
    if global_model_id:
        return expand_global_agent_model_map(global_model_id)

    out = dict(global_amap)
    for alias, canonical in _agent_model_key_aliases.items():
        if alias in out and canonical not in out:
            out[canonical] = out[alias]
    return out


CONTINUE_AGENT_SCHEMA: List[tuple] = [
    ("continue_prepare", "准备阶段 Agent"),
]

CONTINUE_REQUIRED_AGENT_KEYS: List[str] = [
    "continue_prepare",
]

# 旧版续写配置中的准备阶段 key（读取时合并到 continue_prepare）
CONTINUE_PREP_LEGACY_KEYS: List[str] = [
    "continue_outline_format",
    "continue_outline_deconstruct",
    "continue_plot_deconstruct",
    "continue_state_sync",
]

# 旧版续写配置中的创作阶段 key（读取时合并到 llm.agent_models）
CONTINUE_WRITE_LEGACY_TO_BOOK: Dict[str, str] = {
    "continue_writer": "WriterAgent",
    "continue_block_outline": "BlockOutlineAgent",
    "continue_volume_outline": "VolumeOutlineAgent",
    "continue_logic_check": "LogicCheckAgent",
    "continue_refine": "RefineAgent",
}

_BOOK_AGENT_KEYS: List[str] = [
    "VolumeOutlineAgent",
    "BlockOutlineAgent",
    "WriterAgent",
    "LogicCheckAgent",
    "StateUpdateAgent",
    "RefineAgent",
]

_CONTINUE_RUNTIME_ALIASES: Dict[str, str] = {
    "continue_outline_format": "ContinueOutlineFormat",
    "continue_outline_deconstruct": "ContinueOutlineDeconstruct",
}


def is_continue_novel_dir(novel_dir: Optional[str]) -> bool:
    if not novel_dir:
        return False
    meta_path = os.path.join(novel_dir, "meta.json")
    try:
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        return str(meta.get("source") or "").strip() == "deconstruct_continue"
    except Exception:
        return False


def load_continue_agent_models(novel_dir: Optional[str]) -> Dict[str, str]:
    if not novel_dir:
        return {}
    try:
        with open(_novel_config_path_from_dir(novel_dir), "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception:
        return {}
    raw = cfg.get("continue_agent_models") if isinstance(cfg.get("continue_agent_models"), dict) else {}
    return normalize_continue_agent_models(raw)


def normalize_continue_agent_models(raw: Dict[str, str]) -> Dict[str, str]:
    """归一化为仅含 continue_prepare；兼容旧版多 key 配置。"""
    m = dict(raw or {})
    prep = str(m.get("continue_prepare") or "").strip()
    if not prep:
        for k in CONTINUE_PREP_LEGACY_KEYS:
            v = str(m.get(k) or "").strip()
            if v:
                prep = v
                break
    if not prep:
        return {}
    return {"continue_prepare": prep}


def expand_continue_agent_map(raw: Dict[str, str]) -> Dict[str, str]:
    """将 continue_prepare 展开为准备阶段各 API 使用的 agent key。"""
    prep = str(normalize_continue_agent_models(raw).get("continue_prepare") or "").strip()
    if not prep:
        return {}
    out: Dict[str, str] = {"continue_prepare": prep}
    for k in CONTINUE_PREP_LEGACY_KEYS:
        out[k] = prep
    for ck, alias in _CONTINUE_RUNTIME_ALIASES.items():
        out[alias] = prep
    return out


def _merge_legacy_continue_write_into_book(
    continue_raw: Dict[str, str],
    book_amap: Dict[str, str],
) -> Dict[str, str]:
    out = dict(book_amap or {})
    for ck, canon in CONTINUE_WRITE_LEGACY_TO_BOOK.items():
        legacy = str((continue_raw or {}).get(ck) or "").strip()
        if legacy and not str(out.get(canon) or "").strip():
            out[canon] = legacy
    # 旧版 continue_state_sync 仅用于准备阶段，运行时映射到 StateUpdateAgent
    state_legacy = str((continue_raw or {}).get("continue_state_sync") or "").strip()
    if state_legacy and not str(out.get("StateUpdateAgent") or "").strip():
        out["StateUpdateAgent"] = state_legacy
    return out


def build_continue_agent_override(
    continue_raw: Dict[str, str],
    novel_dir: Optional[str] = None,
) -> Dict[str, str]:
    """续写项目运行时 agent 映射：准备阶段 + 本书六 Agent（含旧版迁移）。"""
    prep = expand_continue_agent_map(continue_raw)
    book = load_agent_model_map(novel_dir) if novel_dir else {}
    book = _merge_legacy_continue_write_into_book(continue_raw, book)
    override = {**prep, **book}
    prep_model = str(normalize_continue_agent_models(continue_raw).get("continue_prepare") or "").strip()
    if prep_model:
        for canon in ("StateUpdateAgent", "VolumeOutlineAgent"):
            if not str(override.get(canon) or "").strip():
                override[canon] = prep_model
    return override


def book_agents_fully_configured(
    novel_dir: Optional[str] = None,
    *,
    allow_global_fallback: bool = True,
    continue_raw: Optional[Dict[str, str]] = None,
) -> bool:
    """全书 Agent 是否可用：仅看全局 generation_config 中的 Agent 模型。"""
    _ = (novel_dir, allow_global_fallback, continue_raw)
    global_amap = load_agent_model_map(None)
    model_id = resolve_global_agent_model_id(global_amap)
    if not model_id:
        return False
    return bool(get_model_config(model_id))


def continue_agents_fully_configured(
    raw: Dict[str, str],
    *,
    novel_dir: Optional[str] = None,
) -> bool:
    global_model_id = resolve_global_agent_model_id(
        _agent_models_from_cfg(_read_json_cfg(_generation_config_path()))
    )
    if global_model_id:
        return bool(get_model_config(global_model_id))
    prepare_model_id = str(
        normalize_continue_agent_models(raw).get("continue_prepare") or ""
    ).strip()
    if not prepare_model_id or not get_model_config(prepare_model_id):
        return False
    if novel_dir:
        return book_agents_fully_configured(novel_dir, continue_raw=raw)
    return True


def save_agent_model_map(agent_models: Dict[str, str], novel_dir: Optional[str] = None) -> Dict[str, str]:
    """Save agent→model mapping to global config/generation_config.json only.

    ``novel_dir`` is ignored（兼容旧调用）；Agent 模型不再写入本书 novel_config。
    """
    _ = novel_dir
    clean: Dict[str, str] = {}
    for k, v in (agent_models or {}).items():
        kk = str(k or "").strip()
        vv = str(v or "").strip()
        if kk and vv:
            clean[kk] = vv
    validated = validate_agent_model_bindings(clean)
    global_id = resolve_global_agent_model_id(validated)
    if global_id:
        validated = {GLOBAL_AGENT_MODEL_KEY: global_id}

    def _apply(cfg: Dict[str, Any]) -> None:
        if not isinstance(cfg.get("llm"), dict):
            cfg["llm"] = {}
        cfg["llm"]["agent_models"] = validated

    mutate_generation_config(_apply)
    return validated


def get_model_config(model_id: str) -> Optional[Dict[str, Any]]:
    mid = str(model_id or "").strip()
    if not mid:
        return None
    if not is_gateway_catalog_model_id(mid):
        return None
    try:
        from core.gateway_catalog import resolve_catalog_option_config

        return resolve_catalog_option_config(mid)
    except Exception:
        return None
