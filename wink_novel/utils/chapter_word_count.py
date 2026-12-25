"""
章节正文字数：默认值、区间解析与注入用预算提示。
"""

from __future__ import annotations

import re
from typing import Any, Dict, List


def chapter_body_char_count(text: Any) -> int:
    """正文字数（不含空白），与前端 countChapterChars 一致。"""
    return len(re.sub(r"\s+", "", str(text or "")))

DEFAULT_TARGET = 2700
DEFAULT_TOLERANCE = 0.1


def _positive_int(value: Any, fallback: int) -> int:
    try:
        n = int(value)
        return n if n > 0 else fallback
    except (TypeError, ValueError):
        return fallback


def resolve_chapter_word_count_raw(word_count_cfg: Any) -> Dict[str, int]:
    """从 generation.chapter_word_count 解析 min/target/max（缺省为目标 ±10%）。"""
    wc = word_count_cfg if isinstance(word_count_cfg, dict) else {}
    target = _positive_int(wc.get("target"), DEFAULT_TARGET)
    default_min = max(200, int(round(target * (1 - DEFAULT_TOLERANCE))))
    default_max = max(target, int(round(target * (1 + DEFAULT_TOLERANCE))))
    min_w = _positive_int(wc.get("min"), default_min)
    max_w = _positive_int(wc.get("max"), default_max)
    if min_w > target:
        min_w = default_min
    if max_w < target:
        max_w = default_max
    return {"min": min_w, "target": target, "max": max_w}


def chapter_word_count_for_writer(word_count_cfg: Any) -> Dict[str, int]:
    """WriterAgent payload 用中文字段名。"""
    r = resolve_chapter_word_count_raw(word_count_cfg)
    return {
        "最少字数": r["min"],
        "目标字数": r["target"],
        "最多字数": r["max"],
    }


def word_count_budget_lines(word_count: Dict[str, Any], *, scenes: int = 5) -> List[str]:
    """注入章节卡：篇幅预算与优先级说明。"""
    target = _positive_int(word_count.get("目标字数"), DEFAULT_TARGET)
    min_w = _positive_int(word_count.get("最少字数"), int(round(target * 0.9)))
    max_w = _positive_int(word_count.get("最多字数"), int(round(target * 1.1)))
    scene_n = max(3, min(int(scenes or 5), 8))
    per_scene = max(180, target // scene_n)
    return [
        # f"- **篇幅预算**：全章约 **{target}** 字，建议 **{scene_n}** 个场景，每场景约 **{per_scene}** 字。",
        # f"- **硬区间**：正文总字数必须在 **{min_w}～{max_w}** 之间；区间内优先故事完整，再贴近目标。",
        "- **优先级**：低于最少或高于最多时，**先调整篇幅**（补动作/对话/感官，或删重复过渡）；",
        "在区间内再遵守语感与节奏约束。",
    ]
