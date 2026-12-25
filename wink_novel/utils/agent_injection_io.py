"""
Agent 注入上下文落盘与回读工具。

流程：
1) 将注入 payload 按统一格式保存为 markdown；
2) 立即回读 markdown 文本，作为额外上下文字段再次注入 Agent。
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime
from typing import Any, Dict, Optional, Tuple, List


def save_and_read_injection_markdown(
    novel_dir: Optional[str],
    agent_name: str,
    payload: Dict[str, Any],
    chapter_number: Optional[int] = None,
    extra_meta: Optional[Dict[str, Any]] = None,
    *,
    persist: bool = True,
) -> Tuple[str, str]:
    """
    将 agent 注入内容保存为 markdown 并回读。

    Returns:
        (md_path, md_text)
    """
    if not novel_dir:
        return "", ""

    agent_key = _normalize_agent_key(agent_name)
    chapter_no = int(chapter_number) if chapter_number is not None else 0
    meta = {
        "agent": agent_name,
        "agent_key": agent_key,
        "chapter": chapter_no,
        "updated_at": datetime.now().isoformat(),
    }
    if extra_meta:
        meta.update(extra_meta)

    md_text = _build_markdown(meta, payload)
    if not persist:
        return "", md_text

    input_root = os.path.join(novel_dir, "data", "input", agent_key)
    os.makedirs(input_root, exist_ok=True)
    filename = f"第{chapter_no}章.md"
    md_path = os.path.join(input_root, filename)
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(md_text)

    with open(md_path, "r", encoding="utf-8") as f:
        content = f.read()
    return md_path, content


def save_continue_llm_injection(
    novel_dir: Optional[str],
    agent_name: str,
    user_payload: Dict[str, Any],
    *,
    system_prompt: str = "",
    chapter_number: Optional[int] = None,
    file_label: str = "",
    extra_meta: Optional[Dict[str, Any]] = None,
) -> str:
    """
    续写工作室等直连 LLM 场景：将 system + user 注入落盘到 data/input/{agent_key}/。
    同时写入 .json（完整记录）与 .md（可读注入文档）。
    """
    if not novel_dir:
        return ""

    agent_key = _normalize_agent_key(agent_name)
    input_root = os.path.join(novel_dir, "data", "input", agent_key)
    os.makedirs(input_root, exist_ok=True)

    chapter_no = int(chapter_number) if chapter_number is not None else 0
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    label = (file_label or "").strip()
    if not label:
        label = f"第{chapter_no}章" if chapter_no else ts
    safe_label = re.sub(r"[^\w\u4e00-\u9fff\-_.]", "_", label)[:120] or ts

    updated_at = datetime.now().isoformat()
    record: Dict[str, Any] = {
        "agent": agent_name,
        "agent_key": agent_key,
        "chapter": chapter_no,
        "updated_at": updated_at,
        "system_prompt": system_prompt,
        "user_payload": user_payload,
    }
    if extra_meta:
        record["meta"] = extra_meta

    json_path = os.path.join(input_root, f"{safe_label}.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2)

    meta = {
        "agent": agent_name,
        "agent_key": agent_key,
        "chapter": chapter_no,
        "updated_at": updated_at,
    }
    if extra_meta:
        meta.update(extra_meta)
    md_lines: List[str] = []
    if system_prompt and system_prompt.strip():
        md_lines.append("# 系统提示词")
        md_lines.append("")
        md_lines.append("```text")
        md_lines.append(system_prompt.strip())
        md_lines.append("```")
        md_lines.append("")
        md_lines.append("---")
        md_lines.append("")
    md_lines.append(_build_markdown(meta, user_payload))
    md_path = os.path.join(input_root, f"{safe_label}.md")
    with open(md_path, "w", encoding="utf-8") as f:
        f.write("\n".join(md_lines))

    return json_path


def _normalize_agent_key(agent_name: str) -> str:
    name = (agent_name or "").strip()
    if not name:
        return "unknown_agent"
    out = []
    for ch in name:
        if ch.isalnum():
            out.append(ch.lower())
        elif ch in ("-", "_"):
            out.append("_")
    key = "".join(out).strip("_")
    return key or "unknown_agent"


def _build_markdown(meta: Dict[str, Any], payload: Dict[str, Any]) -> str:
    lines: List[str] = []
    cleaned_payload = _prune_empty(payload)
    if not cleaned_payload:
        lines.append("_（无注入字段）_")
        return "\n".join(lines)

    agent = str(meta.get("agent", "") or "")
    if agent == "WriterAgent":
        return _build_writeragent_markdown(meta=meta, payload=cleaned_payload)
    if agent in LAYERED_INJECTION_AGENTS:
        parts = build_agent_injection_parts(agent, meta, cleaned_payload)
        return build_agent_markdown_from_parts(agent, parts)

    ordered_keys = _ordered_keys(meta=meta, payload=cleaned_payload)
    # Writer：「已解锁世界秘闻」合并进 # 活跃实体（在 ## 地点 之后），不再单独占一级标题
    render_keys = [
        k for k in ordered_keys
        if not (agent == "WriterAgent" and k == "已解锁世界秘闻")
    ]
    # Writer / 逻辑检查 / 状态更新 / 卷纲 / 块纲 / 大纲：# 下用 ## / ###，与 writeragent 落盘一致；其他 agent 从 ### 起跳
    first_inner_level = 2 if agent in (
        "WriterAgent", "LogicCheckAgent", "StateUpdateAgent",
        "VolumeOutlineAgent", "BlockOutlineAgent", "OutlineAgent",
    ) else 3

    use_section_rules = agent in (
        "WriterAgent", "LogicCheckAgent", "StateUpdateAgent",
        "VolumeOutlineAgent", "BlockOutlineAgent", "OutlineAgent",
    )
    for i, key in enumerate(render_keys):
        value = cleaned_payload.get(key)
        lines.append(f"# {key}")
        _render_field_value(
            lines,
            value,
            meta=meta,
            field_key=key,
            heading_level=first_inner_level,
            full_payload=cleaned_payload if agent == "WriterAgent" else None,
        )
        lines.append("")
        if use_section_rules and i < len(render_keys) - 1:
            lines.append("---")
            lines.append("")

    if use_section_rules and ordered_keys:
        lines.append("---")
        lines.append("")

    _append_notes(lines, ordered_keys)

    return "\n".join(lines)


_WRITER_CONTEXT_GUIDE = (
    "本区仅供核对事实与连续性，**禁止**在正文中复述、罗列或总结下列条目。"
    "不得出现「根据前文」「正常程序应该是」「可以推断」「他心里清楚」等说明性旁白。"
    "设定与状态只通过**动作、对话及其后果**体现。"
)

_WRITER_PREVIOUS_CHAPTERS_GUIDE = (
    "**前文承接（必读）**：只继承人称、时序、未结悬念；"
    "禁止模仿上文的句长分布、连接词习惯与解释性段落结构；"
    "禁止把前文里的总结句换一种说法再写一遍。"
)

_WRITER_WORD_COUNT_GUIDE = (
    "正文总字数必须落在最少～最多区间内，并尽量贴近目标字数。"
    "偏短时只允许增加动作、对话、感官细节；"
    "**禁止**用心理分析、流程回顾、设定复述凑字。"
    "偏长时压缩重复描写与过渡段，勿删关键情节点。"
)
_WRITER_TASK_PRIORITY_GUIDE = (
    "优先级：**作者指定剧情参考** > **剧情规划（本章章节卡）** > **块故事边界** > 【上下文】。"
)
_WRITER_CHAPTER_CARD_PLOT_GUIDE = (
    "须落实下列因果与关键场面，用动作与对话呈现；"
    "禁止写成规划复述、条目清单或「首先/其次/最后」汇报体。"
)
_WRITER_BLOCK_STORY_BOUNDARY_GUIDE = (
    "本块叙事边界：勿越界、勿在非块末章提前收束整块主线；"
    "具体场面以「剧情规划」为准。"
)


def _writer_prose_rhythm_lines() -> List[str]:
    """注入文档【语感与节奏】固定约束（降低模板化、解释型旁白）。"""
    return [
        "- 旁白禁止：`他心里清楚` / `他得出一个结论` / `正常的程序应该是`；"
        "`不是…而是…` 全章不超过 1 次。",
        "- **禁止**把【上下文】中的设定、状态、实体字段改写成说明段或清单。",
        "- 句长须有参差：至少 3 处 ≤12 字的短句；禁止连续 4 句长度相近。",
        "- 单处环境描写 ≤20 字，且必须贴在动作里，禁止空镜堆砌。",
        "- 内心戏只写「下一步怎么办」，禁止复述读者已知信息。",
        "- 慎用：非常、极其、十分、瞬间、不禁、顿时（全章每种至多 1 次）。",
        "- 字数已在区间内时遵守以上节奏；低于最少或高于最多时，篇幅调整优先于上述取舍。",
    ]


def _expand_writing_style_for_injection(style: str) -> List[str]:
    key = str(style or "").strip() or "默认"
    base = {
    "无": [],
    "默认": [
        "- 核心目标：像人在现场经历，而不是作者在讲故事。",
        "- 优先写：动作、反应、环境变化、对话。",
        "- 少写：解释、总结、抽象概括。",
        "- 信息通过冲突、观察、行为自然露出。",
        "- 旁白保持短句，避免连续长段解释。",
        "- 每一句都默认服务于：推进、施压、暴露信息。",
    ],

    "口语化强代入": [
        "- 允许碎句、停顿、重复、临时改口。",
        "- 对话允许不完整，像真实人在说话。",
        "- 旁白依旧克制，不能变成作者吐槽。",
        "- 禁止书面化连接：‘因此’‘于是’‘正常来说’‘换句话说’。",
        "- 禁止大段复盘与逻辑总结。",
        "- 优先使用角色当下感受，而非客观分析。",
    ],

    "克制纪实": [
        "- 语言冷静，不主动煽情。",
        "- 少形容词，少修辞，少比喻。",
        "- 不评价画面，只呈现画面。",
        "- 情绪必须通过动作体现。",
        "- 禁止自检式描写：",
        "  例如：‘整齐、均匀、没有瑕疵、十分标准’。",
        "- 禁止旁白替读者总结气氛。",
        "- 镜头感优先于文学性。",
    ],

    "稳健叙事": [
        "- 节奏稳定，但不能像流程说明。",
        "- 禁止‘先…然后…接着…最后…’式推进。",
        "- 不把设定解释写成说明文。",
        "- 世界观信息必须依附事件出现。",
        "- 章节始终保持事件驱动。",
        "- 每段都应存在动态变化。",
    ],

    "冷峻": [
        "- 句子短硬，少情绪渲染。",
        "- 对话直接，不绕弯。",
        "- 禁止长破折号解释句。",
        "- 禁止文艺感自我沉浸。",
        "- 画面优先于心理。",
        "- 冲突优先于抒情。",
    ],

    "热血": [
        "- 冲突阶段加快句长。",
        "- 多用动作切句。",
        "- 情绪通过行动爆发，而不是口号。",
        "- 禁止激情演讲式台词。",
        "- 禁止反复强调‘愤怒、热血、不甘’。",
        "- 爽感来自压迫后的反击，不来自旁白鼓动。",
    ],

    "诙谐": [
        "- 幽默来自人物反应与局势反差。",
        "- 不使用作者下场吐槽。",
        "- 不故意抖包袱。",
        "- 对话允许轻微跑偏，但必须服务人物关系。",
        "- 禁止网络段子式强行玩梗。",
        "- 优先‘人有意思’，不是‘句子有意思’。",
    ],

    "沉浸镜头": [
        "- 默认采用近距离跟随视角。",
        "- 优先写角色能立刻注意到的东西。",
        "- 禁止上帝视角解释环境。",
        "- 环境描写只写当前真正会被注意的部分。",
        "- 描写顺序遵循视线与动作路径。",
        "- 避免全景式环境介绍。",
    ],

    "强压迫感": [
        "- 信息不要一次说清。",
        "- 优先制造未知、迟疑、误判。",
        "- 人物交流允许信息不对称。",
        "- 不提前解释危险来源。",
        "- 让角色先反应，再理解。",
        "- 压力通过细节持续累积。",
    ],
}
    lines = [f"- **写作风格档位**：{key}"]
    lines.extend(base.get(key, base["默认"]))
    return lines


class _WriterInjectionBuilder:
    """WriterAgent 注入分段构建：上下文 / 硬约束 / 本章任务（含用户输入）。"""

    def __init__(self, meta: Dict[str, Any], payload: Dict[str, Any]):
        self.meta = meta
        self.payload = payload

    def _int_or_none(self, v: Any) -> Optional[int]:
        try:
            if v is None or isinstance(v, bool):
                return None
            if isinstance(v, int):
                return int(v)
            s = str(v).strip()
            if not s:
                return None
            m = re.search(r"(\d+)", s)
            return int(m.group(1)) if m else None
        except Exception:
            return None

    def _render_field(self, lines: List[str], field_key: str, value: Any, heading_level: int = 2) -> None:
        _render_field_value(
            lines,
            value,
            meta=self.meta,
            field_key=field_key,
            heading_level=heading_level,
            full_payload=self.payload,
        )

    def _append_chapter_card(self, lines: List[str]) -> None:
        target_no = self._int_or_none(self.payload.get("目标章节号"))
        block_story = self.payload.get("块故事") if isinstance(self.payload.get("块故事"), dict) else {}
        plot_card = self.payload.get("本章章节卡")
        has_plot_card = isinstance(plot_card, dict) and bool(
            str(plot_card.get("本章剧情") or "").strip()
        )

        lines.append("# 【当前章节卡】（最高优先级）")
        lines.append("")
        lines.append(f"> {_WRITER_TASK_PRIORITY_GUIDE}")
        lines.append("")
        if has_plot_card:
            lines.append(f"> {_WRITER_CHAPTER_CARD_PLOT_GUIDE}")
            lines.append("")
        else:
            lines.append(
                "> 本区为本章唯一主线依据：要根据当前章节在块内的位置来确定故事的推进幅度，"
                "不得在非末尾章节提前兑现所有块内故事，要给后续章节留下余地。"
            )
            lines.append("")
        if target_no is not None:
            lines.append(f"- **目标章节号**：第{target_no}章")
        if "字数要求" in self.payload:
            wc = self.payload.get("字数要求")
            if isinstance(wc, dict):
                from utils.chapter_word_count import word_count_budget_lines
                for k in ("目标字数", "最少字数", "最多字数"):
                    if k in wc and str(wc.get(k)).strip():
                        lines.append(f"- **{k}**：{str(wc.get(k)).strip()}")
                for bl in word_count_budget_lines(wc):
                    lines.append(bl)
                lines.append(f"- **字数补充**：{_WRITER_WORD_COUNT_GUIDE}")
            else:
                self._render_field(lines, "字数要求", wc, heading_level=2)
        # style_raw = self.payload.get("写作风格")
        # if style_raw is not None and str(style_raw).strip():
        #     lines.append("")
        #     lines.append("#### 写作风格")
        #     for sl in _expand_writing_style_for_injection(str(style_raw)):
        #         lines.append(sl)
        # lines.append("")
        # lines.append("#### 语感与节奏（字数区间内生效）")
        # lines.extend(_writer_prose_rhythm_lines())
        # lines.append("")
        if has_plot_card:
            lines.append("## 剧情规划（本章章节卡）")
            lines.append("")
            _render_chapter_card(lines, plot_card, heading_level=3)
            lines.append("")
        scope_hint = str(self.payload.get("本章块内写作指引") or "").strip()
        if scope_hint and not has_plot_card:
            lines.append("#### 块内写作指引")
            lines.append("")
            for line in scope_hint.splitlines():
                lines.append(line.rstrip() if line.strip() else "")
            lines.append("")
        if "当前剧情" in self.payload:
            lines.append("- **当前剧情**：")
            self._render_field(lines, "当前剧情", self.payload.get("当前剧情"), heading_level=2)

        if block_story:
            lines.append("")
            lines.append(
                "#### 块故事（边界约束）" if has_plot_card else "#### 块故事（写作方向约束）"
            )
            if has_plot_card:
                lines.append("")
                lines.append(f"> {_WRITER_BLOCK_STORY_BOUNDARY_GUIDE}")
                lines.append("")
            key_order_bs = (
                ["卷名", "块对应章节", "块故事", "转线类型", "主钩子类型", "信息差策略"]
                if has_plot_card
                else [
                    "卷名", "块对应章节", "块故事", "本块主角目标", "关键阻碍", "失败后果",
                    "局面变化", "期待调控", "转线类型", "主钩子类型", "信息差策略", "段尾主角修为",
                ]
            )
            for k in key_order_bs:
                v = block_story.get(k)
                if v is None:
                    continue
                sv = str(v).strip()
                if not sv:
                    continue
                if isinstance(v, list):
                    lines.append(f"- **{k}**：")
                    for item in v:
                        sv2 = str(item).strip()
                        if sv2:
                            lines.append(f"  - {sv2}")
                elif "\n" in sv:
                    lines.append(f"- **{k}**：")
                    self._render_field(lines, k, v, heading_level=2)
                else:
                    lines.append(f"- **{k}**：{sv}")
            lines.append("")

    def _append_user_hint(self, lines: List[str]) -> None:
        user_hint = str(self.payload.get("用户剧情参考", "") or "").strip()
        if not user_hint:
            return
        lines.append("")
        lines.append("# 【作者指定剧情参考】（本轮最高优先级）")
        lines.append("")
        lines.append(
            "> 须在本章正文中落实下列方向；优先级高于块故事展开细节与【上下文】中的参考信息，"
            "但不得违反【禁区】、块故事章节边界与字数要求。"
        )
        lines.append("")
        for line in user_hint.splitlines():
            lines.append(line.rstrip() if line.strip() else "")
        lines.append("")

    def _append_task_closer(self, lines: List[str]) -> None:
        target_no = self._int_or_none(self.payload.get("目标章节号"))
        has_hint = bool(str(self.payload.get("用户剧情参考", "") or "").strip())
        lines.append("")
        lines.append("---")
        lines.append("")
        chap_label = f"第{target_no}章" if target_no is not None else "目标章"
        has_plot_card = isinstance(self.payload.get("本章章节卡"), dict) and bool(
            str((self.payload.get("本章章节卡") or {}).get("本章剧情") or "").strip()
        )
        if has_hint:
            lines.append(
                f"请根据【作者指定剧情参考】与【当前章节卡】生成{chap_label}正文，"
                "输出 JSON：`{\"章节名称\":\"...\",\"正文\":\"...\"}`。"
            )
        elif has_plot_card:
            lines.append(
                f"请根据【当前章节卡】中的剧情规划生成{chap_label}正文，"
                "输出 JSON：`{\"章节名称\":\"...\",\"正文\":\"...\"}`。"
            )
        else:
            lines.append(
                f"请根据【当前章节卡】生成{chap_label}正文，"
                "输出 JSON：`{\"章节名称\":\"...\",\"正文\":\"...\"}`。"
            )

    def build_context_user(self) -> str:
        lines: List[str] = []
        lines.append("# 【上下文】")
        lines.append("")
        lines.append(f"> {_WRITER_CONTEXT_GUIDE}")
        lines.append("")

        context_order = ["大纲", "本卷基本信息", "最近状态追踪", "前文内容", "活跃实体"]
        for key in context_order:
            if key not in self.payload:
                continue
            lines.append("")
            lines.append("---")
            lines.append("")
            lines.append(f"## {key}")
            lines.append("")
            if key == "前文内容":
                lines.append(f"> {_WRITER_PREVIOUS_CHAPTERS_GUIDE}")
                lines.append("")
            self._render_field(lines, key, self.payload.get(key), heading_level=3)
            lines.append("")

        _append_notes(lines, _ordered_keys(meta=self.meta, payload=self.payload))
        return "\n".join(lines).strip()

    def build_constraints_system(self) -> str:
        lines: List[str] = []

        lines.append("# 【禁区】")
        lines.append("")
        lines.append(
            "> 本区为禁止项与对照源：主要是一些已经被终结的角色或物品，"
            "不得让其死而复生、重新出现。"
        )
        lines.append("")
        if "终结实体警告" in self.payload:
            lines.append("## 终结实体警告（绝对禁用）")
            self._render_field(lines, "终结实体警告", self.payload.get("终结实体警告"), heading_level=3)
            lines.append("")

        lines.append("")
        lines.append("---")
        lines.append("")
        lines.append("# 【必须修正】")
        lines.append("")
        lines.append("> 本区为必须修正的审稿意见，主要是一些质量问题，需要按照要求进行修正。")
        lines.append("")
        if "审稿意见" in self.payload:
            self._render_field(lines, "审稿意见", self.payload.get("审稿意见"), heading_level=2)
            if "问题正文" in self.payload:
                lines.append("")
                lines.append("### 问题正文（供参考）")
                self._render_field(lines, "问题正文", self.payload.get("问题正文"), heading_level=3)
        else:
            lines.append("_（无审稿意见）_")
        lines.append("")
        return "\n".join(lines).strip()

    def build_task_user(self) -> str:
        lines: List[str] = []
        self._append_chapter_card(lines)
        self._append_user_hint(lines)
        self._append_task_closer(lines)
        return "\n".join(lines).strip()


def build_writeragent_injection_parts(meta: Dict[str, Any], payload: Dict[str, Any]) -> Dict[str, str]:
    """
    WriterAgent LLM 分层注入：
    - context_user → user1（只读上下文）
    - constraints_system → system3（禁区 + 必须修正）
    - task_user → user2（章节卡 + 用户剧情参考 + 任务收口）
    """
    builder = _WriterInjectionBuilder(meta, payload)
    return {
        "context_user": builder.build_context_user(),
        "constraints_system": builder.build_constraints_system(),
        "task_user": builder.build_task_user(),
    }


_WRITER_DISK_LAYER_NOTE = (
    "<!-- LLM 分层：system1=exec_guide → user1=【上下文】 → "
    "system2=本书规则(preset/hard_rules) → system3=【禁区】+【必须修正】 → "
    "user2=【当前章节卡】+【作者指定剧情参考】 -->\n"
)


def build_writeragent_markdown_from_parts(parts: Dict[str, str]) -> str:
    """落盘 Markdown：按 API 发送顺序拼接各段，便于调试。"""
    chunks: List[str] = [_WRITER_DISK_LAYER_NOTE.strip()]
    for key in ("context_user", "constraints_system", "task_user"):
        text = str((parts or {}).get(key) or "").strip()
        if text:
            chunks.append(text)
    return "\n\n---\n\n".join(chunks).strip() + "\n"


def assemble_writer_llm_messages(
    exec_guide: str,
    book_rules: str,
    parts: Dict[str, str],
) -> List[Dict[str, str]]:
    from utils.llm_message_assembly import assemble_from_injection_parts
    return assemble_from_injection_parts(exec_guide, book_rules, parts)


def writer_messages_to_coze_text(messages: List[Dict[str, str]]) -> str:
    from utils.llm_message_assembly import layered_messages_to_coze_text
    return layered_messages_to_coze_text(messages)


def _build_writeragent_markdown(meta: Dict[str, Any], payload: Dict[str, Any]) -> str:
    """WriterAgent 落盘 Markdown（按 LLM 分层顺序）。"""
    parts = build_writeragent_injection_parts(meta, payload)
    return build_writeragent_markdown_from_parts(parts)


def _build_refineagent_markdown(meta: Dict[str, Any], payload: Dict[str, Any]) -> str:
    """RefineAgent：写作风格展开为与 WriterAgent 一致的档位说明，而非仅注入名称。"""
    lines: List[str] = []

    chapter_name = str(payload.get("章节名称", "") or "").strip()
    if chapter_name:
        lines.append("# 章节名称")
        lines.append(chapter_name)
        lines.append("")

    style_raw = payload.get("写作风格")
    if style_raw is not None and str(style_raw).strip():
        lines.append("# 写作风格")
        for sl in _expand_writing_style_for_injection(str(style_raw)):
            lines.append(sl)
        lines.append("")

    original = payload.get("原文")
    if original is not None and str(original).strip():
        lines.append("# 原文")
        _render_text_or_empty(lines, original)
        lines.append("")

    handled = {"章节名称", "写作风格", "原文"}
    for key, value in payload.items():
        if key in handled:
            continue
        lines.append(f"# {key}")
        _render_field_value(
            lines,
            value,
            meta=meta,
            field_key=key,
            heading_level=3,
        )
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def _render_field_value(
    lines: list[str],
    value: Any,
    meta: Dict[str, Any],
    field_key: str,
    heading_level: int,
    full_payload: Optional[Dict[str, Any]] = None,
) -> None:
    agent = str(meta.get("agent", "") or "")

    if field_key == "前文列表" and agent == "BlockOutlineAgent":
        _render_block_outline_foreword_list(lines, value, heading_level)
        return

    if field_key == "最近状态追踪":
        _render_recent_traces_slim(lines, value, heading_level)
        return

    if field_key == "前文内容" and agent in ("WriterAgent", "LogicCheckAgent"):
        _render_previous_chapters_content(lines, value, heading_level)
        return

    if field_key == "活跃实体" and isinstance(value, dict):
        if agent == "WriterAgent":
            lore_unlocked = (full_payload or {}).get("已解锁世界秘闻")
            _render_writer_active_entities(
                lines, value, heading_level, lore_unlocked=lore_unlocked
            )
            return
        if agent in ("LogicCheckAgent", "StateUpdateAgent"):
            _render_writer_active_entities(lines, value, heading_level, lore_unlocked=None)
            return

    # Writer：与「第4章.md」同款可读展开
    if agent == "WriterAgent":
        if field_key == "字数要求" and isinstance(value, dict):
            _render_writer_word_count(lines, value, heading_level)
            return
        if field_key == "大纲" and isinstance(value, dict):
            _render_writer_outline(lines, value, heading_level)
            return
        if field_key == "本卷基本信息" and isinstance(value, dict):
            _render_writer_volume(lines, value, heading_level)
            return
        if field_key == "块故事" and isinstance(value, dict):
            # 块故事已经在 _build_writeragent_markdown 渲染了，这里跳过
            return
        if field_key == "审稿意见":
            _render_writer_review_comments(lines, value, heading_level)
            return
        if field_key == "冷却实体摘要" and isinstance(value, dict):
            _render_grouped_cooling_summaries(lines, value, heading_level)
            return
        if field_key == "终结实体警告":
            _render_writer_resolved_warnings(lines, value, heading_level)
            return

    # BlockOutline：与 Writer 同款「精简大纲 / 本卷信息」可读展开；活跃/冷却摘要按类型分节
    if agent == "BlockOutlineAgent":
        if field_key == "大纲" and isinstance(value, dict):
            _render_writer_outline(lines, value, heading_level)
            return
        if field_key == "本卷基本信息" and isinstance(value, dict):
            _render_writer_volume(lines, value, heading_level)
            return
        if field_key == "本块对应剧情块" and isinstance(value, dict):
            _render_volume_block_card(lines, value, heading_level)
            return
        if field_key == "活跃实体摘要" and isinstance(value, dict):
            _render_grouped_active_summaries_block_outline(lines, value, heading_level)
            return
        if field_key == "冷却实体摘要" and isinstance(value, dict):
            _render_grouped_cooling_summaries(lines, value, heading_level)
            return

    # VolumeOutline：复用「精简大纲 / 本卷信息 / 分组实体摘要」可读展开
    if agent == "VolumeOutlineAgent":
        if field_key == "大纲" and isinstance(value, dict):
            _render_writer_outline(lines, value, heading_level)
            return
        if field_key == "本卷基本信息" and isinstance(value, dict):
            _render_writer_volume(lines, value, heading_level)
            return
        if field_key == "活跃实体摘要" and isinstance(value, dict):
            _render_grouped_active_summaries_block_outline(lines, value, heading_level)
            return
        if field_key == "冷却实体摘要" and isinstance(value, dict):
            _render_grouped_cooling_summaries(lines, value, heading_level)
            return

    # OutlineAgent：核心输入字段一律 bullet/JSON 可读展开
    if agent == "OutlineAgent":
        if field_key == "主角详细设定" and isinstance(value, dict):
            _render_dict_as_bullets(lines, value)
            return
        if field_key == "核心配角设定" and isinstance(value, list):
            _render_role_list_cards(lines, value, heading_level)
            return

    if agent in ("LogicCheckAgent", "StateUpdateAgent"):
        if field_key == "本章章节卡" and isinstance(value, dict):
            _render_chapter_card(lines, value, heading_level)
            return
        if field_key == "冷却实体摘要" and isinstance(value, dict):
            _render_grouped_cooling_summaries(lines, value, heading_level)
            return
    if agent == "LogicCheckAgent":
        if field_key == "终结实体警告":
            _render_writer_resolved_warnings(lines, value, heading_level)
            return
        if field_key == "块故事" and isinstance(value, dict):
            _render_block_story_as_card(lines, value, heading_level)
            return
        if field_key == "检验模式":
            mode_label = str(value or "").strip() or "首次检验"
            lines.append(f"- **检验模式**：{mode_label}")
            lines.append("")
            if mode_label == "验证修复":
                lines.append(
                    "> **本次任务**：验证下方「待验证问题」中的条目是否已在正文中修复。"
                    "逐条判断原问题是否仍成立；已修复的不要再列入问题列表。"
                    "仅当发现新的、且会严重影响后续承接的「必须修改」级问题时，才新增条目。"
                )
            else:
                lines.append(
                    "> **本次任务**：首次全面质量评估，识别正文中是否存在必须修改或建议优化的问题。"
                )
            return
        if field_key == "待验证问题":
            lines.append("")
            lines.append("> 以下为上轮检验发现、本次需验证是否已修复的问题。请逐条对照正文，不要遗漏。")
            lines.append("")
            _render_writer_review_comments(lines, value, heading_level)
            return

    # 固定自定义模板（优先级最高）
    if field_key == "块纲" and isinstance(value, dict):
        _render_second_level_dict(lines, value, heading_level)
        return
    if field_key == "大纲" and isinstance(value, dict):
        _render_outline_dict(lines, value, heading_level)
        return
    if field_key == "本卷基本信息" and isinstance(value, dict):
        _render_second_level_dict(lines, value, heading_level)
        return
    if field_key == "活跃实体" and isinstance(value, dict):
        _render_active_entities(lines, value, heading_level)
        return

    mode = _field_mode(meta=meta, field_key=field_key, value=value)
    max_level = _field_max_level(meta=meta, field_key=field_key)
    if mode == "expand":
        _render_expand(lines=lines, value=value, level=heading_level, max_level=max_level)
        return
    if mode == "json":
        _render_json_or_empty(lines=lines, value=value)
        return
    if mode == "text":
        _render_text_or_empty(lines=lines, value=value)
        return

    _render_text_or_empty(lines=lines, value=value)


# 固定模板：按 agent 约定字段顺序、渲染模式和展开深度
AGENT_FIELD_ORDER: Dict[str, List[str]] = {
    "WriterAgent": [
        "大纲", "本卷基本信息", "块纲", "活跃实体", "冷却实体摘要", "终结实体警告", "最近状态追踪",
        "审稿意见", "问题正文", "用户剧情参考", "章节细纲", "已解锁世界秘闻", "前文内容",
        "目标章节号", "本章章节卡", "本章块内写作指引", "字数要求",
        "写作风格",
    ],
    "LogicCheckAgent": [
        "检验模式", "待验证问题", "检验参考",
        "章节正文", "块故事",
        "活跃实体", "终结实体警告", "冷却实体摘要",
        "最近状态追踪", "前文内容",
    ],
    "StateUpdateAgent": [
        "章节内容", "本章章节卡", "更新参考",
        "活跃实体", "冷却实体摘要",
        "最近状态追踪", "上章摘要",
    ],
    "VolumeOutlineAgent": [
        "当前卷名", "当前卷章节范围", "本卷基本信息",
        "大纲", "最近状态追踪", "活跃实体摘要", "冷却实体摘要", "未回收伏笔",
    ],
    "BlockOutlineAgent": [
        "本块对应剧情块",
        "本卷基本信息",
        "前序剧情块提要",
        "大纲", "前文列表", "活跃实体摘要", "冷却实体摘要", "未回收伏笔",
    ],
    "OutlineAgent": [
        "类型", "主题", "总章节数",
        "主角详细设定", "故事起点", "故事终点", "核心配角设定",
        "分卷阶段", "核心世界观规则", "力量体系类型提示", "主角成长节奏",
        "角色命名风格", "禁用名字", "不想出现的元素",
        "频道定位", "感情线比重", "反派层次", "伏笔密度", "AI分析备注",
        "生成要求",
    ],
    "RefineAgent": ["章节名称", "写作风格", "原文"],
}

AGENT_FIELD_MODE: Dict[str, Dict[str, str]] = {
    "WriterAgent": {
        "目标章节号": "text", "字数要求": "json", "本章章节卡": "expand",
        "本章块内写作指引": "text",
        "审稿意见": "text", "问题正文": "text", "用户剧情参考": "text",
        "章节细纲": "expand", "写作风格": "text", "前文内容": "text",
        "块纲": "json", "活跃实体": "json", "冷却实体摘要": "json",
        "终结实体警告": "text", "已解锁世界秘闻": "json",
        "最近状态追踪": "expand", "大纲": "json", "本卷基本信息": "json",
    },
    "LogicCheckAgent": {
        "检验模式": "text", "待验证问题": "text", "检验参考": "text",
        "章节正文": "text", "前文内容": "text",
        "本章章节卡": "expand",
        "终结实体警告": "text",
        "最近状态追踪": "json", "活跃实体": "json", "冷却实体摘要": "json",
    },
    "StateUpdateAgent": {
        "章节内容": "text", "本章章节卡": "expand", "更新参考": "text", "上章摘要": "text",
        "活跃实体": "json", "冷却实体摘要": "json", "最近状态追踪": "json",
    },
    "VolumeOutlineAgent": {
        "当前卷名": "text", "当前卷章节范围": "text",
        "本卷基本信息": "json", "大纲": "json",
        "活跃实体摘要": "json", "冷却实体摘要": "json",
        "最近状态追踪": "json", "未回收伏笔": "text",
    },
    "BlockOutlineAgent": {
        "本块对应剧情块": "expand",
        "前序剧情块提要": "text",
        "本卷基本信息": "json", "大纲": "json", "活跃实体摘要": "json", "冷却实体摘要": "json",
        "前文列表": "expand", "未回收伏笔": "text",
    },
    "OutlineAgent": {
        "类型": "text", "主题": "text", "总章节数": "text",
        "主角详细设定": "expand", "故事起点": "text", "故事终点": "text",
        "核心配角设定": "expand",
        "分卷阶段": "text", "核心世界观规则": "text", "力量体系类型提示": "text",
        "主角成长节奏": "text",
        "角色命名风格": "text", "禁用名字": "text", "不想出现的元素": "text",
        "频道定位": "text", "感情线比重": "text", "反派层次": "text",
        "伏笔密度": "text", "AI分析备注": "text",
        "生成要求": "text",
    },
}

AGENT_FIELD_MAX_LEVEL: Dict[str, Dict[str, int]] = {
    "WriterAgent": {"章节细纲": 5, "最近状态追踪": 4},
    "LogicCheckAgent": {"本章章节卡": 5},
    "StateUpdateAgent": {"本章章节卡": 5},
    "VolumeOutlineAgent": {},
    "BlockOutlineAgent": {"本块对应剧情块": 5, "剧情块序号": 4},
    "OutlineAgent": {"主角详细设定": 5, "核心配角设定": 5},
}

# 分层 LLM 注入：字段分组（context → constraints → task）
AGENT_LAYER_GROUPS: Dict[str, Dict[str, Any]] = {
    "OutlineAgent": {
        "context_fields": list(AGENT_FIELD_ORDER["OutlineAgent"]),
        "constraints_fields": [],
        "task_fields": [],
        "context_title": "【开题设定】",
        "constraints_title": "",
        "task_closer": (
            "请生成完整大纲 JSON，字段严格对齐 outline_agent 输出结构。"
            "除 JSON 外不要输出其它内容。"
        ),
    },
    "VolumeOutlineAgent": {
        "context_fields": [
            "大纲", "最近状态追踪", "活跃实体摘要", "冷却实体摘要",
            "未回收伏笔", "本卷基本信息",
        ],
        "constraints_fields": [
            "已有卷剧情块", "拆书续写说明", "迭代轮次",
            "已写正文摘要", "本轮参考正文", "累计覆盖章节", "覆盖章节",
        ],
        "task_fields": ["当前卷名", "当前卷章节范围"],
        "context_title": "【上下文】",
        "constraints_title": "【卷纲硬约束】",
        "task_closer": "请输出卷剧情块 JSON（含卷名、对应章节、卷剧情块列表）。",
    },
    "BlockOutlineAgent": {
        "context_fields": [
            "大纲", "本卷基本信息", "前文列表", "活跃实体摘要",
            "冷却实体摘要", "未回收伏笔", "前序剧情块提要",
        ],
        "constraints_fields": [
            "本块对应剧情块", "本块章节节拍蓝图", "窗口章节范围", "剧情块序号",
        ],
        "task_fields": [],
        "context_title": "【上下文】",
        "constraints_title": "【块纲硬约束（不可越界）】",
        "task_closer": (
            "请生成本块章节列表 JSON，章号连续且覆盖本块窗口区间；"
            "不得少写或多写章节。"
        ),
    },
    "LogicCheckAgent": {
        "context_fields": [
            "章节正文", "前文内容", "活跃实体", "冷却实体摘要", "最近状态追踪",
        ],
        "constraints_fields": ["块故事", "终结实体警告"],
        "task_fields": ["检验模式", "待验证问题"],
        "context_title": "【上下文】",
        "constraints_title": "【检验边界与禁区】",
        "task_closer": "请输出质量评估 JSON（verdict、问题列表、重润色原因等）。",
    },
    "StateUpdateAgent": {
        "context_fields": [
            "活跃实体", "冷却实体摘要", "最近状态追踪", "上章摘要",
        ],
        "constraints_fields": [],
        "task_fields": ["章节内容", "本章章节卡"],
        "context_title": "【上下文】",
        "constraints_title": "",
        "task_closer": "请根据本章正文输出世界状态更新 JSON。",
    },
    "RefineAgent": {
        "context_fields": ["章节名称", "写作风格", "原文"],
        "constraints_fields": [],
        "task_fields": ["用户需求"],
        "context_title": "【待润色内容】",
        "constraints_title": "",
        "task_closer": "请润色上文原文，输出 JSON：`{\"正文\":\"...\"}`。",
    },
}

LAYERED_INJECTION_AGENTS = frozenset(
    {
        "WriterAgent",
        "RefineAgent",
        "OutlineAgent",
        "VolumeOutlineAgent",
        "BlockOutlineAgent",
        "LogicCheckAgent",
        "StateUpdateAgent",
    }
)


def _render_fields_section(
    meta: Dict[str, Any],
    payload: Dict[str, Any],
    field_keys: List[str],
    *,
    title: str,
    guide: str = "",
    heading_level: int = 2,
) -> str:
    """将 payload 中指定字段渲染为 Markdown 段落。"""
    lines: List[str] = []
    if title:
        lines.append(f"# {title}")
        lines.append("")
    if guide:
        lines.append(f"> {guide}")
        lines.append("")
    rendered = 0
    for key in field_keys:
        if key not in payload:
            continue
        val = payload.get(key)
        if val is None or val == "" or val == [] or val == {}:
            continue
        lines.append(f"## {key}")
        lines.append("")
        _render_field_value(
            lines,
            val,
            meta=meta,
            field_key=key,
            heading_level=heading_level + 1,
            full_payload=payload if meta.get("agent") == "WriterAgent" else None,
        )
        lines.append("")
        rendered += 1
    if rendered == 0 and title:
        lines.append("_（本区无注入字段）_")
        lines.append("")
    return "\n".join(lines).strip()


def build_agent_injection_parts(
    agent_name: str,
    meta: Dict[str, Any],
    payload: Dict[str, Any],
) -> Dict[str, str]:
    """按 AGENT_LAYER_GROUPS 将 payload 拆为 context / constraints / task 三段。"""
    agent = str(agent_name or meta.get("agent") or "").strip()
    if agent == "WriterAgent":
        return build_writeragent_injection_parts(meta, payload)

    cfg = AGENT_LAYER_GROUPS.get(agent)
    if not cfg:
        md = _build_markdown_legacy_flat(meta, payload)
        return {"context_user": md, "constraints_system": "", "task_user": ""}

    cleaned = _prune_empty(dict(payload or {}))
    ctx = _render_fields_section(
        meta,
        cleaned,
        list(cfg.get("context_fields") or []),
        title=str(cfg.get("context_title") or "【上下文】"),
        guide=str(cfg.get("context_guide") or ""),
    )
    c_fields = list(cfg.get("constraints_fields") or [])
    constraints = ""
    if c_fields:
        constraints = _render_fields_section(
            meta,
            cleaned,
            c_fields,
            title=str(cfg.get("constraints_title") or "【硬约束】"),
            guide=str(cfg.get("constraints_guide") or ""),
        )
    task_keys = list(cfg.get("task_fields") or [])
    task_body = _render_fields_section(
        meta,
        cleaned,
        task_keys,
        title=str(cfg.get("task_title") or "【当前任务】"),
        guide="",
    ) if task_keys else ""

    closer = str(cfg.get("task_closer") or "").strip()
    task_parts: List[str] = []
    if task_body:
        task_parts.append(task_body)
    if agent == "RefineAgent":
        user_req = str(
            cleaned.get("用户需求") or cleaned.get("user_requirements") or ""
        ).strip()
        if user_req:
            task_parts.append(
                "# 【用户需求】（严格遵守）\n\n"
                f"{user_req}"
            )
    if agent == "LogicCheckAgent":
        logic_ref = str(cleaned.get("检验参考") or "").strip()
        if logic_ref:
            task_parts.append(
                "# 【检验参考】（聊天区讨论结论）\n\n"
                "> 须重点核对其中关注点；不得替代正文事实，与待验证问题一并处理。\n\n"
                f"{logic_ref}"
            )
    if agent == "StateUpdateAgent":
        state_ref = str(cleaned.get("更新参考") or "").strip()
        if state_ref:
            task_parts.append(
                "# 【更新参考】（聊天区讨论结论）\n\n"
                "> 须在状态抽取中重点落实其中列出的实体/伏笔/关系变更；仍以正文事实为准。\n\n"
                f"{state_ref}"
            )
    if closer:
        task_parts.append("---")
        task_parts.append(closer)
    task_user = "\n\n".join(task_parts).strip()

    return {
        "context_user": ctx,
        "constraints_system": constraints,
        "task_user": task_user,
    }


def build_agent_markdown_from_parts(agent_name: str, parts: Dict[str, str]) -> str:
    from utils.llm_message_assembly import build_markdown_from_injection_parts
    note = f"<!-- LLM 分层 ({agent_name})：system1=exec/skill → user1=上下文 → system2=规则 → system3=硬约束 → user2=任务 -->"
    return build_markdown_from_injection_parts(parts, layer_note=note)


def attach_agent_injection(
    payload: Dict[str, Any],
    agent_name: str,
    *,
    chapter_number: Optional[int] = None,
    extra_meta: Optional[Dict[str, Any]] = None,
) -> Dict[str, str]:
    """构建 injection_parts 并写入 payload（供 deepseek/coze 分层 messages）。"""
    meta: Dict[str, Any] = {"agent": agent_name}
    if chapter_number is not None:
        meta["chapter"] = int(chapter_number)
    if extra_meta:
        meta.update(extra_meta)
    parts = build_agent_injection_parts(agent_name, meta, payload)
    payload["injection_parts"] = parts
    return parts


def apply_creative_prompt_to_injection_parts(
    parts: Dict[str, str],
    creative_prompt: str,
) -> Dict[str, str]:
    """将用户创作指令追加到 system3（constraints_system），不改变输出结构层。"""
    text = str(creative_prompt or "").strip()
    merged = dict(parts or {})
    if not text:
        return merged
    user_block = (
        "# 【创作指令】（用户配置）\n\n"
        "> 仅影响风格与偏好，不改变输出格式；格式由系统保证。\n\n"
        f"{text}"
    )
    base = str(merged.get("constraints_system") or "").strip()
    if base:
        merged["constraints_system"] = f"{base}\n\n---\n\n{user_block}"
    else:
        merged["constraints_system"] = user_block
    return merged


def _creative_prompt_from_overrides(overrides: Optional[Dict[str, Any]]) -> str:
    if not isinstance(overrides, dict):
        return ""
    direct = str(overrides.get("creative_prompt") or "").strip()
    if direct:
        return direct
    sp = str(overrides.get("system_prompt") or "").strip()
    up = str(overrides.get("user_prompt") or "").strip()
    return "\n\n".join(x for x in (sp, up) if x)


def apply_llm_overrides_to_payload(
    payload: Dict[str, Any],
    llm_overrides: Optional[Dict[str, Any]],
) -> None:
    """节点/资产配置：将 creative_prompt 注入 payload.injection_parts.system3。"""
    creative = _creative_prompt_from_overrides(llm_overrides)
    if not creative or not isinstance(payload, dict):
        return
    parts = payload.get("injection_parts")
    if isinstance(parts, dict):
        payload["injection_parts"] = apply_creative_prompt_to_injection_parts(parts, creative)


def _build_markdown_legacy_flat(meta: Dict[str, Any], payload: Dict[str, Any]) -> str:
    """旧版平铺 Markdown（非分层 agent 回退）。"""
    lines: List[str] = []
    cleaned_payload = _prune_empty(payload)
    ordered_keys = _ordered_keys(meta=meta, payload=cleaned_payload)
    agent = str(meta.get("agent", "") or "")
    first_inner_level = 2 if agent in (
        "LogicCheckAgent", "StateUpdateAgent",
        "VolumeOutlineAgent", "BlockOutlineAgent", "OutlineAgent",
    ) else 3
    for i, key in enumerate(ordered_keys):
        value = cleaned_payload.get(key)
        lines.append(f"# {key}")
        _render_field_value(
            lines, value, meta=meta, field_key=key,
            heading_level=first_inner_level, full_payload=None,
        )
        lines.append("")
    return "\n".join(lines)


def _ordered_keys(meta: Dict[str, Any], payload: Dict[str, Any]) -> List[str]:
    agent = str(meta.get("agent", "") or "")
    preferred = AGENT_FIELD_ORDER.get(agent, [])
    front = [k for k in preferred if k in payload]
    tail = [k for k in payload.keys() if k not in front]
    return front + tail


def _field_mode(meta: Dict[str, Any], field_key: str, value: Any) -> str:
    agent = str(meta.get("agent", "") or "")
    mode = AGENT_FIELD_MODE.get(agent, {}).get(field_key)
    if mode:
        return mode
    if isinstance(value, (dict, list)):
        return "json"
    return "text"


def _field_max_level(meta: Dict[str, Any], field_key: str) -> int:
    agent = str(meta.get("agent", "") or "")
    return AGENT_FIELD_MAX_LEVEL.get(agent, {}).get(field_key, 4)


def _render_json_or_empty(lines: List[str], value: Any) -> None:
    if value is None:
        lines.append("_null_")
        return
    if isinstance(value, dict) and not value:
        lines.append("_（空对象）_")
        return
    if isinstance(value, list) and not value:
        lines.append("_（空列表）_")
        return
    lines.append("```json")
    lines.append(json.dumps(value, ensure_ascii=False, indent=2))
    lines.append("```")


def _render_text_or_empty(lines: List[str], value: Any) -> None:
    if value is None:
        lines.append("_null_")
        return
    text = str(value)
    if not text.strip():
        lines.append("_（空字符串）_")
        return
    if len(text) > 400:
        lines.append("```text")
        lines.append(text)
        lines.append("```")
    else:
        lines.append(text)


# 「前文内容」：MemoryRetriever 用 `【第N章完整内容】` / `【第N章｜章节名】` / `【第N章｜名｜摘要】`
# 等行首标记分段；旧路径可能为 `[{ "章节号", "内容", "章节名称?" }, ...]`。
_PREV_CHAPTER_SECTION_SPLIT = re.compile(r"(^【第\d+章[^】]*】)\s*\n", re.MULTILINE)


def _format_prev_chapter_heading(inner: str) -> str:
    """将标记内文字转为 Markdown 标题：用章节名替代「完整内容」字面，摘要节加（摘要）。"""
    inner = (inner or "").strip()
    if not inner:
        return inner
    if "｜" in inner:
        parts = [p.strip() for p in inner.split("｜") if p.strip()]
        if len(parts) >= 2 and parts[-1] == "摘要":
            return " ".join(parts[:-1]) + "（摘要）"
        return " ".join(parts)
    if inner.endswith("完整内容"):
        return inner[: -len("完整内容")]
    return inner


def _is_previous_chapters_blob_list(value: Any) -> bool:
    if not isinstance(value, list) or not value:
        return False
    for item in value:
        if not isinstance(item, dict) or "内容" not in item:
            return False
    return True


def _render_previous_chapters_section_body(lines: List[str], body: str) -> None:
    chunk = (body or "").strip()
    if not chunk:
        return
    if len(chunk) > 400:
        lines.append("```text")
        lines.append(chunk)
        lines.append("```")
    else:
        lines.append(chunk)


def _render_previous_chapters_content(
    lines: List[str], value: Any, heading_level: int
) -> None:
    if value is None:
        lines.append("_null_")
        return
    hl = min(max(int(heading_level), 1), 6)
    hashes = "#" * hl

    if _is_previous_chapters_blob_list(value):
        for item in value:
            if not isinstance(item, dict):
                continue
            ch_no = str(item.get("章节号", "") or "").strip() or "（未命名章节）"
            ctitle = str(item.get("章节名称", "") or "").strip()
            heading = f"{ch_no} {ctitle}".strip() if ctitle else ch_no
            body_raw = item.get("内容", "")
            body = str(body_raw) if body_raw is not None else ""
            lines.append("")
            lines.append(f"{hashes} {heading}")
            _render_previous_chapters_section_body(lines, body)
        return

    if not isinstance(value, str):
        _render_text_or_empty(lines, value)
        return

    text = value
    if not text.strip():
        lines.append("_（空字符串）_")
        return

    parts = _PREV_CHAPTER_SECTION_SPLIT.split(text)
    if len(parts) == 1:
        _render_text_or_empty(lines, text)
        return

    preamble = parts[0].strip()
    if preamble:
        _render_text_or_empty(lines, preamble)

    i = 1
    while i + 1 < len(parts):
        title_line = parts[i].strip()
        body = parts[i + 1]
        inner = (
            title_line[1:-1]
            if title_line.startswith("【") and title_line.endswith("】")
            else title_line
        )
        lines.append("")
        lines.append(f"{hashes} {_format_prev_chapter_heading(inner)}")
        _render_previous_chapters_section_body(lines, body)
        i += 2


def _render_expand(lines: List[str], value: Any, level: int, max_level: int) -> None:
    if level > max_level:
        _render_json_or_empty(lines, value)
        return

    if value is None:
        lines.append("_null_")
        return

    if isinstance(value, dict):
        if not value:
            lines.append("_（空对象）_")
            return
        for k, v in value.items():
            lines.append("")
            lines.append(f"{'#' * min(level, 6)} {k}")
            if isinstance(v, (dict, list)):
                _render_expand(lines, v, level + 1, max_level)
            else:
                _render_text_or_empty(lines, v)
        return

    if isinstance(value, list):
        if not value:
            lines.append("_（空列表）_")
            return
        for idx, item in enumerate(value, 1):
            lines.append("")
            lines.append(f"{'#' * min(level, 6)} 列表项 {idx}")
            if isinstance(item, (dict, list)):
                _render_expand(lines, item, level + 1, max_level)
            else:
                _render_text_or_empty(lines, item)
        return

    _render_text_or_empty(lines, value)


def _render_second_level_dict(lines: List[str], data: Dict[str, Any], level: int) -> None:
    if not data:
        lines.append("_（空对象）_")
        return
    for key, val in data.items():
        lines.append("")
        lines.append(f"{'#' * min(level, 6)} {key}")
        if key in {"必发事件", "伏笔计划", "力量体系", "卷剧情块", "卷剧情节拍"}:
            _render_list_plus_json(lines, val, context_key=key)
        else:
            _render_by_basic_type(lines, val)


def _render_outline_dict(lines: List[str], data: Dict[str, Any], level: int) -> None:
    if not data:
        lines.append("_（空对象）_")
        return
    for key, val in data.items():
        if key == "主要阵营":
            # 按要求：不注入主要阵营
            continue
        lines.append("")
        lines.append(f"{'#' * min(level, 6)} {key}")
        if key == "力量体系":
            _render_list_plus_json(lines, _normalize_outline_power_systems(val), context_key=key)
        elif key in {"卷剧情块", "卷剧情节拍"}:
            _render_list_plus_json(lines, val, context_key=key)
        else:
            _render_by_basic_type(lines, val)


def _normalize_outline_power_systems(value: Any) -> List[Dict[str, Any]]:
    """
    归一化「力量体系」为“体系列表”结构，避免注入时丢失外层字段（如 名称 / 来源 / 通用限制）。

    允许的输入形态：
    - list[ {名称, 来源, 等级列表, ...} ]（推荐）
    - {名称, 来源, 等级列表, ...}（单体系）
    - list[ {等级名, ...} ]（旧形态：直接给等级条目列表；将包一层为单体系）
    """
    if value is None:
        return []

    # 单体系 dict：包含「等级列表」
    if isinstance(value, dict):
        if isinstance(value.get("等级列表"), list):
            return [value]
        # dict 但不是体系形态：无法可靠识别，退化为空
        return []

    if not isinstance(value, list) or not value:
        return []

    # 体系列表：任一项含「等级列表」即按体系列表处理
    if any(isinstance(it, dict) and isinstance(it.get("等级列表"), list) for it in value):
        return [it for it in value if isinstance(it, dict)]

    # 旧形态：直接给“等级条目列表”
    if all(isinstance(it, dict) and (it.get("等级名") or it.get("名称") or it.get("等级")) for it in value):
        return [{"名称": "力量体系", "等级列表": value}]

    return []


def _render_active_entities(lines: List[str], value: Dict[str, Any], level: int) -> None:
    if not isinstance(value, dict) or not value:
        lines.append("_（无活跃实体）_")
        return

    # 固定类型顺序，便于 agent 快速定位
    type_specs = [
        ("characters", "角色"),
        ("items", "物品"),
        ("factions", "阵营"),
        ("locations", "地点"),
        ("lore", "世界秘闻"),
    ]

    emitted_any = False
    for key, label in type_specs:
        bucket = value.get(key)
        if not isinstance(bucket, dict) or not bucket:
            continue

        emitted_any = True
        lines.append("")
        lines.append(f"{'#' * min(level, 6)} {label}")
        for _, card in bucket.items():
            if not isinstance(card, dict):
                continue
            name = _entity_display_name(card, label)
            lines.append("")
            lines.append(f"{'#' * min(level + 1, 6)} {name}")
            _render_json_or_empty(lines, card)

    # 保底：未知类型也输出，避免信息丢失
    known_keys = {k for k, _ in type_specs}
    unknown = {k: v for k, v in value.items() if k not in known_keys and isinstance(v, dict) and v}
    if unknown:
        emitted_any = True
        lines.append("")
        lines.append(f"{'#' * min(level, 6)} 其他实体类型")
        _render_json_or_empty(lines, unknown)

    if not emitted_any:
        lines.append("_（无活跃实体）_")


def _entity_display_name(card: Dict[str, Any], entity_label: str) -> str:
    for k in ("_heading_name", "姓名", "名称", "name", "title", "id"):
        v = card.get(k)
        if v is not None and str(v).strip():
            return str(v).strip()
    return f"未命名{entity_label}"


def _render_by_basic_type(lines: List[str], value: Any) -> None:
    if value is None:
        lines.append("_null_")
        return
    if isinstance(value, dict):
        if not value:
            lines.append("_（空对象）_")
            return
        _render_json_or_empty(lines, value)
        return
    if isinstance(value, list):
        if not value:
            lines.append("_（空列表）_")
            return
        # 标量列表用 bullet，对象列表保持 JSON
        if all(not isinstance(v, (dict, list)) for v in value):
            for item in value:
                lines.append(f"- {item}")
        else:
            _render_json_or_empty(lines, value)
        return
    _render_text_or_empty(lines, value)


def _render_list_plus_json(lines: List[str], value: Any, context_key: str = "") -> None:
    """
    列表 + JSON 展示：
    - list: 每项一个 bullet，并附该项 json
    - dict: 按 key 转为列表项，每项附 json
    - 其他: 退化为 json
    """
    if value is None:
        lines.append("_null_")
        return
    if isinstance(value, list):
        if not value:
            lines.append("_（空列表）_")
            return
        for idx, item in enumerate(value, 1):
            title = _infer_item_title(item, idx, context_key=context_key)
            lines.append(f"#### {title}")
            lines.append("```json")
            lines.append(json.dumps(item, ensure_ascii=False, indent=2))
            lines.append("```")
        return
    if isinstance(value, dict):
        if not value:
            lines.append("_（空对象）_")
            return
        for k, v in value.items():
            lines.append(f"#### {k}")
            lines.append("```json")
            lines.append(json.dumps(v, ensure_ascii=False, indent=2))
            lines.append("```")
        return
    _render_json_or_empty(lines, value)


def _infer_item_title(item: Any, idx: int, context_key: str = "") -> str:
    if isinstance(item, dict):
        for k in ("章节号", "等级名", "名称", "姓名", "角色名", "时机", "约至章", "操作", "id", "章节"):
            v = item.get(k)
            if v is not None and str(v).strip():
                return str(v).strip()
    prefix_map = {
        "必发事件": "事件",
        "伏笔计划": "伏笔",
        "卷剧情块": "块",
        "卷剧情节拍": "节拍",
        "力量体系": "等级段",
    }
    prefix = prefix_map.get(context_key, "第")
    if prefix == "第":
        return f"第{idx}项"
    return f"{prefix}{idx}"


def _prune_empty(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, str):
        return value if value.strip() else None
    if isinstance(value, dict):
        out: Dict[str, Any] = {}
        for k, v in value.items():
            pv = _prune_empty(v)
            if pv is not None:
                out[k] = pv
        return out if out else None
    if isinstance(value, list):
        out_list = []
        for item in value:
            pi = _prune_empty(item)
            if pi is not None:
                out_list.append(pi)
        # 保留空列表：否则「最近状态追踪」等字段整段从注入 Markdown 消失，Agent 看不到占位说明
        return out_list if out_list else []
    return value


def _mk_hashes(level: int) -> str:
    return "#" * min(max(level, 1), 6)


# ── 块纲 / Writer：实体摘要按「角色、地点、物品、阵营」分组渲染 ─────────────────
_SUMMARY_TYPE_CN_TO_BUCKET = {
    "角色": "characters",
    "地点": "locations",
    "物品": "items",
    "阵营": "factions",
    "秘闻": "lore",
}
_BUCKET_SECTION_TITLE = {
    "characters": "角色",
    "locations": "地点",
    "items": "物品",
    "factions": "阵营",
}
_ENTITY_BUCKET_ORDER = ("characters", "locations", "items", "factions")


def _bucket_from_entity_id(entity_id: str) -> str:
    s = str(entity_id or "")
    if s.startswith("char_"):
        return "characters"
    if s.startswith("loca_"):
        return "locations"
    if s.startswith("item_"):
        return "items"
    if s.startswith("fact_"):
        return "factions"
    if s.startswith("lore_"):
        return "lore"
    return "characters"


def _bucket_from_active_summary_card(entity_id: str, card: Any) -> str:
    if isinstance(card, dict):
        cn = str(card.get("类型") or "").strip()
        b = _SUMMARY_TYPE_CN_TO_BUCKET.get(cn)
        if b and b in _BUCKET_SECTION_TITLE:
            return b
    return _bucket_from_entity_id(entity_id)


def _display_name_and_body_from_cooling_line(text: str, fallback_id: str) -> Tuple[str, str]:
    """
    冷却摘要文案形如「瘦高个：上次出现于第3章，…」→ 展示名用实体名，正文为冒号后整段。
    避免用 char_004 等 ID 作 bullet 主标签。
    """
    t = (text or "").strip()
    if not t:
        return fallback_id, ""
    if "：" in t:
        name, rest = t.split("：", 1)
        name = name.strip()
        rest = rest.strip()
        if name:
            return name, rest
    return fallback_id, t


def _render_grouped_cooling_summaries(
    lines: List[str], value: Dict[str, Any], heading_level: int
) -> None:
    """冷却实体摘要：按角色/地点/物品/阵营分节，每条为一句话摘要（与旧版一致）。"""
    if not isinstance(value, dict) or not value:
        lines.append("_（无冷却实体摘要）_")
        return
    buckets: Dict[str, List[Tuple[str, str]]] = {k: [] for k in _ENTITY_BUCKET_ORDER}
    for eid, text in value.items():
        b = _bucket_from_entity_id(str(eid))
        if b in buckets:
            buckets[b].append((str(eid), str(text) if text is not None else ""))
    any_out = False
    for b in _ENTITY_BUCKET_ORDER:
        items = buckets[b]
        if not items:
            continue
        any_out = True
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {_BUCKET_SECTION_TITLE[b]}")
        for eid, t in items:
            tt = t.strip() if isinstance(t, str) else str(t).strip()
            label, body = _display_name_and_body_from_cooling_line(tt, eid)
            lines.append(f"- **{label}**：{body}")
    if not any_out:
        lines.append("_（无冷却实体摘要）_")


def _render_grouped_active_summaries_block_outline(
    lines: List[str], value: Dict[str, Any], heading_level: int
) -> None:
    """块纲 Agent「活跃实体摘要」：按类型分节，条目下展开概要字段（对齐 Writer 活跃实体版式）。"""
    if not isinstance(value, dict) or not value:
        lines.append("_（无活跃实体摘要）_")
        return
    buckets: Dict[str, List[Tuple[str, Dict[str, Any]]]] = {k: [] for k in _ENTITY_BUCKET_ORDER}
    for eid, card in value.items():
        if not isinstance(card, dict):
            b = _bucket_from_entity_id(str(eid))
            if b in buckets:
                buckets[b].append((str(eid), {"摘要": card}))
            continue
        b = _bucket_from_active_summary_card(str(eid), card)
        if b in buckets:
            buckets[b].append((str(eid), card))
    any_out = False
    for b in _ENTITY_BUCKET_ORDER:
        pairs = buckets[b]
        if not pairs:
            continue
        any_out = True
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {_BUCKET_SECTION_TITLE[b]}")
        for eid, card in pairs:
            name = str(card.get("名称") or eid).strip()
            lines.append("")
            lines.append(f"{_mk_hashes(heading_level + 1)} {name}")
            lines.append(f"- **实体ID**：{eid}")
            skip = {"名称"}
            rest = {k: v for k, v in card.items() if k not in skip and v not in (None, "", [], {})}
            if rest:
                _render_dict_as_bullets(lines, rest, indent="  ")
    if not any_out:
        lines.append("_（无活跃实体摘要）_")


def _render_dict_as_bullets(
    lines: List[str],
    data: Dict[str, Any],
    indent: str = "",
    skip_keys: Optional[set] = None,
) -> None:
    """将单层/浅层 dict 展成 - **键**：值；嵌套 dict/list 用子 bullet。"""
    sk = skip_keys or set()
    for k, v in data.items():
        if k in sk:
            continue
        if v is None or (isinstance(v, str) and not v.strip()):
            continue
        if isinstance(v, dict):
            lines.append(f"{indent}- **{k}**：")
            _render_dict_as_bullets(lines, v, indent=indent + "  ")
        elif isinstance(v, list):
            lines.append(f"{indent}- **{k}**：")
            for item in v:
                if isinstance(item, dict):
                    for ik, iv in item.items():
                        if iv is None or (isinstance(iv, str) and not iv.strip()):
                            continue
                        lines.append(f"{indent}  - **{ik}**：{iv}")
                else:
                    lines.append(f"{indent}  - {item}")
        else:
            lines.append(f"{indent}- **{k}**：{v}")


def _render_writer_word_count(lines: List[str], data: Dict[str, Any], heading_level: int) -> None:
    for label_key, display in (
        ("目标字数", "目标字数"),
        ("最少字数", "最少字数"),
        ("最多字数", "最多字数"),
    ):
        if label_key in data and data[label_key] is not None:
            lines.append(f"- **{display}**：{data[label_key]}")


def _render_writer_outline(lines: List[str], data: Dict[str, Any], heading_level: int) -> None:
    if not data:
        lines.append("_（空对象）_")
        return
    for key, val in data.items():
        if key == "主要阵营":
            continue
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {key}")
        if key == "力量体系":
            systems = _normalize_outline_power_systems(val)
            if not systems:
                lines.append("_（无力量体系）_")
                continue
            for sys in systems:
                if not isinstance(sys, dict):
                    continue
                sys_name = str(sys.get("名称") or sys.get("体系名") or "未命名体系").strip()
                lines.append("")
                lines.append(f"{_mk_hashes(heading_level + 1)} {sys_name}")
                # 体系级补充字段：来源 / 通用限制 等
                for meta_k in ("来源", "通用限制"):
                    mv = sys.get(meta_k)
                    if mv not in (None, "") and (not isinstance(mv, str) or mv.strip()):
                        lines.append(f"- **{meta_k}**：{str(mv).strip()}")

                levels = sys.get("等级列表")
                if not isinstance(levels, list) or not levels:
                    lines.append("- **等级列表**：_（空列表）_")
                    continue
                for item in levels:
                    if isinstance(item, dict):
                        title = str(item.get("等级名") or item.get("名称") or "未命名等级").strip()
                        lines.append("")
                        lines.append(f"{_mk_hashes(heading_level + 2)} {title}")
                        for sub_k in ("核心能力", "进阶条件", "跨级战斗"):
                            if item.get(sub_k) not in (None, ""):
                                lines.append(f"- **{sub_k}**：{item[sub_k]}")
                    else:
                        lines.append(f"- {item}")
        else:
            _render_writer_leaf_under_heading(lines, val, heading_level + 1)


def _render_writer_leaf_under_heading(lines: List[str], value: Any, next_level: int) -> None:
    if value is None:
        lines.append("_null_")
        return
    if isinstance(value, str):
        text = value.strip()
        if not text:
            lines.append("_（空字符串）_")
        elif len(text) > 400:
            lines.append("```text")
            lines.append(text)
            lines.append("```")
        else:
            lines.append(text)
        return
    if isinstance(value, dict):
        if not value:
            lines.append("_（空对象）_")
            return
        _render_dict_as_bullets(lines, value)
        return
    if isinstance(value, list):
        if not value:
            lines.append("_（空列表）_")
            return
        if all(not isinstance(v, (dict, list)) for v in value):
            for item in value:
                lines.append(f"- {item}")
            return
        for i, item in enumerate(value, 1):
            if isinstance(item, dict):
                title = _infer_item_title(item, i, context_key="")
                lines.append("")
                lines.append(f"{_mk_hashes(next_level)} {title}")
                _render_dict_as_bullets(lines, item)
            else:
                lines.append(f"- {item}")
        return
    lines.append(str(value))


def _render_writer_volume(lines: List[str], data: Dict[str, Any], heading_level: int) -> None:
    """本卷基本信息：先顶层标量 bullet，再卷剧情节拍 / 情绪锚点等分节。"""
    if not data:
        lines.append("_（空对象）_")
        return
    beat_keys = ("卷剧情块", "卷剧情节拍")
    deferred: Dict[str, Any] = {}
    first_bullets: Dict[str, Any] = {}
    for k, v in data.items():
        if k == "情绪锚点":
            continue
        if k in beat_keys and isinstance(v, list):
            deferred[k] = v
        elif isinstance(v, (dict, list)) and k not in beat_keys:
            deferred[k] = v
        else:
            first_bullets[k] = v

    if first_bullets:
        lines.append("")
        _render_dict_as_bullets(lines, first_bullets)

    for k, v in deferred.items():
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {k}")
        if k in beat_keys and isinstance(v, list):
            for bi, item in enumerate(v, 1):
                if isinstance(item, dict):
                    title = str(
                        item.get("块标题")
                        or item.get("对应章节")
                        or item.get("约至章")
                        or item.get("章节")
                        or item.get("名称")
                        or _infer_item_title(item, bi, context_key="卷剧情块")
                    ).strip()
                    lines.append("")
                    lines.append(f"{_mk_hashes(heading_level + 1)} 块{bi} · {title}")
                    # 用户希望「卷剧情块列表」完整信息：块标题/对应章节等也要落到条目里，
                    # 不能只出现在小标题中。
                    _render_dict_as_bullets(lines, item)
                else:
                    lines.append(f"- {item}")
        else:
            _render_writer_leaf_under_heading(lines, v, heading_level + 1)


def _render_writer_block_outline(lines: List[str], data: Dict[str, Any], heading_level: int) -> None:
    if not data:
        lines.append("_（空对象）_")
        return
    def _clean(v: Any) -> bool:
        if v is None:
            return False
        if isinstance(v, str):
            return bool(v.strip())
        if isinstance(v, (list, dict)):
            return bool(v)
        return True

    def _render_group(title: str, pairs: List[tuple[str, Any]]) -> None:
        shown = [(k, v) for k, v in pairs if _clean(v)]
        if not shown:
            return
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {title}")
        for k, v in shown:
            if isinstance(v, (dict, list)):
                lines.append(f"- **{k}**：")
                _render_writer_leaf_under_heading(lines, v, heading_level + 1)
            else:
                lines.append(f"- **{k}**：{str(v).strip()}")

    # 新版注入分组：与前端展示结构对齐
    _render_group("叙事节奏", [
        ("叙事时间", data.get("叙事时间跨度")),
        ("修炼节奏", data.get("修炼节奏说明")),
        ("节奏规划", data.get("节奏规划")),
        ("蓝图调整备注", data.get("蓝图调整备注")),
    ])

    _render_group("剧情目标", [
        ("目标", data.get("剧情目标")),
        ("冲突", data.get("核心冲突")),
        ("阻碍", data.get("主要阻碍")),
        ("块末局面", data.get("块末局面")),
        ("情绪", data.get("情绪落点")),
        ("代价/悬念", data.get("代价或悬念")),
    ])

    _render_group("段落目标", [
        ("目标", data.get("段落目标")),
        ("主角状态锚点", data.get("主角状态锚点")),
        ("必发事件", data.get("必发事件")),
        ("配角变化", data.get("配角变化") or data.get("阵营变化")),
    ])

    _render_group("伏笔计划", [
        ("伏笔计划", data.get("伏笔计划")),
    ])

    # 「段落」工程字段：在章节细纲表前展示本块硬性格式区间（与块纲 JSON 键名解耦）
    para = data.get("段落")
    ch_list = data.get("章节列表")
    if _clean(para):
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} 本块对应章节")
        _render_writer_leaf_under_heading(lines, para, heading_level + 1)
    if _clean(ch_list):
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} 章节列表")
        _render_writer_leaf_under_heading(lines, ch_list, heading_level + 1)

    # 兜底：未映射字段继续输出，避免信息丢失
    mapped = {
        "叙事时间跨度", "修炼节奏说明", "节奏规划", "蓝图调整备注",
        "剧情目标", "核心冲突", "主要阻碍", "块末局面", "情绪落点", "代价或悬念",
        "段落目标", "主角状态锚点", "必发事件", "配角变化", "阵营变化",
        "伏笔计划",
        "段落",
        "章节列表",
        "章节列表预览说明",
    }
    for key, val in data.items():
        if key in mapped or not _clean(val):
            continue
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {key}")
        _render_writer_leaf_under_heading(lines, val, heading_level + 1)


def _render_chapter_card(lines: List[str], data: Dict[str, Any], heading_level: int) -> None:
    """渲染"本章章节卡"（块纲 `章节列表` 中单条 card）。

    字段：章节号 / 章节名称 / 本章剧情 / 本章冲突焦点 / 关键动作/对抗 /
          登场角色 / 伏笔操作 / 章末钩子。

    供 LogicCheckAgent 与 StateUpdateAgent 以"当前章节卡"视角注入，
    不要混入旧版"场景序列/结尾落点"这类已下线字段。
    """
    if not isinstance(data, dict) or not data:
        lines.append("_（空对象）_")
        return

    _hdr = _mk_hashes(heading_level)

    chap_no = str(data.get("章节号", "") or "").strip()
    chap_title = str(data.get("章节名称", "") or "").strip()
    if chap_no:
        lines.append(f"- **章节号**：{chap_no}")
    if chap_title:
        lines.append(f"- **章节名称**：{chap_title}")

    for k in ("本章剧情", "本章冲突焦点", "章末钩子"):
        txt = str(data.get(k, "") or "").strip()
        if txt:
            lines.append("")
            lines.append(f"{_hdr} {k}")
            lines.append(txt)

    actions = data.get("关键动作/对抗")
    if isinstance(actions, list) and actions:
        lines.append("")
        lines.append(f"{_hdr} 关键动作/对抗")
        for a in actions:
            txt = str(a or "").strip()
            if txt:
                lines.append(f"- {txt}")

    characters = data.get("登场角色")
    if isinstance(characters, list) and characters:
        lines.append("")
        lines.append(f"{_hdr} 登场角色")
        for c in characters:
            txt = str(c or "").strip()
            if txt:
                lines.append(f"- {txt}")

    fs_ops = data.get("伏笔操作")
    if isinstance(fs_ops, list) and fs_ops:
        lines.append("")
        lines.append(f"{_hdr} 伏笔操作")
        for i, item in enumerate(fs_ops, 1):
            if not isinstance(item, dict):
                txt = str(item or "").strip()
                if txt:
                    lines.append(f"- {txt}")
                continue
            lines.append("")
            lines.append(f"{_mk_hashes(heading_level + 1)} 第{i}条")
            for k in ("操作", "伏笔", "附注"):
                v = str(item.get(k, "") or "").strip()
                if v:
                    lines.append(f"- **{k}**：{v}")

    known = {
        "章节号", "章节名称", "本章剧情", "本章冲突焦点",
        "关键动作/对抗", "登场角色", "伏笔操作", "章末钩子",
    }
    for key, val in data.items():
        if key in known:
            continue
        if val is None or (isinstance(val, str) and not val.strip()):
            continue
        if isinstance(val, (list, dict)) and not val:
            continue
        lines.append("")
        lines.append(f"{_hdr} {key}")
        _render_writer_leaf_under_heading(lines, val, heading_level + 1)


def _render_writer_review_comments(
    lines: List[str], value: Any, heading_level: int
) -> None:
    """审稿意见：质量评估「问题列表」，按条目标题 + bullet，避免 expand 的「列表项 N」混乱结构。"""
    if value is None:
        lines.append("_null_")
        return
    if not isinstance(value, list) or not value:
        lines.append("_（无审稿意见）_")
        return
    for idx, item in enumerate(value, 1):
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} 第{idx}条")
        if not isinstance(item, dict):
            _render_text_or_empty(lines, item)
            continue
        sev = str(item.get("严重程度", "") or "").strip()
        typ = str(item.get("问题类型", "") or "").strip()
        if sev:
            lines.append(f"- **严重程度**：{sev}")
        if typ:
            lines.append(f"- **问题类型**：{typ}")
        for label, key in (("具体描述", "具体描述"), ("修改建议", "修改建议")):
            txt = str(item.get(key, "") or "").strip()
            if not txt:
                continue
            if len(txt) > 480:
                lines.append(f"- **{label}**：")
                lines.append("```text")
                lines.append(txt)
                lines.append("```")
            else:
                lines.append(f"- **{label}**：{txt}")
        known = {"严重程度", "问题类型", "具体描述", "修改建议"}
        rest = {k: v for k, v in item.items() if k not in known and v is not None}
        rest = {k: v for k, v in rest.items() if not (isinstance(v, str) and not v.strip())}
        if rest:
            lines.append("- **其他**：")
            _render_dict_as_bullets(lines, rest, indent="  ")


def _render_writer_resolved_warnings(lines: List[str], value: Any, heading_level: int) -> None:
    """终结实体警告：按角色/地点/物品/阵营分节；兼容旧版「字符串列表」。"""
    if isinstance(value, dict):
        overflow = str(value.get("_overflow") or "").strip()
        any_section = False
        for b in _ENTITY_BUCKET_ORDER:
            rows = value.get(b)
            if not isinstance(rows, list) or not rows:
                continue
            any_section = True
            lines.append("")
            lines.append(f"{_mk_hashes(heading_level)} {_BUCKET_SECTION_TITLE[b]}")
            for row in rows:
                if isinstance(row, str) and row.strip():
                    lines.append(f"- {row.strip()}")
                elif row is not None:
                    lines.append(f"- {row}")
        if overflow:
            lines.append("")
            lines.append(overflow)
        if not any_section and not overflow:
            lines.append("_（当前无已终结实体记录。）_")
        return

    rows = value if isinstance(value, list) else []
    if not rows:
        lines.append("_（当前无已终结实体记录。）_")
        return
    for row in rows:
        if isinstance(row, str) and row.strip():
            lines.append(f"- {row.strip()}")
        elif row is not None:
            lines.append(f"- {row}")


def _render_block_story_as_card(lines: List[str], value: Dict[str, Any], heading_level: int) -> None:
    """块故事渲染（供 LogicCheck 和 Writer 共用格式）：按固定字段顺序紧凑展示。"""
    key_order = [
        "卷名", "块对应章节", "块故事", "本块主角目标", "关键阻碍", "失败后果",
        "局面变化", "期待调控", "转线类型", "主钩子类型", "信息差策略", "段尾主角修为",
    ]
    for k in key_order:
        v = value.get(k)
        if v is None:
            continue
        sv = str(v).strip()
        if not sv:
            continue
        if isinstance(v, list):
            lines.append(f"- **{k}**：")
            for item in v:
                sv2 = str(item).strip()
                if sv2:
                    lines.append(f"  - {sv2}")
        elif "\n" in sv:
            lines.append(f"- **{k}**：")
            lines.append(f"  {sv}")
        else:
            lines.append(f"- **{k}**：{sv}")


def _render_writer_lore_unlocked(
    lines: List[str],
    lore: Any,
    heading_level: int,
) -> None:
    """已解锁秘闻：放在活跃实体中 ## 地点 之后；每条 `- **标题**: 正文` 与第5章示例一致。"""
    if not lore or not isinstance(lore, dict):
        return
    pruned = {k: v for k, v in lore.items() if k and str(v).strip()}
    if not pruned:
        return
    lines.append("")
    lines.append(f"{_mk_hashes(heading_level)} 已解锁世界秘闻")
    for title, body in pruned.items():
        raw = str(body).strip()
        if not raw:
            continue
        # 与 writeragent 第5章一致：半角冒号、标题加粗；正文过长时标题单独一行再接 ```text
        one_line = " ".join(raw.split())
        lines.append("")
        if len(one_line) <= 720:
            lines.append(f"- **{title}**: {one_line}")
        else:
            lines.append(f"- **{title}**:")
            lines.append("```text")
            lines.append(raw)
            lines.append("```")


def _render_writer_active_entities(
    lines: List[str],
    value: Dict[str, Any],
    heading_level: int,
    lore_unlocked: Any = None,
) -> None:
    if not isinstance(value, dict):
        value = {}
    lore_ok = (
        isinstance(lore_unlocked, dict)
        and any(str(v).strip() for v in lore_unlocked.values() if v is not None)
    )
    type_specs = [
        ("characters", "角色"),
        ("items", "物品"),
        ("factions", "阵营"),
        ("locations", "地点"),
    ]
    has_any_bucket = any(
        isinstance(value.get(k), dict) and bool(value.get(k))
        for k, _ in type_specs
    )
    if not has_any_bucket and not lore_ok:
        lines.append("_（无活跃实体）_")
        return

    # 秘闻由 payload「已解锁世界秘闻」单独提供，渲染在 ## 地点 之后；不在此遍历 value['lore']
    emitted = False
    for key, label in type_specs:
        bucket = value.get(key)
        if key == "locations":
            has_loc = isinstance(bucket, dict) and bool(bucket)
            if not has_loc and not lore_ok:
                continue
            emitted = True
            lines.append("")
            lines.append(f"{_mk_hashes(heading_level)} {label}")
            if has_loc:
                for _, card in bucket.items():
                    if not isinstance(card, dict):
                        continue
                    name = _entity_display_name(card, label)
                    lines.append("")
                    lines.append(f"{_mk_hashes(heading_level + 1)} {name}")
                    _render_writer_entity_card(lines, card, entity_kind="locations")
            elif lore_ok:
                lines.append("_（无地点实体）_")
            if lore_ok:
                _render_writer_lore_unlocked(lines, lore_unlocked, heading_level)
            continue

        if not isinstance(bucket, dict) or not bucket:
            continue
        emitted = True
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {label}")
        for _, card in bucket.items():
            if not isinstance(card, dict):
                continue
            name = _entity_display_name(card, label)
            lines.append("")
            lines.append(f"{_mk_hashes(heading_level + 1)} {name}")
            _render_writer_entity_card(lines, card, entity_kind=key)

    known_keys = {k for k, _ in type_specs}
    unknown = {k: v for k, v in value.items() if k not in known_keys and isinstance(v, dict) and v}
    if unknown:
        emitted = True
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} 其他实体类型")
        for uk, bucket in unknown.items():
            if isinstance(bucket, dict):
                for _, card in bucket.items():
                    if isinstance(card, dict):
                        lines.append("")
                        lines.append(f"{_mk_hashes(heading_level + 1)} {_entity_display_name(card, uk)}")
                        _render_writer_entity_card(lines, card, entity_kind=uk)
    if not emitted:
        lines.append("_（无活跃实体）_")


def _chapter_heading_label(chapter_val: Any) -> str:
    """将章节号格式化为「第N章」作 bullet 标签。"""
    if chapter_val is None:
        return "章节"
    s = str(chapter_val).strip()
    if not s:
        return "章节"
    if s.startswith("第") and "章" in s:
        return s
    try:
        n = int(float(s))
        return f"第{n}章"
    except (TypeError, ValueError):
        return f"第{s}章" if s.isdigit() else s


def _render_recent_track_writer(lines: List[str], v: Any, indent: str = "  ") -> None:
    """
    最近追踪：合并「章节」+「事件」为一条「**第N章**：事件正文」；
    不再单独输出「章节」行；已有「第N章」键的 dict 按章键输出。
    """
    if v is None:
        return
    if isinstance(v, list):
        for idx, item in enumerate(v, 1):
            if isinstance(item, str):
                if item.strip():
                    lines.append(f"{indent}- {item.strip()}")
                continue
            if not isinstance(item, dict):
                lines.append(f"{indent}- {item}")
                continue
            ch = item.get("章节")
            ev = item.get("事件")
            rest = {kk: vv for kk, vv in item.items() if kk not in ("章节", "事件")}
            if ch is not None and ev is not None and str(ev).strip():
                label = _chapter_heading_label(ch)
                lines.append(f"{indent}- **{label}**：{ev}")
                for kk, vv in rest.items():
                    if vv is None or (isinstance(vv, str) and not vv.strip()):
                        continue
                    lines.append(f"{indent}- **{kk}**：{vv}")
                continue
            if ev is not None and str(ev).strip() and ch is None:
                lines.append(f"{indent}- **第{idx}章**：{ev}")
                for kk, vv in rest.items():
                    if vv is None or (isinstance(vv, str) and not vv.strip()):
                        continue
                    lines.append(f"{indent}- **{kk}**：{vv}")
                continue
            for kk, vv in item.items():
                if vv is None or (isinstance(vv, str) and not vv.strip()):
                    continue
                if kk == "章节":
                    continue
                lines.append(f"{indent}- **{kk}**：{vv}")
        return
    if isinstance(v, dict):
        d_chapter_keys = {
            kk: vv
            for kk, vv in v.items()
            if len(kk) >= 2
            and kk.startswith("第")
            and "章" in kk
            and vv is not None
            and not (isinstance(vv, str) and not vv.strip())
        }
        if d_chapter_keys:
            for kk in sorted(d_chapter_keys.keys()):
                lines.append(f"{indent}- **{kk}**：{d_chapter_keys[kk]}")
            for kk, vv in v.items():
                if kk in d_chapter_keys or kk in ("章节", "事件"):
                    continue
                if vv is None or (isinstance(vv, str) and not vv.strip()):
                    continue
                lines.append(f"{indent}- **{kk}**：{vv}")
            return
        ch, ev = v.get("章节"), v.get("事件")
        if ch is not None and ev is not None and str(ev).strip():
            label = _chapter_heading_label(ch)
            lines.append(f"{indent}- **{label}**：{ev}")
            for kk, vv in v.items():
                if kk in ("章节", "事件") or vv is None or (isinstance(vv, str) and not vv.strip()):
                    continue
                lines.append(f"{indent}- **{kk}**：{vv}")
            return
        _render_dict_as_bullets(lines, v, indent=indent)
        return
    if isinstance(v, str) and v.strip():
        lines.append(f"{indent}- {v.strip()}")


def _writer_entity_keys_to_omit(entity_kind: str) -> set[str]:
    """Writer 活跃实体卡片：按类型省略与三级标题重复的冗余字段。"""
    if entity_kind == "characters":
        return {"摘要"}
    if entity_kind in ("items", "factions", "locations"):
        return {"名称", "类型"}
    return set()


def _render_writer_entity_card(
    lines: List[str],
    card: Dict[str, Any],
    entity_kind: str = "",
) -> None:
    """实体卡片：与第4章一致，顶层键用 - **键**；嵌套 dict 用子 bullet。"""
    omit = _writer_entity_keys_to_omit(entity_kind)
    order_first = (
        "姓名", "名称", "重要度", "生命周期", "处境", "驱动", "实力", "身体", "关系", "固有属性",
        "最近追踪", "摘要", "描述", "状态", "持有者", "效果", "危险因素", "立场", "目标", "内容",
    )
    seen = set()
    for k in order_first:
        if str(k).startswith("_"):
            continue
        if k in omit:
            continue
        if k not in card:
            continue
        seen.add(k)
        v = card[k]
        if v is None or (isinstance(v, str) and not v.strip()):
            continue
        if k == "最近追踪":
            lines.append(f"- **{k}**：")
            _render_recent_track_writer(lines, v, indent="  ")
            continue
        if isinstance(v, dict):
            lines.append(f"- **{k}**：")
            _render_dict_as_bullets(lines, v, indent="  ")
        elif isinstance(v, list):
            lines.append(f"- **{k}**：")
            for line in v:
                if isinstance(line, dict):
                    _render_dict_as_bullets(lines, line, indent="  ")
                else:
                    lines.append(f"  - {line}")
        else:
            lines.append(f"- **{k}**：{v}")
    for k, v in card.items():
        if str(k).startswith("_"):
            continue
        if k in seen or k in omit:
            continue
        if v is None or (isinstance(v, str) and not v.strip()):
            continue
        if isinstance(v, dict):
            lines.append(f"- **{k}**：")
            _render_dict_as_bullets(lines, v, indent="  ")
        elif isinstance(v, list):
            lines.append(f"- **{k}**：")
            for line in v:
                lines.append(f"  - {line}")
        else:
            lines.append(f"- **{k}**：{v}")


def _render_volume_block_card(
    lines: List[str], data: Dict[str, Any], heading_level: int
) -> None:
    """「本块对应剧情块」：按「块身份 / 块目标 / 块末变化 / 期待调控」四段可读展开，突出 AI 关注点。"""
    if not data:
        lines.append("_（空对象）_")
        return

    def _clean(v: Any) -> bool:
        if v is None:
            return False
        if isinstance(v, str):
            return bool(v.strip())
        if isinstance(v, (list, dict)):
            return bool(v)
        return True

    def _group(title: str, pairs: List[Tuple[str, Any]]) -> None:
        shown = [(k, v) for k, v in pairs if _clean(v)]
        if not shown:
            return
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {title}")
        for k, v in shown:
            if isinstance(v, (dict, list)):
                lines.append(f"- **{k}**：")
                _render_writer_leaf_under_heading(lines, v, heading_level + 1)
            else:
                lines.append(f"- **{k}**：{str(v).strip()}")

    _group("块基本信息", [
        ("块序号", data.get("块序号")),
        ("块标题", data.get("块标题")),
        ("对应章节", data.get("对应章节")),
    ])
    _group("块故事", [
        ("块故事", data.get("块故事")),
    ])
    _group("主角与阻碍", [
        ("本块主角目标", data.get("本块主角目标")),
        ("关键阻碍", data.get("关键阻碍")),
        ("失败后果", data.get("失败后果")),
        ("段尾主角修为", data.get("主角修为锚点")),
    ])
    _group("块末局面", [
        ("局面变化", data.get("局面变化")),
        ("期待调控", data.get("期待调控")),
    ])

    mapped = {
        "块序号", "块标题", "对应章节",
        "块故事",
        "本块主角目标", "关键阻碍", "失败后果", "主角修为锚点",
        "局面变化", "期待调控",
    }
    for key, val in data.items():
        if key in mapped or not _clean(val):
            continue
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {key}")
        _render_writer_leaf_under_heading(lines, val, heading_level + 1)


def _render_role_list_cards(
    lines: List[str], data: List[Any], heading_level: int
) -> None:
    """核心配角设定：列表里每项一张卡片。"""
    if not data:
        lines.append("_（空列表）_")
        return
    for idx, item in enumerate(data, 1):
        if isinstance(item, dict):
            title = str(item.get("姓名") or item.get("名称") or f"配角{idx}").strip()
            lines.append("")
            lines.append(f"{_mk_hashes(heading_level)} {title}")
            _render_dict_as_bullets(lines, {k: v for k, v in item.items() if k not in ("姓名", "名称")})
        else:
            lines.append(f"- {item}")


def _render_block_outline_foreword_list(
    lines: List[str], value: Any, heading_level: int = 2
) -> None:
    """块纲 Agent：已落盘块纲中锚点章之前若干章的章节卡摘要（章节号/本章剧情/修为变化/章末钩子）。"""
    items = value if isinstance(value, list) else []
    if not items:
        lines.append("_（尚无已落盘块纲条目可供承接；请严格按「硬性章节范围」与卷块故事起笔。）_")
        return
    for item in items:
        if not isinstance(item, dict):
            continue
        chno = str(item.get("章节号", "") or "").strip() or "（未标注章节号）"
        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {chno}")
        plot = str(item.get("本章剧情", "") or "").strip()
        pwr = str(item.get("主角修为变化", "") or "").strip()
        hook = str(item.get("章末钩子", "") or "").strip()
        if plot:
            lines.append(f"- **本章剧情**：{plot}")
        if pwr:
            lines.append(f"- **主角修为变化**：{pwr}")
        if hook:
            lines.append(f"- **章末钩子**：{hook}")


def _extract_trace_synopsis_and_hooks(t: Dict[str, Any]) -> Tuple[str, List[str]]:
    """从单条 state trace 提取注入用「剧情摘要」与「遗留钩子」列表。"""
    trace_summary = t.get("trace_summary", {}) if isinstance(t.get("trace_summary"), dict) else {}
    cp = t.get("current_plot", {}) if isinstance(t.get("current_plot"), dict) else {}
    synopsis = str(
        t.get("chapter_synopsis", "")
        or trace_summary.get("本章情节", "")
        or cp.get("本章情节", "")
        or ""
    ).strip()

    hooks_raw = trace_summary.get("遗留钩子", [])
    hooks: List[str] = []
    if isinstance(hooks_raw, list):
        hooks = [str(h).strip() for h in hooks_raw if str(h).strip()]
    if not hooks:
        opening_refs = t.get("opening_reference", []) or []
        if isinstance(opening_refs, list):
            hooks = [str(x).strip() for x in opening_refs if str(x).strip()]
    return synopsis, hooks


def _render_recent_traces_slim(lines: List[str], value: Any, heading_level: int = 2) -> None:
    traces = value if isinstance(value, list) else []
    if not traces:
        lines.append("_（无最近状态追踪）_")
        return

    for t in traces:
        if not isinstance(t, dict):
            continue
        chapter_no = t.get("chapter")
        chapter_title = str(t.get("chapter_title", "") or "").strip()
        ch_label = _chapter_heading_label(chapter_no)
        synopsis, hooks = _extract_trace_synopsis_and_hooks(t)

        lines.append("")
        lines.append(f"{_mk_hashes(heading_level)} {ch_label} {chapter_title}".strip())

        if synopsis:
            lines.append(f"- **剧情摘要**：{synopsis}")
        if hooks:
            if len(hooks) == 1:
                lines.append(f"- **遗留钩子**：{hooks[0]}")
            else:
                lines.append("- **遗留钩子**：")
                for hook in hooks:
                    lines.append(f"  - {hook}")


FIELD_NOTES: Dict[str, str] = {
    "目标章节号": "当前需要生成/处理的章节编号。优先用于约束时序与承接位置。",
    "字数要求": "本章正文字数硬区间（最少～最多）与目标字数。写作前按场景拆分预算，完稿须落在区间内并贴近目标。",
    "本章章节卡": "剧情规划落盘的当前章章节卡（本章剧情等）。有内容时作为正文主线；勿写成规划复述。",
    "本章块内写作指引": "无章节卡时：本章在块内的前/中/末段位置提示，避免一章赶完整块。",
    "审稿意见": "上一轮质量反馈。建议逐条对照修正，避免重复问题。",
    "问题正文": "上一轮生成的问题正文（与审稿意见配套）。供参考，理解问题所在段落。",
    "用户剧情参考": "作者在空白章界面填写的本章剧情意图。写作时须优先落实，可与块故事并存但以本区为作者显式指定方向。",
    "块纲": "当前块的目标、冲突、事件与伏笔计划。写作时以此为主约束；章节列表可能被截断为从当前章起的连续若干条，仍须严格对齐当前章对应条目。",
    "章节细纲": "本章结构化写作计划。建议按场景顺序执行并保证结尾落点。",
    "活跃实体": "当前可动用角色/阵营/要素。优先保持状态、能力、关系一致。",
    "终结实体警告": "已终结实体提醒：按角色/地点/物品/阵营分节列出（按终结章新→旧，可设条数上限+溢出说明）。",
    "已解锁世界秘闻": "可安全引用的世界设定信息。Writer 注入时合并于「# 活跃实体」内、紧接在「## 地点」之后，以「## 已解锁世界秘闻」分节展示。",
    "最近状态追踪": "完整正文窗口起点之前最近 N 章的状态账本；每条仅含剧情摘要与遗留钩子。",
    "前文列表": "已落盘块纲「章节列表」中、锚点章之前连续若干章的规划摘要（章节号/本章剧情/主角修为变化/章末钩子）；块纲 Agent 用其承接节拍与修为阶梯，避免与已规划章节重复。",
    "大纲": "全书宏观约束。用于校验本章不偏离主设定与主路线。",
    "本卷基本信息": "当前卷范围与节拍信息。块纲应视其为卷级约束，并将本块写成对应节拍的扩写稿。",
    "前文内容": "最近 N 章完整正文（不含当前章）。完整正文窗口起点之前的章节由「最近状态追踪」承接。",
    "写作风格": "语言风格档位（口语化/克制纪实等）。仅调节语气与句长，不得用旁白复述注入文档；须服从【语感与节奏】硬约束。",
    "章节正文": "待评估/处理的正文文本主体。",
    "章节内容": "用于状态更新的正文输入。",
    "冷却实体摘要": "Writer：生命周期为「冷却/冷藏」的实体，按类型分节列出（一句话摘要：名称、上次出现章、状态、位置等）。",
    "上章摘要": "上一章核心信息摘要，用于连续性校验。",
    "生成要求": "大纲生成任务的硬性要求集合，优先级高。",
    "最大跨越章节数": "块纲粒度约束，避免单块跨章过大。",
    "活跃实体摘要": "活跃实体 ID → 概要小对象，便于本卷/本块规划出场与资源分配。",
    "未回收伏笔": "当前伏笔账本中待展开/待回收条目，供本卷/本块节奏与钩子对齐。",
    "当前卷名": "卷纲 Agent：需要拆解的卷名。与大纲「卷结构」中的某个 key 对应。",
    "当前卷章节范围": "卷纲 Agent：所有块「对应章节」合计应等于此区间，不重不漏。",
    "本块对应剧情块": "当前章所在块的「卷剧情块」单条对象（块故事/目标/阻碍/锚点/局面变化/期待调控）；无块纲产出时不会注入。",
    "章节号列表预览条数": "块纲 Agent：不把整段区间所有章号塞进注入；只展示从锚定章起的连续 N 个章号作为规划锚点（仍要求输出覆盖完整区间）。",
    "块纲章节列表预览条数": "已弃用：正文 Agent 请用「本章章节卡」。开启后易泄露后续章剧情导致抢戏。",
    "剧情块序号": "当前块在卷纲「卷剧情块」列表中的位置，避免中段高潮误写到首块。",
    "前序剧情块提要": "上一块的块故事简述，避免越界重复上一块的核心推进。",
    "后续剧情块提要": "下一块的块故事简述，避免超前吞掉下一块的核心推进。",
    "段尾主角修为": "本次最末章末需对齐的修为档位；与卷纲块锚点一致。",
    "类型": "小说类型，来自问卷「二、类型与风格.主类型」。",
    "主题": "核心主题/一句话卖点，影响故事基调与主矛盾。",
    "总章节数": "大纲「卷结构」章节合计必须等于此值。",
    "主角详细设定": "主角的初始状态、动机、性格等核心档案；大纲需严格以此为依据。",
    "故事起点": "卷 1「本卷故事」入卷局面依据。",
    "故事终点": "终卷「本卷故事」卷末局面与「全书故事」终局依据。",
    "核心配角设定": "用户指定的必须出场配角与关系；大纲不可擅改。",
    "分卷阶段": "用户对分卷阶段的粗略规划，影响卷结构分配。",
    "核心世界观规则": "必进「世界背景」或「力量体系」的硬规则。",
    "力量体系类型提示": "力量体系命名与结构方向。",
    "主角成长节奏": "决定各卷修为跨度分配（慢热/均衡/快节奏/默认）。",
    "角色命名风格": "命名风格硬约束。",
    "禁用名字": "严禁在本书中出现的名字。",
    "不想出现的元素": "绝对禁止的设定/剧情元素。",
    "频道定位": "风格调节用的频道定位（男频/女频等）。",
    "感情线比重": "感情线在主线中的占比基调。",
    "反派层次": "反派结构基调（单派/多方/组织化等）。",
    "伏笔密度": "伏笔与悬念密度基调。",
    "AI分析备注": "AI 补充洞察，风格/方向提示但不覆盖硬规则。",
}


def _append_notes(lines: List[str], ordered_keys: List[str]) -> None:
    """保留占位：曾用于把 FIELD_NOTES 追加到注入 Markdown，当前关闭。"""
    return
