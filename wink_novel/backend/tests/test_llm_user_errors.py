from core.llm_user_errors import (
    build_llm_config_message,
    empty_llm_response_message,
    format_llm_exception_message,
)


def test_rate_limit_asks_user_to_retry():
    message = format_llm_exception_message(
        RuntimeError("Error code: 429 - rate limit exceeded"),
        agent_label="正文写作",
    )
    assert "请求过于频繁" in message
    assert "请稍后重试" in message
    assert "余额不足" not in message


def test_quota_error_keeps_balance_guidance():
    message = format_llm_exception_message(
        RuntimeError("insufficient_user_quota"),
        agent_label="正文写作",
    )
    assert "余额或预扣额度不足" in message
    assert "服务商账户额度" in message


def test_chinese_credit_exhaustion_is_not_misclassified_as_auth():
    message = format_llm_exception_message(
        RuntimeError("Error code: 401 - 令牌额度已用尽，请充值"),
        agent_label="正文写作",
        model_id="deepseek-v4-flash",
    )
    assert "余额或预扣额度不足" in message
    assert "鉴权错误" not in message


def test_invalid_token_explains_upstream_ambiguity():
    message = format_llm_exception_message(
        RuntimeError("Error code: 401 - Invalid token"),
        agent_label="正文写作",
        model_id="deepseek-v4-flash",
    )
    assert "API 凭据被网关拒绝" in message
    assert "网关未返回余额信息" in message
    assert "测试该模型" in message
    assert "API 鉴权错误" not in message


def test_invalid_api_key_is_not_reported_as_missing_key():
    message = format_llm_exception_message(
        RuntimeError("Error code: 401 - invalid api key"),
        agent_label="正文写作",
    )
    assert "API 鉴权错误" in message
    assert "未配置 API Key" not in message



def test_invalid_model_has_its_own_actionable_message():
    message = build_llm_config_message(
        "invalid_model",
        context="novel",
        agent_name="WriterAgent",
        model_id="deepseek-v3.2",
    )
    assert "正文写作 Agent 调用未启动" in message
    assert "绑定模型当前不可用" in message
    assert "deepseek-v3.2" in message
    assert "API Key" not in message
    assert "余额" not in message


def test_empty_response_does_not_guess_api_key_failure():
    message = empty_llm_response_message(context_label="大纲")
    assert "未返回任何内容" in message
    assert "API Key" not in message
    assert "输入未被清除" in message


def test_technical_upstream_exception_is_not_exposed():
    message = format_llm_exception_message(
        RuntimeError("ConnectionError: request id abc stack traceback /home/service/client.py"),
        agent_label="正文写作",
    )
    assert "request id abc" not in message
    assert "/home/service" not in message
    assert "当前输入仍保留" in message


def test_model_recommendation_is_not_hard_coded():
    message = format_llm_exception_message(
        RuntimeError("model_not_found"),
        agent_label="正文写作",
    )
    assert "其他可用模型" in message
    assert "DeepSeek V4" not in message
