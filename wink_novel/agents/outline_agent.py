"""
大纲生成Agent接口
"""

from core.agent_client import get_client
from utils.state_manager import StateManager
from utils.validator import validate_outline_format, normalize_outline
from utils.agent_injection_io import save_and_read_injection_markdown, attach_agent_injection
from typing import Dict, Any, Optional

_state_manager = None

def get_state_manager():
    global _state_manager
    if _state_manager is None:
        _state_manager = StateManager()
    return _state_manager

def generate_outline(novel_theme: str, novel_type: str, target_chapters: int, core_settings: dict,
                     state_manager=None, novel_dir: str = None) -> dict:
    """
    生成整本小说的大纲

    Args:
        novel_theme: 小说主题
        novel_type: 小说类型
        target_chapters: 目标章节数
        core_settings: 核心设定
        state_manager: 可选，多小说隔离用
        novel_dir: 可选，小说目录路径，用于隔离 conversation_id
    """
    payload = build_outline_payload(novel_theme, novel_type, target_chapters, core_settings)
    attach_agent_injection(payload, "OutlineAgent")
    _, md_text = save_and_read_injection_markdown(
        novel_dir=novel_dir,
        agent_name="OutlineAgent",
        payload=payload,
        chapter_number=None,
    )
    if md_text:
        payload["注入文档内容"] = md_text

    client = get_client(novel_dir)
    response = client.call_agent_stream("OutlineAgent", payload)

    outline_data = normalize_outline(validate_outline_format(response))

    sm = state_manager if state_manager is not None else get_state_manager()
    sm.update_outline(outline_data)

    return outline_data

def build_outline_payload(theme: str, novel_type: str, chapters: int, settings: dict) -> dict:
    # 动态构建生成要求，强化三要素引导
    requirements = [
        "【核心创作指令】",
        "1. 严格遵循『驱动力、冲突点、情绪锚点』三要素来构建卷纲和剧情节拍。大纲不是剧情转播，而是逻辑事实。",
        "2. 驱动力必须有明确的代价（不做会怎样）；冲突点必须写明局面改变了什么；情绪锚点必须挂钩具体事实。",
        "3. 拒绝『白给式发展』，主角的成长和破境必须伴随代价、风险或信息差博弈。",
        "4. 世界观不得只是常见题材名词拼装。必须至少形成一个『可被读者一眼记住的文明机制』，并让该机制持续约束剧情，而不是只做背景板。",
    ]

    wonder_motifs = settings.get("世界观奇观母题", "")
    core_contradictions = settings.get("文明底层矛盾", "")
    cost_mechanisms = settings.get("代价机制", "")

    if wonder_motifs:
        requirements.append(
            f"5. 世界奇观必须优先吸收这些母题，并把它们转化成真正影响社会运行的机制：{wonder_motifs}。禁止只把它们当装饰性设定。"
        )
    else:
        requirements.append(
            "5. 若用户没有给出明确奇观，请你主动设计一个不落俗套、能持续影响阶层秩序与剧情选择的核心机制。不要写成普通宗门、普通学院、普通财阀垄断的换皮世界。"
        )

    if core_contradictions:
        requirements.append(
            f"6. 世界的长期主矛盾必须围绕这些文明底层矛盾展开：{core_contradictions}。卷结构里要能看见这些矛盾逐步被揭露、被利用或被撕裂。"
        )
    else:
        requirements.append(
            "6. 请主动给世界植入一个带有伦理代价的文明底层矛盾，例如秩序建立在牺牲、长生建立在剥夺、知识建立在封锁，但要与题材自洽。"
        )

    if cost_mechanisms:
        requirements.append(
            f"7. 主角成长、系统收益或力量使用时，必须长期服从这些代价机制：{cost_mechanisms}。禁止只有前几章有代价，后续彻底白给。"
        )
    else:
        requirements.append(
            "7. 即便用户未写，主角成长也必须设计稳定代价机制：资源、寿命、记忆、关系、暴露风险至少要有一类会被持续消耗。"
        )

    requirements.append(
        "8. 请避免使用以下低辨识度世界壳：普通灵气复苏被财阀垄断、普通宗门等级森严、普通末世打丧尸升级、普通赛博黑客反财阀。如果使用相似题材，也必须加入新的文明规则和新的代价结构。"
    )

    # 结合用户的伏笔策略
    foreshadow_strategy = settings.get("伏笔策略", "")
    if "密集" in foreshadow_strategy or "高密度" in settings.get("伏笔与悬念密度", ""):
        requirements.append("9. 采用高密度伏笔策略，在各卷『卷剧情节拍』与『卷末期待位』中埋设跨卷长线悬念并持续加码。")
    elif "精简" in foreshadow_strategy:
        requirements.append("9. 采用精简伏笔策略，悬念尽量在单卷内闭环，少挖长线大坑。")

    if settings.get("金手指与系统设定"):
        requirements.append("10. 严格遵守用户提供的金手指/系统设定边界，将其转化为可检验的『金手指设置』对象，绝对禁止系统无所不能。")

    world_layers = settings.get("世界观分层与投放节奏", "")
    cheat_pacing = settings.get("金手指露出节奏", "")
    cheat_rules = settings.get("金手指使用细则", "")
    growth_pace = str(settings.get("主角成长节奏", "") or "").strip()

    if world_layers:
        requirements.append(
            f"11. 世界观信息投放必须服从用户的分层与节奏规划：{world_layers}。大纲里卷纲/阶段目标要体现『何时揭露哪一层』，禁止把底层真相提前廉价卖光。"
        )
    else:
        requirements.append(
            "11. 主动规划世界观投放：至少区分表层规则与底层矛盾，避免开篇设定讲座与中段连续说明文；设定应绑在冲突选择与后果上揭示。"
        )

    if cheat_pacing or cheat_rules:
        combo = "；".join(x for x in (cheat_pacing, cheat_rules) if x)
        requirements.append(
            f"12. 金手指/外挂的正文执行约束（将写入卷节拍，供后续写作遵守）：{combo}。大纲中主角破局应优先安排信息差、资源博弈与环境规则，外挂只作有限扳机；禁止卷内无代价高频开挂。"
        )
    else:
        requirements.append(
            "12. 若存在系统/超凡捷径：请在大纲层为每卷约定『显性开挂次数上限』与『冷却/代价』，避免阅读疲劳；禁止外挂宣读谜底、包办推理。"
        )

    if growth_pace:
        requirements.append(
            f"13. 主角成长节奏强约束：用户指定为「{growth_pace}」。请据此分配各卷『主角等级变化』跨度，不得等距机械推进；慢热需前窄后宽，快节奏需前中段有明显大跨度，均衡也要保留关键卷的非均匀波动。"
        )
    else:
        requirements.append(
            "13. 主角成长节奏未指定时，默认采用前窄后宽的实力跨度分配；禁止各卷等级跨度完全相同。"
        )

    payload: Dict[str, Any] = {
        "类型": novel_type,
        "主题": theme,
        "总章节数": chapters,
    }

    # 主角详细设定：原始自由文本 + 从问卷结构化派生的关键属性，便于 AI 直读
    hero_settings: Dict[str, Any] = {}
    if settings.get("主角身份特质"):
        hero_settings["身份/特质"] = settings.get("主角身份特质")
    if settings.get("主角详细设定"):
        hero_settings["详细设定"] = settings.get("主角详细设定")
    if settings.get("主角成长节奏"):
        hero_settings["成长节奏"] = settings.get("主角成长节奏")
    if hero_settings:
        payload["主角详细设定"] = hero_settings

    # 直接字段映射（允许为空字符串——后续 _prune_empty 会剔除）
    mapping = {
        "故事起点": "故事起点",
        "故事终点": "故事终点",
        "核心配角设定": "核心配角设定",
        "分卷阶段": "分卷阶段",
        "核心世界观规则": "核心世界观规则",
        "力量体系类型提示": "力量体系类型提示",
        "主角成长节奏": "主角成长节奏",
        "角色命名风格": "角色命名风格",
        "禁用名字": "禁用名字",
        "不想出现的元素": "不想出现的元素",
        "频道定位": "频道定位",
        "感情线比重": "感情线比重",
        "反派层次": "反派层次",
        "伏笔密度": "伏笔与悬念密度",
        "AI分析备注": "AI分析备注",
    }
    for out_key, in_key in mapping.items():
        val = settings.get(in_key)
        if val:
            payload[out_key] = val

    payload["生成要求"] = "\n".join(requirements)
    return payload
