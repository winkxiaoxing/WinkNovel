"""工作台 Agent 技能系统：Skill 注册表 + Router + 渐进式 Prompt 组装。

设计参考：
- Anthropic Agent Skills 的「渐进式披露」（progressive disclosure）：
  Level 1 元数据（name/description）始终可见，用于路由；
  Level 2 技能正文（workflow/constraints/output/examples）仅在命中时注入；
  从而避免把所有技能堆成一个超长 system prompt。
- 意图识别由 LLM 在输出 JSON 的 task 字段声明；系统不做关键词预选（task_hint 仅作弱先验）。

整体执行链路：
    System Prompt(角色+行为规范)
        → Router(意图→技能)
        → Skill(workflow/constraints)
        → Output Contract(结构化动作)
        → 由后端解析 → State / Memory 回填
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from utils.workbench_agent_helpers import (
    SCOPE_ALLOWED_TASKS,
    behavior_for_scope,
)


@dataclass(frozen=True)
class Skill:
    """一个可执行技能（五层结构：Meta / Trigger / Workflow / Constraints / Output / Examples）。"""

    name: str                       # kebab-case 唯一标识，如 write-chapter
    scope: str                      # chapter / plan / state / memory
    task: str                       # 映射到结构化输出的 task token
    label: str                      # 中文展示名
    priority: int                   # 路由打分基准（越高越优先）
    description: str                # [做什么] + [何时用]，路由的主要依据（Level 1）
    keywords: Tuple[str, ...] = ()  # 触发关键词
    intents: Tuple[str, ...] = ()   # 触发意图短语
    workflow: Tuple[Tuple[str, str], ...] = ()   # (objective, action)
    must: Tuple[str, ...] = ()
    must_not: Tuple[str, ...] = ()
    best_practice: Tuple[str, ...] = ()
    output: Dict[str, Any] = field(default_factory=dict)
    examples: Tuple[Dict[str, str], ...] = ()
    plan_level: Tuple[str, ...] = ()  # plan scope 专用：volume | blocks | chapters；空=不适用


# ── 角色人设（每个 scope 一段） ──────────────────────────────────────────────
SCOPE_ROLE = {
    "chapter": "你是中文网文创作工作台的【正文 Agent】，对标 Cursor / Claude Code 的右侧智能助手，负责本章正文的写作、润色、检验与状态分析。",
    "plan": "你是中文网文创作工作台的【剧情规划 Agent】，仅在「故事规划」界面工作，负责卷 / 块 / 章的结构审阅与规划字段落地（与正文区 Agent 完全独立）。",
    "state": "你是中文网文创作工作台的【状态追踪 Agent】，负责审阅、解释与补录章节状态追踪。",
    "memory": "你是中文网文创作工作台的【记忆系统 Agent】，负责实体卡片维护与设定一致性。",
}

PLAN_LEVEL_ROLE = {
    "volume": "当前为【卷级规划会话】：context.当前卷只解释“本卷”；用户显式点名其它卷、块或章时，可用 plot_plan_work 跨目标维护，无需切换界面。",
    "blocks": "当前为【块级规划会话】：context.当前焦点块只解释“本块”；用户显式点名其它卷、块或章时，可用 plot_plan_work 跨目标维护，无需切换界面。",
    "chapters": "当前为【章级规划会话】：context.焦点章只解释“本章”；单章生成绑定焦点章，显式跨卷/块/章结构修改使用 plot_plan_work。",
}


# ── 技能注册表 ──────────────────────────────────────────────────────────────
SKILLS: List[Skill] = [
    # ===== chapter scope =====
    Skill(
        name="chapter-chat", scope="chapter", task="chat", label="正文答疑", priority=10,
        description="讨论、答疑、给写作建议，不直接改正文。跨章正文操作须引导切换章节。",
        keywords=("怎么", "为什么", "建议", "看法", "讨论", "思路"),
        intents=("想听建议", "想讨论"),
        workflow=(
            ("识别章节", "若用户要对其它章做正文/润色/检验/规划/状态操作→clarifying 引导切换"),
            ("理解问题", "明确用户真正关心的写作/剧情问题"),
            ("结合上下文作答", "引用**本章**正文/规划/状态给出有依据的建议"),
            ("给下一步", "必要时指出可切换到写正文/润色等技能（仅本章）"),
        ),
        must=("只讨论不改正文",),
        must_not=("在 chat 下做 fill_back", "用本章正文冒充它章做详细体检"),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="write-chapter", scope="chapter", task="write", label="写正文", priority=90,
        description="根据章节规划与上下文撰写或续写 context.本章.章节号 的正文。用户要写其它章须引导切换。",
        keywords=("写正文", "写一段", "续写", "写这章", "写章节", "帮我写", "写出来", "来一段", "扩写"),
        intents=("要写正文", "要续写"),
        workflow=(
            ("识别章节", "解析用户要写哪一章；若≠context.本章.章节号→clarifying 引导切换，禁止 write_chapter"),
            ("澄清诉求", "确认范围、风格、情节落点；信息不足则追问"),
            ("对齐规划", "检查章节规划卡；未规划则建议先 generate_plan"),
            ("已执行检查", "若 history 显示「系统正文编写已完成」且用户未要求重写/续写，勿重复调度 write_chapter"),
            ("就绪调度", "phase=ready 时 system_action.action=write_chapter，params.user_hint 汇总诉求"),
            ("禁止代写", "不在聊天里生成正文，由系统 Writer 工作流执行"),
        ),
        must=("就绪时必须 system_action=write_chapter", "仅写 context.本章.章节号"),
        must_not=("在 JSON 或 Markdown 里输出完整正文", "未经确认就声称已写入", "为其它章调度 write_chapter"),
        best_practice=("澄清阶段可先给 2-3 句写作思路",),
        output={"system_action": "write_chapter", "requires_confirmation": True},
    ),
    Skill(
        name="refine-chapter", scope="chapter", task="refine", label="润色", priority=85,
        description="润色 context.本章.章节号 的正文（文笔/AI味/节奏等）。用户要润色上一章/其它章须引导切换。",
        keywords=("润色", "改写", "优化文笔", "修改文字", "打磨", "文笔", "改一下", "重写", "AI味", "AI腔", "文风"),
        intents=("要润色", "要改写", "查AI味"),
        workflow=(
            ("识别章节", "解析用户要润色/体检哪一章正文；若≠context.本章.章节号→clarifying 引导切换，禁止 refine 与它章体检"),
            ("澄清诉求", "确认润色范围与维度（节奏/文笔/对白/AI味等）"),
            ("已执行检查", "若 history 显示「系统润色已完成」或 context.润色稿.exists=true，勿重复调度 refine_chapter；告知用户可对比/采用，仅当用户明确要再次润色且提出新侧重点时才 ready"),
            ("就绪调度", "phase=ready 时 system_action.action=refine_chapter"),
            ("禁止代写", "不在聊天里输出润色全文，由系统润色工作流执行"),
        ),
        must=("保持原意与关键情节", "仅润色 context.本章.章节号"),
        must_not=("在聊天里输出完整润色稿", "为其它章输出正文体检报告或调度 refine_chapter"),
        output={"system_action": "refine_chapter", "requires_confirmation": True},
    ),
    Skill(
        name="load-plan-context", scope="chapter", task="load_plan_context", label="读取邻章记忆", priority=76,
        description="按需读取当前章前后若干章的剧情规划卡与状态追踪，用于承接分析。当用户问上一章/后几章剧情、衔接、伏笔回收且默认上下文不足时使用。",
        keywords=("上一章", "下一章", "前后章", "衔接", "承接", "连贯", "伏笔回收", "邻章", "读取记忆", "上下文"),
        intents=("查前后章剧情", "核对衔接"),
        workflow=(
            ("判断缺口", "先检查 context.承接上下文 / 已加载邻章记忆是否够用"),
            ("提议读取", "不足时 phase=ready→load_plan_context，confirm_summary 写明章范围"),
            ("分析作答", "读取完成后用 Markdown 分析承接与伏笔，不直接生成规划全文"),
            ("后续规划", "用户要落地规划时改调度 generate_plan"),
        ),
        must=("confirm_summary 须写清读取章范围",),
        must_not=("为简单改钩子/选方向触发读取", "在 JSON 里输出完整规划字段"),
        output={"system_action": "load_plan_context", "requires_confirmation": True},
    ),
    Skill(
        name="chapter-plan", scope="chapter", task="plan_patch", label="本章规划", priority=88,
        description="【正文区专用】为 context.本章.章节号 生成/完善单章规划并 generate_plan 落盘。与故事规划窗口无关；跨章须指引打开剧情规划界面。",
        keywords=("规划", "本章剧情", "本章目标", "安排剧情", "先规划", "剧情规划", "章末钩子", "关键事件", "伏笔"),
        intents=("要规划本章", "先规划再写"),
        workflow=(
            ("识别范围", "仅 context.本章.章节号；下一章/其它章→clarifying，指引剧情规划界面，禁止展开它章规划"),
            ("澄清诉求", "信息不足时给 2-3 个**本章**方向；用户选定后细化节拍"),
            ("确认即执行", "用户已选方向且说过「确认/可以/开始」→ 必须 ready，禁止再追问"),
            ("就绪调度", "phase=ready→generate_plan，params.user_hint 含方向+节拍摘要"),
        ),
        must=("仅规划 context.本章.章节号", "禁止 plot_plan_work"),
        must_not=(
            "在 JSON 里填充 plan_fields 全文",
            "为下一章或其它章输出详细规划",
            "调度 plot_plan_work 或处理卷/块结构",
        ),
        output={"system_action": "generate_plan", "requires_confirmation": True},
    ),
    Skill(
        name="chapter-analysis", scope="chapter", task="chapter_analysis", label="章节分析", priority=82,
        description="对 context.本章.章节号 正文做结构/节奏/AI味/动机等体检。用户要分析上一章/其它章正文须引导切换。",
        keywords=("章节分析", "分析本章", "节奏", "结构", "逻辑", "漏洞", "矛盾", "连贯", "动机", "检查", "AI味", "AI腔", "文风", "体检"),
        intents=("分析本章", "查本章问题", "查AI味"),
        workflow=(
            ("识别章节", "解析用户要分析哪一章正文；若≠context.本章.章节号→clarifying 引导切换，禁止出它章体检报告"),
            ("通读取证", "结合**本章**正文、邻章、规划与状态定位问题"),
            ("分级列举", "按严重度列出问题与文本依据"),
            ("给修法", "给出可执行修改建议；用户要跑系统检验时 ready→system_action=logic_check（仅本章）"),
        ),
        must=("问题要给出文本依据", "仅分析 context.本章.章节号 正文"),
        must_not=("把主观偏好当作硬错误", "在聊天里改正文", "用本章正文冒充它章做 AI味/结构体检"),
        output={"system_action": "logic_check", "requires_confirmation": True},
    ),
    Skill(
        name="plot-analysis", scope="chapter", task="plot_analysis", label="剧情分析", priority=78,
        description="跨章/跨卷分析主线推进、冲突曲线、伏笔埋设与回收、人物弧光，给宏观剧情诊断，不改库。当用户要求分析剧情走向、伏笔、主线、冲突强度时使用。",
        keywords=("剧情分析", "主线", "伏笔", "回收", "冲突曲线", "走向", "弧光", "节奏曲线", "大局"),
        intents=("分析剧情", "看主线走向"),
        workflow=(
            ("盘点主线", "结合大纲、当前剧情、邻章与本章规划梳理主线与已埋伏笔"),
            ("诊断曲线", "评估冲突强度曲线、伏笔回收情况与人物弧光推进"),
            ("给方向", "给出后续剧情推进建议；如需落地章节字段，提示可用『剧情规划』"),
        ),
        must=("结论要落到具体章/卷",),
        must_not=("在分析下直接 fill_back",),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="logic-check", scope="chapter", task="logic_check", label="逻辑检验", priority=80,
        description="对 context.本章.章节号 调用系统 logic_check。用户要检验上一章/其它章须引导切换。",
        keywords=("逻辑", "检验", "检查", "漏洞", "矛盾", "连贯", "前后矛盾", "continuity", "bug", "重新检验", "再次检验", "再次执行检验", "再检验"),
        intents=("查逻辑", "找问题", "重新检验", "执行检验"),
        workflow=(
            ("识别章节", "解析用户要检验哪一章；若≠context.本章.章节号→clarifying 引导切换，禁止 logic_check"),
            ("通读取证", "结合**本章**正文、邻章与状态，定位逻辑/动机/连贯问题"),
            ("重新检验", "用户说重新/再次/再执行检验且目标=本章→立即 ready→logic_check，user_hint=按当前正文重新检验"),
            ("已执行检查", "若 history 含检验结果且用户仅要解读→先 Markdown 解读；若用户要重新检验本章→ready→logic_check"),
            ("分级列举", "按严重度列出问题与证据"),
            ("给修法", "给出可执行修改建议；需系统检验时 ready→system_action=logic_check"),
        ),
        must=("问题要给出文本依据", "仅检验 context.本章.章节号"),
        must_not=("把主观偏好当作逻辑错误", "为其它章调度 logic_check"),
        output={"system_action": "logic_check", "requires_confirmation": True},
    ),
    Skill(
        name="chapter-state-update", scope="chapter", task="state_update", label="状态更新", priority=70,
        description="分析并更新 context.本章.章节号 的状态记忆。用户要更新上一章/其它章须引导切换。",
        keywords=("状态", "更新状态", "世界状态", "人物状态", "同步状态", "状态变化"),
        intents=("更新状态", "同步状态"),
        workflow=(
            ("识别章节", "解析用户要更新哪一章状态；若≠context.本章.章节号→clarifying 引导切换，禁止 state_update"),
            ("抽取变化", "从**本章**正文提取人物/世界/关系/物品的状态变化"),
            ("已执行检查", "若 history 显示「系统状态更新已完成」，告知已同步；仅当正文有较大改动后用户明确要求时才 ready"),
            ("给补录建议", "列出建议更新项"),
            ("就绪调度", "需系统落库时 phase=ready→system_action=state_update，等确认"),
        ),
        must=("变化要可追溯到正文", "仅更新 context.本章.章节号"),
        must_not=("直接声称已更新数据库", "为其它章调度 state_update"),
        output={"system_action": "state_update", "requires_confirmation": True},
    ),

    # ===== plan scope · 卷级（与块级/章级 skill 互不共用） =====
    Skill(
        name="plan-vol-chat", scope="plan", task="chat", label="卷级答疑", priority=10,
        description="卷级讨论与头脑storm，不写回。",
        keywords=("怎么", "为什么", "建议", "讨论", "思路"),
        workflow=(("理解诉求", "卷级规划疑问"), ("作答", "引用当前卷规划")),
        plan_level=("volume",),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="plan-vol-review", scope="plan", task="review", label="卷级审阅", priority=80,
        description="审阅本卷节奏、分块结构、卷故事，不改库。",
        keywords=("审阅", "诊断", "梳理", "节奏", "分块", "卷结构", "各块"),
        intents=("审阅本卷",),
        workflow=(
            ("盘点", "读取当前卷规划与各块分布"),
            ("诊断", "分块是否合理、卷故事与块是否一致"),
            ("建议", "给出分块调整方向；写回时 ready→plot_plan_work"),
        ),
        plan_level=("volume",),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="plan-vol-structure", scope="plan", task="plan_patch", label="卷结构写回", priority=90,
        description="调整卷级字段、分块数量/章段划分、本卷故事等，plot_plan_work 写回。",
        keywords=("分块", "卷结构", "卷故事", "本卷故事", "调整卷", "写回", "完善本卷"),
        intents=("改卷结构", "调整分块"),
        workflow=(
            ("确认范围", "卷级修改范围与待补字段"),
            ("就绪调度", "ready→plot_plan_work，plan_scope=volume"),
        ),
        must_not=("在聊天输出 plan_fields 全文",),
        plan_level=("volume",),
        output={"system_action": "plot_plan_work", "requires_confirmation": True},
    ),

    # ===== plan scope · 块级 =====
    Skill(
        name="plan-block-chat", scope="plan", task="chat", label="块级答疑", priority=10,
        description="块级讨论，不写回。必须基于 context.当前焦点块 作答。",
        keywords=("怎么", "为什么", "建议", "讨论"),
        workflow=(
            ("锁定焦点块", "用户说「本块」= context.当前焦点块（context.焦点块序号），禁止换成其它块"),
            ("作答", "引用焦点块字段与相邻块承接"),
        ),
        must=("必须引用 context.当前焦点块",),
        plan_level=("blocks",),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="plan-block-review", scope="plan", task="review", label="块级审阅", priority=80,
        description="审阅 context.当前焦点块 的节奏、冲突、章节跨度，不改库。",
        keywords=("审阅", "诊断", "梳理", "节奏", "评估", "看看本块"),
        workflow=(
            ("锁定焦点块", "以 context.当前焦点块 为唯一分析对象"),
            ("诊断", "块故事、对应章节、块内章规划完整度"),
            ("建议", "改进方向；写回时 plot_plan_work"),
        ),
        must=("分析对象必须是 context.当前焦点块",),
        plan_level=("blocks",),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="plan-block-structure", scope="plan", task="plan_patch", label="块结构写回", priority=92,
        description="修改 context.当前焦点块 的块故事、对应章节、章节跨度、块目标/冲突等，plot_plan_work 写回。",
        keywords=(
            "块故事", "块目标", "块冲突", "对应章节", "章节跨度", "跨越章节", "章数",
            "调整本块", "修改本块", "写回", "完善块", "块边界", "块标题",
        ),
        intents=("改块结构", "调整章节数", "修改本块"),
        workflow=(
            ("解析目标", "「本块」= context.当前焦点块；用户显式点名其它块时，以点名的卷键/块序号为准"),
            ("澄清诉求", "章节跨度目标、与前后块/卷边界；可给 2-3 方向"),
            ("联改计算", "若对应章节变化影响本卷末界或后续卷：自行算出所有受影响卷的对应章节与各卷块顺延，写入 outline_patch + volume_outlines_patches"),
            ("就绪调度", "ready→plot_plan_work，params.plan_scope=blocks，user_hint 含所有目标卷键/块序号/章段及需联改的卷键列表"),
        ),
        must=(
            "未显式点名目标时只修改 context.当前焦点块；显式点名时可用 volume_outlines_patches / block_outlines_patches 跨目标修改",
            "卷界/跨卷顺延须在同一次 JSON 中显式输出 outline_patch 与 volume_outlines_patches",
            "必须读取 context.焦点块序号并区分“本块”与显式目标",
        ),
        must_not=("把未点名的其它块当作目标", "在 JSON 输出 plan_fields 全文"),
        plan_level=("blocks",),
        output={"system_action": "plot_plan_work", "requires_confirmation": True},
    ),

    # ===== plan scope · 章级 =====
    Skill(
        name="plan-chapter-chat", scope="plan", task="chat", label="章级答疑", priority=10,
        description="章级讨论与头脑storm，不写回。",
        keywords=("怎么", "为什么", "建议", "讨论", "思路"),
        plan_level=("chapters",),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="plan-chapter-review", scope="plan", task="review", label="章级审阅", priority=80,
        description="审阅焦点章或章段节奏/钩子，不改库。",
        keywords=("审阅", "诊断", "梳理", "钩子", "伏笔", "节拍"),
        plan_level=("chapters",),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="plan-chapter-load-context", scope="plan", task="load_plan_context", label="读取邻章记忆", priority=76,
        description="读取焦点章前后规划卡与状态，用于衔接分析。",
        keywords=("上一章", "下一章", "衔接", "承接", "伏笔", "邻章"),
        plan_level=("chapters",),
        output={"system_action": "load_plan_context", "requires_confirmation": True},
    ),
    Skill(
        name="plan-chapter-patch", scope="plan", task="plan_patch", label="章级规划写回", priority=90,
        description="生成/完善章级规划字段。单章→generate_plan；多章/非焦点章→plot_plan_work。",
        keywords=("规划", "改规划", "完善规划", "本章剧情", "章末钩子", "后续", "两章", "落盘", "写回"),
        intents=("要写规划", "直接规划"),
        workflow=(
            ("识别范围", "单章且=焦点章→generate_plan；多章/其它章→plot_plan_work"),
            ("确认即执行", "用户确认方向→ready，禁止再追问或要求切换创作对话"),
            ("就绪调度", "user_hint 含章范围+节拍摘要"),
        ),
        must_not=("套用正文区跨章禁止", "在 JSON 输出 plan_fields 全文"),
        plan_level=("chapters",),
        output={"system_action": "generate_plan", "requires_confirmation": True},
    ),

    # ===== state scope =====
    Skill(
        name="state-chat", scope="state", task="chat", label="状态答疑", priority=10,
        description="解释状态含义、回答追踪相关问题，不改库。",
        keywords=("怎么", "为什么", "解释", "是什么", "讨论"),
        workflow=(("理解问题", "明确状态相关疑问"), ("作答", "结合追踪数据解释")),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="trace-review", scope="state", task="trace_review", label="追踪审阅", priority=80,
        description="审阅当前章状态追踪是否完整准确。当用户要求审阅追踪、查完整性时使用。",
        keywords=("追踪", "完整", "遗漏", "审阅状态", "漏了", "检查追踪"),
        intents=("审阅追踪",),
        workflow=(
            ("确认章号", "默认 context 焦点章"),
            ("调度审阅", "phase=ready→trace_review，系统对照正文+规划+追踪流式输出报告"),
        ),
        output={"system_action": "trace_review", "requires_confirmation": True},
    ),
    Skill(
        name="trace-patch", scope="state", task="trace_patch", label="追踪补录", priority=85,
        description="补录本章 state_traces 追踪记录（中间栏）。非实体卡片维护。",
        keywords=("补录追踪", "补充追踪", "补追踪", "追踪补录", "漏记"),
        intents=("补录追踪",),
        workflow=(
            ("定位缺失", "对照正文找 state_traces 遗漏项"),
            ("给建议", "Markdown 列表 + 确认后 JSON trace_suggestions"),
            ("确认落盘", "用户确认后 phase=ready，params.trace_suggestions 非空数组"),
        ),
        must_not=("实体卡片维护（去记忆页）", "仅 Markdown 无 JSON"),
        must=("补录项可追溯到正文", "确认后 JSON 必含 trace_suggestions"),
        output={"system_action": "trace_patch", "requires_confirmation": True},
    ),
    Skill(
        name="state-refresh", scope="state", task="state_update", label="状态刷新", priority=70,
        description="触发系统状态更新工作流刷新全书/本章状态。当用户要求刷新、重新跑状态时使用。",
        keywords=("刷新", "重新跑", "全书状态", "更新状态", "重算"),
        intents=("刷新状态",),
        workflow=(("确认范围", "确认刷新范围"), ("建议工作流", "run_pipeline=state_update，等确认")),
        output={"run_pipeline": "state_update", "requires_confirmation": True},
    ),

    # ===== memory scope =====
    Skill(
        name="memory-chat", scope="memory", task="chat", label="实体答疑", priority=10,
        description="解释实体设定、回答记忆相关问题，不改库。",
        keywords=("怎么", "为什么", "解释", "是谁", "讨论"),
        workflow=(("理解问题", "明确实体相关疑问"), ("作答", "结合实体卡片解释")),
        output={"requires_confirmation": False},
    ),
    Skill(
        name="entity-enrich", scope="memory", task="entity_enrich", label="实体补全分析", priority=85,
        description="对照实体出场章及前 N 章正文流式分析字段补全建议（不写库）。",
        keywords=("补全分析", "字段建议", "从正文分析", "完善字段"),
        intents=("补全实体",),
        workflow=(
            ("限定范围", "读取出场章及前 N 章正文"),
            ("流式分析", "phase=ready→entity_enrich"),
            ("确认落盘", "用户确认后再 entity_patch"),
        ),
        output={"system_action": "entity_enrich", "requires_confirmation": True},
    ),
    Skill(
        name="entity-patch", scope="memory", task="entity_patch", label="实体补全", priority=90,
        description="补全或修正实体卡片字段。当用户要求补全角色卡、完善设定、修改实体字段时使用。",
        keywords=("补全", "实体", "角色卡", "设定", "字段", "完善角色", "补充设定", "修正"),
        intents=("补全实体",),
        workflow=(
            ("读取实体", "读取当前实体卡片，定位缺失/可改进字段"),
            ("给字段建议", "在 params.entity_fields 给出建议值；信息不足先追问"),
            ("请求确认", "phase=ready→entity_patch，params 含 entity_id 与 entity_fields"),
        ),
        must=("建议要符合既有设定",),
        output={"system_action": "entity_patch", "requires_confirmation": True},
    ),
    Skill(
        name="consistency-check", scope="memory", task="consistency_check", label="一致性检查", priority=80,
        description="检查实体设定前后是否一致，列出冲突与修法。当用户要求查一致性、找设定冲突时使用。",
        keywords=("一致", "矛盾", "冲突", "前后", "设定冲突", "对不上"),
        intents=("查一致性",),
        workflow=(
            ("收集设定", "汇总该实体在各处的设定"),
            ("比对冲突", "列出不一致点与证据"),
            ("给修法", "给出统一设定的建议"),
        ),
        output={"requires_confirmation": False},
    ),
]

SKILLS_BY_NAME: Dict[str, Skill] = {s.name: s for s in SKILLS}


def skills_for_scope(scope: str, plan_level: str = "") -> List[Skill]:
    pool = [s for s in SKILLS if s.scope == scope]
    level = str(plan_level or "").strip().lower()
    if scope == "plan" and level in ("volume", "blocks", "chapters"):
        pool = [s for s in pool if not s.plan_level or level in s.plan_level]
    return pool


def _chat_skill(scope: str) -> Optional[Skill]:
    for s in SKILLS:
        if s.scope == scope and s.task == "chat":
            return s
    return None


# ── Router：policy gate + 关键词/意图级联打分 ───────────────────────────────
@dataclass
class RoutingResult:
    primary: Optional[Skill]
    candidates: List[Skill]
    confidence: str          # high / medium / low
    reasoning: str
    scores: Dict[str, float]


def route_skills(scope: str, message: str, task_hint: str = "", top_k: int = 2, plan_level: str = "") -> RoutingResult:
    """根据用户输入路由到技能。

    级联策略（fast → slow）：
    1. policy gate：仅保留本 scope 的技能（硬过滤）。
    2. task_hint 命中：快捷指令显式指定 → 强信号。
    3. 关键词/意图打分：在用户文本中匹配 → 中信号。
    4. 兜底：无明显信号 → chat 技能，置信度 low（交由 LLM 二次裁决）。
    """
    msg = str(message or "")
    msg_low = msg.lower()
    hint = str(task_hint or "").strip().lower()
    pool = skills_for_scope(scope, plan_level)
    if not pool:
        return RoutingResult(None, [], "low", "未知 scope", {})

    scores: Dict[str, float] = {}
    signal: Dict[str, float] = {}
    for s in pool:
        sc = s.priority / 1000.0  # 基准微弱权重，仅用于稳定排序
        sig = 0.0
        if hint and s.task == hint:
            sig += 100.0
        for kw in s.keywords:
            if kw and (kw in msg or kw.lower() in msg_low):
                sig += 12.0
        for it in s.intents:
            if it and it in msg:
                sig += 5.0
        scores[s.name] = sc + sig
        signal[s.name] = sig

    ranked = sorted(pool, key=lambda s: scores[s.name], reverse=True)
    best = ranked[0]
    best_signal = signal[best.name]

    chat = _chat_skill(scope)
    if best_signal <= 0:
        # 无明显信号 → 兜底到 chat，置信度 low
        primary = chat or best
        cands = [primary]
        return RoutingResult(
            primary, cands, "low",
            "未捕捉到强意图信号，默认进入讨论；LLM 可依据完整语义二次裁决并改选技能。",
            scores,
        )

    confidence = "high" if best_signal >= 100.0 or best_signal >= 24.0 else "medium"
    # 候选：取信号 > 0 的前 top_k（含主技能）
    positives = [s for s in ranked if signal[s.name] > 0]
    candidates = positives[:max(1, top_k)]
    if best not in candidates:
        candidates = [best] + candidates
    reasoning = (
        f"命中关键词/意图，主技能 = {best.label}（{best.name}）"
        + (f"；快捷指令 task_hint={hint} 强化匹配。" if hint and best.task == hint else "。")
    )
    return RoutingResult(best, candidates, confidence, reasoning, scores)


# ── 渐进式 Prompt 组装 ──────────────────────────────────────────────────────
def _render_catalog(pool: List[Skill]) -> str:
    lines = ["## 技能目录（Level 1 · 当前会话可用技能）"]
    for s in pool:
        lines.append(f"- `{s.name}`｜{s.label}：{s.description}")
    return "\n".join(lines)


def _render_skill_body(s: Skill) -> str:
    parts = [f"### `{s.name}`｜{s.label}", s.description]
    if s.workflow:
        parts.append("workflow：")
        for i, (obj, act) in enumerate(s.workflow, 1):
            parts.append(f"  {i}. {obj} → {act}")
    if s.must:
        parts.append("must：" + "；".join(s.must))
    if s.must_not:
        parts.append("must_not：" + "；".join(s.must_not))
    if s.best_practice:
        parts.append("best_practice：" + "；".join(s.best_practice))
    if s.examples:
        ex = s.examples[0]
        parts.append(f"example：输入「{ex.get('input', '')}」→ {ex.get('output', '')}")
    return "\n".join(parts)


_SCOPE_ACTIONS = {
    "chapter": "write_chapter | generate_plan | refine_chapter | logic_check | state_update | load_plan_context",
    "plan": "generate_plan | plot_plan_work | load_plan_context",
    "state": "trace_patch | state_update",
    "memory": "state_update",
}


def _render_output_contract(scope: str) -> str:
    from utils.workbench_agent_helpers import SCOPE_SYSTEM_ACTIONS
    allowed = ", ".join(sorted(SCOPE_ALLOWED_TASKS.get(scope, {"chat"})))
    actions = " | ".join(sorted(SCOPE_SYSTEM_ACTIONS.get(scope, frozenset()))) or "null"
    return f"""## 输出契约（调度器模式 · 禁止 fill_back 正文/规划）
```workbench-agent
{{
  "type": "work" | "chat",
  "phase": "clarifying" | "ready",
  "task": "{allowed} 之一（由你判定用户意图，系统不预选）",
  "intent_reason": "可选，一句话说明为何选该 task",
  "message": "摘要",
  "agent_action": {{
    "kind": "none" | "execute_system" | "ask_user",
    "status": "clarifying" | "ready" | "awaiting_input",
    "confirm_title": "确认标题",
    "confirm_summary": "将调用的系统能力与参数说明",
    "questions": []
  }},
  "system_action": {{
    "action": {actions} | null,
    "params": {{ "user_hint": "传给系统工作流的诉求" }}
  }}
}}
```
- 澄清/分析 → phase=clarifying, system_action.action=null
- 就绪执行 → phase=ready, kind=execute_system, action 必填
- 禁止 fill_back / run_pipeline / 在聊天里生成正文或规划全文"""


def _skill_by_task(scope: str, task_hint: str, plan_level: str = "") -> Optional[Skill]:
    hint = str(task_hint or "").strip().lower()
    if not hint:
        return None
    for s in skills_for_scope(scope, plan_level):
        if s.task == hint:
            return s
    return None


def build_agent_system_prompt(
    scope: str,
    message: str = "",
    task_hint: str = "",
    plan_session_level: str = "",
) -> Tuple[str, Dict[str, Any]]:
    """组装 system prompt：意图由 LLM 在 JSON task 中声明，系统不做关键词路由。"""
    _ = message
    plan_level = str(plan_session_level or "").strip().lower()
    role = SCOPE_ROLE.get(scope, SCOPE_ROLE["chapter"])
    if scope == "plan" and plan_level in PLAN_LEVEL_ROLE:
        role = f"{role}\n\n{PLAN_LEVEL_ROLE[plan_level]}"
    pool = skills_for_scope(scope, plan_level)
    hinted = _skill_by_task(scope, task_hint, plan_level)

    if hinted:
        intent_block = "\n".join([
            "## 意图识别（由你判定 · 系统不做算法预选）",
            f"用户通过快捷操作倾向「{hinted.label}」（task={hinted.task}），这只是弱先验，不是系统裁定。",
            "你必须结合 user_message、history、context 自行判断真实意图，并在 JSON 的 task 字段声明。",
            "若用户实际诉求与快捷倾向不符，以你的判断为准，在 message 里用一句话说明即可。",
        ])
        body_blocks = [_render_skill_body(hinted)]
        # 仍附带目录中其余技能名，便于改选
        others = [s for s in pool if s.name != hinted.name]
        if others:
            intent_block += (
                "\n其他可选技能：`"
                + "`、`".join(f"{s.name}（{s.label}）" for s in others)
                + "`。改选时请同步修改 JSON task。"
            )
    else:
        intent_block = "\n".join([
            "## 意图识别（由你判定 · 系统不做算法预选）",
            "系统不会用关键词/正则替你选技能。请阅读下方技能目录与技能正文，",
            "根据 user_message + history + context 判断用户真正想做什么，在 JSON 的 task 字段明确声明。",
            "意图含糊时 phase=clarifying 并追问，不要猜测；就绪后再给出 system_action。",
            "可在 JSON 增加 intent_reason 字段，用一句话说明为何选择该 task。",
        ])
        body_blocks = [_render_skill_body(s) for s in pool]

    loaded_block = "## 技能正文（Level 2 · 按你判定的 task 选用对应 workflow）\n" + "\n\n".join(body_blocks)

    trace_patch_guide = ""
    entity_patch_guide = ""
    if scope == "state":
        try:
            from core.agent_prompt_loader import load_trace_patch_workbench_guide
            trace_patch_guide = load_trace_patch_workbench_guide()
        except Exception:
            trace_patch_guide = ""
    if scope == "memory":
        try:
            from core.agent_prompt_loader import load_entity_patch_workbench_guide
            entity_patch_guide = load_entity_patch_workbench_guide()
        except Exception:
            entity_patch_guide = ""

    prompt_parts = [
        f"# 角色\n{role}",
        behavior_for_scope(scope),
        _render_catalog(pool),
        intent_block,
        loaded_block,
    ]
    if trace_patch_guide:
        prompt_parts.append(f"## 状态追踪页专项指南（仅 state_traces · 非实体卡片）\n{trace_patch_guide}")
    if entity_patch_guide:
        prompt_parts.append(f"## 记忆系统页专项指南（实体卡片 · 非 state_traces）\n{entity_patch_guide}")
    prompt_parts.append(_render_output_contract(scope))
    prompt = "\n\n".join([
        *prompt_parts,
    ])

    routing_info = {
        "mode": "ai_first",
        "scope": scope,
        "plan_session_level": plan_level or None,
        "task_hint": str(task_hint or "").strip() or None,
        "hinted_skill": (
            {"name": hinted.name, "label": hinted.label, "task": hinted.task}
            if hinted else None
        ),
    }
    return prompt, routing_info
