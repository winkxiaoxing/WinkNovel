"""
记忆检索器 - 根据章节需求检索相关实体和上下文，支持冷热分层注入
"""

import json
import os
import re as _re_scope
from typing import Dict, Any, List, Optional, Tuple
from utils.logger import setup_logger
from utils.entity_manager import LIFECYCLE_ACTIVE, LIFECYCLE_COOLING, LIFECYCLE_COLD, LIFECYCLE_RESOLVED


def _vol_blocks(vol: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """统一读取卷下的「卷剧情块」（新）/「卷剧情节拍」（旧）列表。"""
    if not vol or not isinstance(vol, dict):
        return []
    blocks = vol.get("卷剧情块")
    if isinstance(blocks, list) and blocks:
        return [b for b in blocks if isinstance(b, dict)]
    legacy = vol.get("卷剧情节拍")
    if isinstance(legacy, list) and legacy:
        return [b for b in legacy if isinstance(b, dict)]
    return []


def volume_power_milestones_from_vol(vol: Optional[Dict[str, Any]]) -> List[Dict[str, str]]:
    """从卷结构提取「主角修为里程碑」阶梯。每项为 {约至章, 修为}。

    优先从卷下「卷剧情块 / 卷剧情节拍」的 `主角修为锚点` + `约至章 / 对应章节` 推导；
    旧大纲仍可读独立 `主角修为里程碑`。
    """
    if not vol or not isinstance(vol, dict):
        return []
    blocks = _vol_blocks(vol)
    if blocks:
        out_b: List[Dict[str, str]] = []
        for item in blocks:
            ch = str(item.get("约至章", "") or item.get("对应章节", "") or "").strip()
            pw = str(item.get("主角修为锚点", "") or "").strip()
            if ch and pw:
                out_b.append({"约至章": ch, "修为": pw})
        if out_b:
            return out_b
    raw = vol.get("主角修为里程碑")
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        ch = str(item.get("约至章", "") or "").strip()
        pw = str(item.get("修为", "") or "").strip()
        if not ch and not pw:
            continue
        out.append({"约至章": ch, "修为": pw})
    return out


def _parse_volume_chapter_bounds(vol: Optional[Dict[str, Any]]) -> Optional[Tuple[int, int]]:
    """从卷「对应章节」解析闭区间 (start, end)，失败返回 None。"""
    if not vol or not isinstance(vol, dict):
        return None
    chap_range = vol.get("对应章节", "")
    m = _re_scope.search(r"(\d+)[^\d]+(\d+)", str(chap_range))
    if not m:
        return None
    a, b = int(m.group(1)), int(m.group(2))
    if b < a:
        a, b = b, a
    return a, b


def _chapter_numbers_from_yuezhi(yue: str) -> List[int]:
    """从「约至章」抽取章节号：优先识别区间，否则退化为所有「第数字」。"""
    s = str(yue or "")
    nums: List[int] = []
    for m in _re_scope.finditer(r"第\s*(\d+)\s*[～至~－—\-]\s*(\d+)", s):
        nums.append(int(m.group(1)))
        nums.append(int(m.group(2)))
    if nums:
        return nums
    return [int(m.group(1)) for m in _re_scope.finditer(r"第\s*(\d+)\s*", s)]


def volume_beat_ranges(vol: Optional[Dict[str, Any]]) -> List[Tuple[int, int, Dict[str, Any]]]:
    """
    将卷「卷剧情块 / 卷剧情节拍」切成与块条数一致的章节闭区间列表。
    每项为 (起始章, 结束章, 块对象)。
    优先使用每块自带的 `对应章节`（新格式，形如「第A-B章」）；
    否则退化为「约至章」尾部数字或剩余章数均分。
    最后一条块始终延续到卷末。
    """
    if not vol or not isinstance(vol, dict):
        return []
    bounds = _parse_volume_chapter_bounds(vol)
    if not bounds:
        return []
    vst, ved = bounds
    beats = _vol_blocks(vol)
    if not beats:
        return []

    n = len(beats)
    out: List[Tuple[int, int, Dict[str, Any]]] = []
    prev_end = vst - 1

    for i, beat in enumerate(beats):
        start = prev_end + 1
        if start > ved:
            break

        if i == n - 1:
            end = ved
        else:
            # 新格式：优先使用块自带「对应章节」（第X-Y章）
            corr = str(beat.get("对应章节", "") or "")
            m_corr = _re_scope.search(r"第\s*(\d+)\s*[-至~～－—]\s*(\d+)\s*章", corr)
            yue = str(beat.get("约至章", "") or "")
            nums = _chapter_numbers_from_yuezhi(yue)
            if m_corr:
                end = min(ved, max(start, int(m_corr.group(2))))
            elif "卷末" in yue or "本卷末" in yue or "本卷末" in corr or "卷末" in corr:
                end = ved
            elif nums:
                end = min(ved, max(start, max(nums)))
            else:
                remaining = n - i
                chapters_left = ved - start + 1
                avg = max(1, chapters_left // remaining)
                end = min(ved, start + avg - 1)
        if end < start:
            end = start
        if end > ved:
            end = ved
        out.append((start, end, beat))
        prev_end = end

    return out


def format_volume_beat_chapter_scope(start: int, end: int, beat: Optional[Dict[str, Any]] = None) -> str:
    """
    块在卷内的章节范围文案：优先用卷剧情块自带的「对应章节」（如「第1-10章」），
    否则用 volume_beat_ranges 解析出的闭区间起止章号。
    """
    if beat and isinstance(beat, dict):
        c = str(beat.get("对应章节", "") or "").strip()
        if c:
            return c
    try:
        a, b = int(start), int(end)
    except (TypeError, ValueError):
        return ""
    if a <= 0:
        return ""
    if b < a:
        b = a
    if a == b:
        return f"第{a}章"
    return f"第{a}-{b}章"


def _chapter_window_bounds(chapter_number: int, radius: int) -> Tuple[int, int]:
    """以当前章为中心、左右各 radius 章的闭区间（章节号下限为 1）。"""
    try:
        c = int(chapter_number)
    except (TypeError, ValueError):
        c = 1
    r = max(0, int(radius))
    lo = max(1, c - r)
    hi = max(lo, c + r)
    return lo, hi


def build_block_blueprint_from_volume_beats(
        vol_data: Optional[Dict[str, Any]], chapter_number: int
) -> Optional[Dict[str, Any]]:
    """
    新大纲：一卷内有「卷剧情块」（由卷纲 Agent 产出；旧称卷剧情节拍）时，块纲与块一一对应。
    根据当前章号定位所属块，返回供 BlockOutline 使用的蓝图（含段落区间与块对象）。
    无块或无法定位时返回 None，由调用方回退为整卷蓝图。
    """
    if not vol_data or not isinstance(vol_data, dict):
        return None
    ranges = volume_beat_ranges(vol_data)
    if not ranges:
        return None

    idx: Optional[int] = None
    st = en = 0
    beat: Optional[Dict[str, Any]] = None
    for i, (a, b, bdict) in enumerate(ranges):
        if a <= chapter_number <= b:
            idx, st, en, beat = i, a, b, bdict
            break
    if idx is None or beat is None:
        if chapter_number < ranges[0][0]:
            idx, st, en, beat = 0, ranges[0][0], ranges[0][1], ranges[0][2]
        elif chapter_number > ranges[-1][1]:
            li = len(ranges) - 1
            idx, st, en, beat = li, ranges[li][0], ranges[li][1], ranges[li][2]
        else:
            return None

    win_st, win_en = _chapter_window_bounds(chapter_number, 10)
    win_start = max(st, win_st)
    win_end = min(en, win_en)

    def _brief(b: Dict[str, Any]) -> str:
        for k in ("块故事", "剧情", "本块主角目标", "局面变化"):
            v = str(b.get(k, "") or "").strip()
            if v:
                return v[:280]
        return ""

    n = len(ranges)
    prev_h = _brief(ranges[idx - 1][2]) if idx > 0 else ""
    next_h = _brief(ranges[idx + 1][2]) if idx < n - 1 else ""

    blueprint: Dict[str, Any] = {
        "段落": f"第{win_st}-{win_en}章",
        "块内章节范围": f"第{st}-{en}章",
        "窗口章节范围": f"第{win_st}-{win_en}章",
        "窗口内起始章": win_st,
        "窗口内结束章": win_end,
        "本块对应剧情块": dict(beat),
        "剧情块序号": {"当前": idx + 1, "共": n},
    }
    if prev_h:
        blueprint["前序剧情块提要"] = prev_h
    if next_h:
        blueprint["后续剧情块提要"] = next_h
    return blueprint


def apply_beat_blueprint_to_block_payload(
        payload: Dict[str, Any],
        block_blueprint: Optional[Dict[str, Any]],
        novel_config: Optional[Dict[str, Any]] = None,
        anchor_chapter: Optional[int] = None,
) -> None:
    """把蓝图中的剧情块注入块纲 prompt。

    兼容旧蓝图（`本块对应剧情节拍` 等旧键），输出统一写入新键。
    """
    if not block_blueprint or not isinstance(block_blueprint, dict):
        return

    # 兼容旧键 → 新键
    key_alias = {
        "本块对应剧情块": ("本块对应剧情块", "本块对应剧情节拍"),
        "剧情块序号": ("剧情块序号", "剧情节拍序号"),
        "前序剧情块提要": ("前序剧情块提要", "前序剧情节拍提要"),
        "后续剧情块提要": ("后续剧情块提要", "后续剧情节拍提要"),
    }
    for new_key, aliases in key_alias.items():
        for k in aliases:
            v = block_blueprint.get(k)
            if v is not None and v != "":
                payload[new_key] = v
                break

    beat = payload.get("本块对应剧情块")
    if isinstance(beat, dict):
        anchor = str(beat.get("主角修为锚点", "") or "").strip()
        if anchor:
            payload["段尾主角修为"] = anchor

    # 章节硬约束：本块章节列表必须覆盖 block_blueprint「段落」区间（第A-B章）。
    # 不新增一级字段，直接写入「本块对应剧情块」里，确保 BlockOutlineAgent 明确读到硬约束。
    para = str(block_blueprint.get("段落") or "")
    m = _re_scope.search(r"第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章", para)
    if m and isinstance(beat, dict):
        a, b = int(m.group(1)), int(m.group(2))
        if b < a:
            a, b = b, a
        span = max(1, b - a + 1)
        beat.setdefault("硬性章节范围", f"第{a}-{b}章")
        beat.setdefault("必须输出章数", span)
        # 为避免把整段区间所有章号都塞进注入 Markdown，这里只注入「后续 N 章」的章号预览列表（N 可在小说设置里配置）。
        inj = (novel_config or {}).get("agent_injection", {}).get("block_outline", {}) or {}
        preview_entry = inj.get("章节号列表预览条数") or {}
        preview_n = int(preview_entry.get("count", 5) or 5)
        if preview_entry.get("enabled", True) is False:
            preview_n = 0
        preview_n = max(0, min(preview_n, 200))
        start = a
        if anchor_chapter is not None:
            try:
                ac = int(anchor_chapter)
                if a <= ac <= b:
                    start = ac
                elif ac < a:
                    start = a
                elif ac > b:
                    start = b
            except (TypeError, ValueError):
                start = a
        if preview_n > 0:
            end_prev = min(b, start + preview_n - 1)
            # beat.setdefault("章节号预览条数", preview_n)
            # beat.setdefault("章节号预览起点", f"第{start}章")
            # beat.setdefault(
            #     "后续章节号预览列表",
            #     [f"第{i}章" for i in range(start, end_prev + 1)],
            # )
            # beat.setdefault(
            #     "章节号预览说明",
            #     f"注入仅展示从「第{start}章」起的连续 {preview_n} 个章号作为规划锚点；"
            #     f"输出仍必须覆盖完整区间「第{a}-{b}章」共 {span} 章。",
            # )

    # 不再注入/压限「最大跨越章节数」：该字段从块纲 Agent 注入中移除，避免与章节列表规划逻辑重复。


# 与 agent_injection_io.AGENT_FIELD_ORDER["BlockOutlineAgent"] 一致：剧情块键在前，随后为「大纲→本卷→…」
BLOCK_OUTLINE_INJECTION_KEY_ORDER: Tuple[str, ...] = (
    "本块对应剧情块",
    "前序剧情块提要",
    "大纲",
    "本卷基本信息",
    "前文列表",
    "活跃实体摘要",
    "冷却实体摘要",
    "未回收伏笔",
)


def reorder_block_outline_payload_keys(payload: Dict[str, Any]) -> None:
    """稳定块纲 Agent 的 payload 键顺序（与落盘 Markdown 章节顺序一致）。"""
    if not isinstance(payload, dict):
        return
    order = BLOCK_OUTLINE_INJECTION_KEY_ORDER
    tail = [(k, v) for k, v in payload.items() if k not in order]
    new: Dict[str, Any] = {}
    for k in order:
        if k in payload:
            new[k] = payload[k]
    for k, v in tail:
        new[k] = v
    payload.clear()
    payload.update(new)


def gate_block_outline_payload_by_config(
        payload: Dict[str, Any],
        agent_injection: Optional[Dict[str, Any]],
) -> None:
    """按 novel_config 中 block_outline 各字段的 enabled 移除不应下发的剧情块相关键。"""
    block = (agent_injection or {}).get("block_outline") or {}

    def _on(field: str, *fallback_fields: str) -> bool:
        entry = block.get(field)
        if entry is None:
            for fb in fallback_fields:
                entry = block.get(fb)
                if entry is not None:
                    break
        if entry is None:
            return True
        return bool(entry.get("enabled", True))

    if not _on("本块对应剧情块", "本块对应剧情节拍"):
        payload.pop("本块对应剧情块", None)
    if not _on("剧情块序号", "剧情节拍序号"):
        payload.pop("剧情块序号", None)
    if not _on("前序剧情块提要", "前序剧情节拍提要"):
        payload.pop("前序剧情块提要", None)
    if not _on("后续剧情块提要", "后续剧情节拍提要"):
        payload.pop("后续剧情块提要", None)
    if not _on("段尾主角修为"):
        payload.pop("段尾主角修为", None)
    if not _on("最大跨越章节数", "建议块跨越章数"):
        payload.pop("最大跨越章节数", None)

    if not _on("前文列表", "最近状态追踪"):
        payload.pop("前文列表", None)
        payload.pop("最近状态追踪", None)

    preview_entry = block.get("章节号列表预览条数") or {}
    preview_on = _on("章节号列表预览条数")
    try:
        preview_n = int(preview_entry.get("count", 5) or 5)
    except (TypeError, ValueError):
        preview_n = 5
    beat2 = payload.get("本块对应剧情块")
    if isinstance(beat2, dict):
        for k in (
            "后续章节号预览列表",
            "章节号预览条数",
            "章节号预览起点",
            "章节号预览说明",
        ):
            if (not preview_on) or preview_n <= 0:
                beat2.pop(k, None)


def slim_outline_for_agents(full_outline: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """注入 Writer / BlockOutline 的精简大纲（无卷结构，兼容新旧字段）。"""
    fo = full_outline or {}
    cheat = fo.get("金手指设置", fo.get("系统设置"))
    if cheat is None:
        cheat_slim: Dict[str, Any] = {}
    elif isinstance(cheat, dict):
        cheat_slim = cheat
    elif isinstance(cheat, str):
        cheat_slim = {"触发与交互": cheat.strip()} if cheat.strip() else {}
    else:
        cheat_slim = {"触发与交互": str(cheat)}
    slim: Dict[str, Any] = {
        "世界背景": fo.get("世界背景", "") or "",
        "金手指设置": cheat_slim,
        "力量体系": fo.get("力量体系", []) or [],
    }
    # 卷纲/块纲 Agent 注入的「大纲」也复用此函数；补齐顶层的全书梗概，便于保持主线一致性。
    if fo.get("全书故事") or fo.get("全书梗概"):
        slim["全书故事"] = fo.get("全书故事") or fo.get("全书梗概")
    return slim


def block_writing_scope_hint(
        chapter_number: int, block_outline: Optional[Dict[str, Any]]) -> str:
    """
    根据块「段落」区间与当前章号，生成「本章在块内的时段」说明。
    用于无章节细纲时约束 Writer：勿在一章内赶完整块「必发事件」、勿把块末锚点当本章指标。
    """
    if not block_outline or not isinstance(block_outline, dict):
        return ""
    para = str(block_outline.get("段落") or "").strip()
    m = _re_scope.search(r"第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章", para)
    a = b = None
    if m:
        a, b = int(m.group(1)), int(m.group(2))
        if b < a:
            a, b = b, a
    else:
        m1 = _re_scope.search(r"第\s*(\d+)\s*章", para)
        if m1:
            n = int(m1.group(1))
            a = b = n
    if a is None or chapter_number < a or chapter_number > b:
        return ""


def chapter_writing_hint_from_chapter_list(
        chapter_number: int, block_outline: Optional[Dict[str, Any]]) -> str:
    """
    新块纲只输出「章节列表」时，用其为 Writer 提供“本章在块内的位置”提示，
    避免一章写完多章的推进（尤其在无必发事件/锚点等旧字段时）。
    """
    if not block_outline or not isinstance(block_outline, dict):
        return ""
    chapters = block_outline.get("章节列表")
    if not isinstance(chapters, list) or not chapters:
        return ""

    idx = None
    for i, ch in enumerate(chapters):
        if not isinstance(ch, dict):
            continue
        chno = str(ch.get("章节号", "") or "").strip()
        m = _re_scope.search(r"第\s*(\d+)\s*章", chno)
        if m and int(m.group(1)) == int(chapter_number):
            idx = i
            break
    if idx is None:
        return ""

    n = len(chapters)
    phase = "块前段" if idx < max(1, n // 3) else ("块末段" if idx >= n - max(1, n // 3) else "块中段")
    return (
        f"本章位于本块章节列表的第 {idx + 1}/{n} 章（{phase}）。"
        "写作时只落实「本章章节卡」对应的因果句与动作点，勿跨章吞并后续章节的戏剧功能。"
    )


def chapter_card_plot_text(chapter_card: Optional[Dict[str, Any]]) -> str:
    """块纲章节卡中可用于 Writer 对齐的「本章剧情」正文。"""
    if not isinstance(chapter_card, dict):
        return ""
    return str(chapter_card.get("本章剧情") or "").strip()


def slim_block_story_for_writer(
    block_story: Optional[Dict[str, Any]],
    *,
    has_chapter_card: bool,
) -> Dict[str, Any]:
    """有本章章节卡时只保留块边界字段，避免整卷卷剧情块挤占 prompt。"""
    if not isinstance(block_story, dict):
        return {}
    if not has_chapter_card:
        return dict(block_story)
    keep = (
        "卷名", "块对应章节", "块故事", "转线类型", "主钩子类型",
        "信息差策略", "主角修为锚点",
    )
    return {k: block_story[k] for k in keep if k in block_story and block_story[k] not in (None, "", [])}


def build_writer_block_scope_hint(
    chapter_number: int,
    state_manager,
) -> str:
    """无章节卡时合并块内位置提示，供「本章块内写作指引」注入。"""
    if state_manager is None:
        return ""
    try:
        block_outline = state_manager.get_block_outline_for_chapter(chapter_number)
    except Exception:
        block_outline = None
    parts: List[str] = []
    h1 = block_writing_scope_hint(chapter_number, block_outline)
    if h1:
        parts.append(h1)
    h2 = chapter_writing_hint_from_chapter_list(chapter_number, block_outline)
    if h2 and h2 not in parts:
        parts.append(h2)
    return "\n".join(parts).strip()


def _full_foreword_start_chapter(current_chapter: int, full_count: int) -> int:
    """完整前文窗口起始章号（含）。窗口为第 start ～ current_chapter-1 章。"""
    f = int(full_count or 0)
    if f <= 0:
        return int(current_chapter)
    return max(1, int(current_chapter) - f)


def _state_traces_before_full_foreword(
    state_manager,
    current_chapter: int,
    full_count: int,
    trace_count: int,
) -> List[Any]:
    """
    注入完整正文窗口起点之前的最近 trace_count 条状态追踪。
    例：写第 5 章、完整前文 2 章、状态追踪 5 章 → 正文第 3–4 章，trace 取第 3 章之前的最近 5 条。
    """
    if state_manager is None:
        return []
    tc = int(trace_count) if trace_count else 0
    if tc <= 0:
        return []
    f = int(full_count or 0)
    if f <= 0:
        return state_manager.get_recent_state_traces(current_chapter, count=tc)
    full_start = _full_foreword_start_chapter(current_chapter, f)
    return state_manager.get_state_traces_before_chapter(full_start, count=tc)


def writer_entity_card_tier(importance: str, _lifecycle: Optional[str] = None) -> str:
    """活跃实体等注入：仅按重要度分档（第二参已废弃，保留仅为兼容旧的双参调用）。

    core→full，major→standard，minor→compact。
    """
    imp = str(importance or "minor").lower()
    if imp not in ("core", "major", "minor"):
        imp = "minor"
    return {"core": "full", "major": "standard", "minor": "compact"}.get(imp, "compact")


class MemoryRetriever:
    """记忆检索器 - 冷热分层上下文构建"""

    def __init__(self, entity_manager, snapshot_manager,
                 memory_config: dict = None, foreshadow_ledger=None,
                 injection_config: dict = None):
        """
        Args:
            entity_manager: EntityManager 实例
            snapshot_manager: SnapshotManager 实例
            memory_config: 记忆系统配置（来自小说专属 novel_config.json 的 memory_system 节）
            foreshadow_ledger: ForeshadowLedger 实例（可选）
            injection_config: Agent 注入配置（来自 novel_config.json 的 agent_injection 节）
        """
        self.entity_manager = entity_manager
        self.snapshot_manager = snapshot_manager
        self.foreshadow_ledger = foreshadow_ledger
        self.logger = setup_logger()

        cfg = memory_config or {}
        self._full_chapters = cfg.get("recent_full_chapters", 1)
        self._summary_chapters = cfg.get("recent_summary_chapters", 2)
        self._key_info_chapters = cfg.get("recent_key_info_chapters", 3)
        self._max_timeline_entries = cfg.get("max_entity_timeline_entries", 5)
        self._cooling_window = cfg.get("cooling_window", 20)
        self._cold_window = cfg.get("cold_window", 50)
        self._importance_multiplier = cfg.get("importance_cooling_multiplier",
                                              {"core": 0, "major": 2.0, "minor": 0.5})
        self._foreshadow_dormant_window = cfg.get("foreshadow_dormant_window", 30)
        self._max_active_foreshadows = cfg.get("max_active_foreshadows", 10)
        self._injection_config = injection_config or {}

    def _inj_enabled(self, agent_name: str, field_name: str) -> bool:
        """检查某个 agent 的某个注入字段是否启用"""
        if agent_name == "writer" and field_name == "本章章节卡":
            return True
        return self._injection_config.get(agent_name, {}).get(field_name, {}).get("enabled", True)

    def _inj_count(self, agent_name: str, field_name: str, default: int) -> int:
        """获取某个 agent 的某个注入字段的数量配置"""
        return self._injection_config.get(agent_name, {}).get(field_name, {}).get("count", default)

    @staticmethod
    def _writer_timeline_cap_by_importance(importance: str) -> int:
        """Writer 角色「最近追踪」条数上限：核心 10、重要 5、次要 3。"""
        return {"core": 10, "major": 5, "minor": 3}.get(str(importance or "minor").lower(), 3)

    def _compact_character_for_writer_tier(
        self, card: Dict[str, Any], tier: str, lifecycle_cn: str
    ) -> Dict[str, Any]:
        """按档位生成角色卡片（档位仅由重要度决定）。"""
        importance = str(card.get("importance", "minor") or "minor").lower()
        cs = card.get("current_state", {}) or {}
        ka = card.get("key_attributes", {}) or {}
        relationships = cs.get("relationships", {}) if isinstance(cs.get("relationships"), dict) else {}
        trace_cap = self._writer_timeline_cap_by_importance(importance)

        if tier == "minimal":
            timeline = (card.get("timeline") or [])[-1:]
            recent = timeline[-1] if timeline else {}
            out: Dict[str, Any] = {
                "处境": {
                    "位置": cs.get("location", ""),
                    "状态": cs.get("status", ""),
                },
                "摘要": card.get("summary", ""),
            }
            if recent:
                out["最近追踪"] = [
                    {"章节": recent.get("chapter", ""), "事件": recent.get("event", "")}
                ]
            return self._remove_empty(out)

        if tier == "full":
            tc = min(max(self._max_timeline_entries * 2, 10), trace_cap)
            rel_limit = 6
            innate_full = True
        elif tier == "standard":
            tc = min(self._max_timeline_entries, trace_cap)
            rel_limit = 4
            innate_full = True
        else:  # compact
            tc = min(max(2, (self._max_timeline_entries + 1) // 2), trace_cap)
            rel_limit = 3
            innate_full = False

        innate: Dict[str, Any] = {
            "性格": ka.get("personality", ""),
            "动机": ka.get("motivation", ""),
        }
        if innate_full:
            innate["说话风格"] = ka.get("speaking_style", "")
            innate["语气样例"] = (ka.get("speech_templates", []) or [])[:2]

        payload = {
            "处境": {
                "位置": cs.get("location", ""),
                "状态": cs.get("status", ""),
                "情绪": cs.get("emotional_state", ""),
            },
            "驱动": {
                "短期目标": cs.get("current_goal", ""),
                "行动": cs.get("current_action", ""),
            },
            "实力": {
                "等级": cs.get("power_level", ""),
                "能力": cs.get("abilities", ""),
                "持有物": cs.get("holdings", ""),
                "资源": cs.get("resources", ""),
            },
            "身体": cs.get("body_state", ""),
            "关系": self._trim_map(relationships, rel_limit),
            "固有属性": innate,
            "最近追踪": [
                {"章节": t.get("chapter", ""), "事件": t.get("event", "")}
                for t in (card.get("timeline", []) or [])[-tc:]
            ],
            "摘要": card.get("summary", "")
        }
        return self._remove_empty(payload)

    def _compact_non_character_for_writer_tier(
        self, card: Dict[str, Any], entity_type: str, tier: str, lifecycle_cn: str
    ) -> Dict[str, Any]:
        full = dict(self._compact_non_character_for_writer(card, entity_type))
        # 仅秘闻保留「生命周期」注入；地点/物品/阵营不注入生命周期
        if entity_type == "lore":
            full["生命周期"] = lifecycle_cn
        if tier == "minimal":
            if entity_type == "lore":
                body = str(full.get("内容") or "").strip()
                return self._remove_empty({
                    "名称": full.get("名称", ""),
                    "类型": full.get("类型", ""),
                    "内容": (body[:360] + "...") if len(body) > 360 else body,
                    "生命周期": lifecycle_cn,
                })
            return self._remove_empty({
                "名称": full.get("名称", ""),
                "类型": full.get("类型", ""),
                "描述": full.get("描述", ""),
            })
        if tier == "compact":
            if entity_type == "items":
                full.pop("效果", None)
            elif entity_type == "locations":
                full.pop("危险因素", None)
            elif entity_type == "factions":
                full.pop("目标", None)
            elif entity_type == "lore":
                c = full.get("内容")
                if isinstance(c, str) and len(c) > 480:
                    full["内容"] = c[:480] + "..."
            return self._remove_empty(full)
        return self._remove_empty(full)

    @staticmethod
    def _trace_window_bounds(current_chapter: int, trace_count: int) -> Tuple[int, int]:
        """与 StateUpdate「最近状态追踪」一致：第 max(1,N-count) ～ N-1 章。"""
        try:
            cur = int(current_chapter)
        except (TypeError, ValueError):
            cur = 1
        tc = int(trace_count) if trace_count else 0
        if cur <= 1 or tc <= 0:
            return 1, 0
        return max(1, cur - tc), cur - 1

    @staticmethod
    def _entity_overlaps_chapter_window(
        info: Dict[str, Any],
        window_start: int,
        window_end: int,
    ) -> bool:
        """实体在 index 中的 first/last_chapter 与窗口 [start, end] 有交集。"""
        if window_end < window_start:
            return False
        try:
            first_ch = int(info.get("first_chapter") or 0)
        except (TypeError, ValueError):
            first_ch = 0
        try:
            last_ch = int(info.get("last_chapter") or 0)
        except (TypeError, ValueError):
            last_ch = 0
        if first_ch <= 0 and last_ch <= 0:
            return False
        if last_ch <= 0:
            last_ch = first_ch
        if first_ch <= 0:
            first_ch = last_ch
        return first_ch <= window_end and last_ch >= window_start

    def _filter_active_details_by_trace_window(
        self,
        active_details: Dict[str, Any],
        window_start: int,
        window_end: int,
    ) -> Dict[str, Any]:
        """状态更新：保留在「最近状态追踪」章节窗口内出现过的活跃实体。"""
        if window_end < window_start:
            return {k: {} for k in ("characters", "locations", "items", "factions")}
        index = self.entity_manager.load_entity_index()
        out: Dict[str, Any] = {"characters": {}, "locations": {}, "items": {}, "factions": {}}
        for entity_type, bucket in active_details.items():
            if entity_type not in out or not isinstance(bucket, dict):
                continue
            for eid, card in bucket.items():
                if not isinstance(card, dict):
                    continue
                info = index.get(entity_type, {}).get(eid) or {}
                if self._entity_overlaps_chapter_window(info, window_start, window_end):
                    out[entity_type][eid] = card
        return out

    def _filter_entity_ids_by_trace_window(
        self,
        entity_ids: Dict[str, List[str]],
        window_start: int,
        window_end: int,
    ) -> Dict[str, List[str]]:
        if window_end < window_start:
            return {"characters": [], "locations": [], "items": [], "factions": []}
        index = self.entity_manager.load_entity_index()
        filtered = {"characters": [], "locations": [], "items": [], "factions": []}
        for entity_type, ids in entity_ids.items():
            if entity_type not in filtered:
                continue
            for entity_id in ids:
                info = index.get(entity_type, {}).get(entity_id) or {}
                if self._entity_overlaps_chapter_window(info, window_start, window_end):
                    filtered[entity_type].append(entity_id)
        return filtered

    def _build_state_update_entity_injection(
        self,
        chapter_number: int,
        trace_count: int,
    ) -> Tuple[Dict[str, Any], Dict[str, str]]:
        """
        状态更新专用：活跃/冷却实体与「最近状态追踪」同窗口。
        例：写第 6 章、追踪 5 章 → 注入在第 1–5 章出现过的实体（按 index 章号区间）。
        """
        full_details, full_cooling = self._build_writer_entity_injection(chapter_number)
        win_start, win_end = self._trace_window_bounds(chapter_number, trace_count)
        if win_end < win_start:
            return full_details, {}
        active_filtered = self._filter_active_details_by_trace_window(
            full_details, win_start, win_end
        )
        cooling_ids = self.entity_manager.get_entities_by_lifecycle(LIFECYCLE_COOLING)
        cold_ids = self.entity_manager.get_entities_by_lifecycle(LIFECYCLE_COLD)
        merged_cooling: Dict[str, List[str]] = {
            "characters": [],
            "locations": [],
            "items": [],
            "factions": [],
        }
        for src in (cooling_ids, cold_ids):
            for et, ids in src.items():
                if et in merged_cooling:
                    merged_cooling[et].extend(ids)
        cooling_ids = self._filter_entity_ids_by_trace_window(
            merged_cooling, win_start, win_end
        )
        filtered_cooling: Dict[str, str] = {}
        for _et, ids in cooling_ids.items():
            for eid in ids:
                s = full_cooling.get(eid) or self.entity_manager.get_cooling_summary(eid)
                if s:
                    filtered_cooling[eid] = str(s)
        return active_filtered, filtered_cooling

    def _filter_active_details_by_reference(
        self,
        active_details: Dict[str, Any],
        reference_text: str,
        keep_core_characters: bool,
    ) -> Dict[str, Any]:
        """在已展开的活跃实体卡片上按「正文/细纲是否出现名称」筛选；核心角色可强制保留。"""
        if not str(reference_text or "").strip():
            return {k: dict(v) if isinstance(v, dict) else v for k, v in active_details.items()}
        index = self.entity_manager.load_entity_index()
        out: Dict[str, Any] = {"characters": {}, "locations": {}, "items": {}, "factions": {}}
        for entity_type, bucket in active_details.items():
            if entity_type not in out or not isinstance(bucket, dict):
                continue
            for eid, card in bucket.items():
                if not isinstance(card, dict):
                    continue
                info = index.get(entity_type, {}).get(eid) or {}
                name = str(info.get("name", "") or "").strip()
                if not name:
                    continue
                if entity_type == "characters" and keep_core_characters:
                    if info.get("importance", "minor") == "core":
                        out["characters"][eid] = card
                        continue
                if name in reference_text:
                    out[entity_type][eid] = card
        return out

    def _build_filtered_entity_injection(
        self,
        chapter_number: int,
        reference_text: str,
        keep_core_characters: bool,
        keep_core_for_cooling: Optional[bool] = None,
    ) -> Tuple[Dict[str, Any], Dict[str, str]]:
        """与 Writer 同源构建活跃实体，再按 reference 筛选；冷却摘要单独决定是否强制保留核心。"""
        if keep_core_for_cooling is None:
            keep_core_for_cooling = keep_core_characters
        full_details, full_cooling = self._build_writer_entity_injection(chapter_number)
        active_filtered = self._filter_active_details_by_reference(
            full_details, reference_text, keep_core_characters
        )
        cooling_ids = self.entity_manager.get_entities_by_lifecycle(LIFECYCLE_COOLING)
        cooling_ids = self._filter_entity_ids_by_reference(
            cooling_ids, reference_text, keep_core_for_cooling
        )
        filtered_cooling: Dict[str, str] = {}
        for _et, ids in cooling_ids.items():
            for eid in ids:
                s = full_cooling.get(eid) or self.entity_manager.get_cooling_summary(eid)
                if s:
                    filtered_cooling[eid] = str(s)
        return active_filtered, filtered_cooling

    def _build_writer_entity_injection(
        self, chapter_number: int
    ) -> Tuple[Dict[str, Any], Dict[str, str]]:
        """
        先按生命周期分桶：仅「活跃」进 active_details；「冷却」「冷藏」仅写入一句话摘要（与旧版一致）。
        活跃实体卡片详略由 writer_entity_card_tier(重要度) 决定。
        """
        active_details: Dict[str, Any] = {
            "characters": {},
            "locations": {},
            "items": {},
            "factions": {},
        }
        cooling_summaries: Dict[str, str] = {}
        index = self.entity_manager.load_entity_index()

        def _blob_for(etype: str, eid: str, lifecycle_mark: str) -> Optional[Dict[str, Any]]:
            info = index.get(etype, {}).get(eid) or {}
            if info.get("lifecycle_status") == LIFECYCLE_RESOLVED:
                return None
            name = str(info.get("name", "") or "").strip()
            if not name:
                return None
            imp = str(info.get("importance", "minor") or "minor").lower()
            tier = writer_entity_card_tier(imp)
            card = self.entity_manager.get_entity_card(eid, etype)
            if not card:
                return None
            lc_cn = self._lifecycle_to_cn(lifecycle_mark)
            if etype == "characters":
                blob = self._compact_character_for_writer_tier(card, tier, lc_cn)
                hn = str(card.get("name", "") or "").strip()
                if hn:
                    blob["_heading_name"] = hn
                return blob
            return self._compact_non_character_for_writer_tier(card, etype, tier, lc_cn)

        seen_active: set[Tuple[str, str]] = set()
        active_ids = self.entity_manager.get_active_entities(chapter_number, self._cooling_window)
        for et in ("characters", "locations", "items", "factions"):
            for eid in active_ids.get(et, []):
                if (et, eid) in seen_active:
                    continue
                inf = index.get(et, {}).get(eid) or {}
                ls = inf.get("lifecycle_status") or LIFECYCLE_ACTIVE
                if ls != LIFECYCLE_ACTIVE:
                    continue
                seen_active.add((et, eid))
                blob = _blob_for(et, eid, ls)
                if not blob:
                    continue
                if et == "characters":
                    active_details["characters"][eid] = blob
                else:
                    active_details[et][eid] = blob

        seen_cool: set[Tuple[str, str]] = set()
        for ls_mark in (LIFECYCLE_COOLING, LIFECYCLE_COLD):
            for et, ids in self.entity_manager.get_entities_by_lifecycle(ls_mark).items():
                for eid in ids:
                    if (et, eid) in seen_cool:
                        continue
                    seen_cool.add((et, eid))
                    raw = self.entity_manager.get_cooling_summary(eid)
                    if raw and eid not in cooling_summaries:
                        cooling_summaries[eid] = raw

        self._dedupe_writer_characters_by_name(active_details, index)
        return active_details, cooling_summaries

    def build_context_for_writing(self,
                                  chapter_number: int,
                                  block_story: Dict[str, Any],
                                  world_state: Dict[str, Any],
                                  state_manager,
                                  file_manager,
                                  review_comments: list = None,
                                  original_content: str = None,
                                  user_hint: str = None,
                                  read_only: bool = False,
                                  chapter_card_override: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """
        为 WriterAgent 构建分层上下文（重构：无块纲依赖，直接从 VolumeOutline 块故事驱动写作）。
        - 大纲（不含卷结构）
        - 块故事（来自 VolumeOutline 的卷剧情块，作为写作方向约束）
        - 实体：生命周期决定写入「活跃实体」或「冷却实体摘要」
        - 已解锁秘闻 (Lore)
        - 已终结实体 → 终结警告
        注：`写作风格` 由 writer_agent.generate_chapter_content 在合并 payload 后写入，不在此函数内注入。
        """
        if not read_only:
            self.entity_manager.update_lifecycle_by_chapter(
                chapter_number, self._cooling_window, self._cold_window,
                self._importance_multiplier)

        full_outline = world_state.get("大纲", {}) or {}
        slim_outline = slim_outline_for_agents(full_outline)

        active_details, cooling_summaries = self._build_writer_entity_injection(chapter_number)

        lore_ids = self.entity_manager.get_entities_by_lifecycle(LIFECYCLE_ACTIVE).get("lore", [])
        lore_details = {}
        for lid in lore_ids:
            card = self.entity_manager.get_entity_card(lid, "lore")
            if card:
                lore_details[card["name"]] = card.get("current_state", {}).get("content", "")

        resolved_warnings: Dict[str, Any] = {
            "characters": [],
            "locations": [],
            "items": [],
            "factions": [],
        }
        resolved_list = self.entity_manager.get_resolved_entities_summary()
        _agw = "writer"
        if self._inj_enabled(_agw, "终结实体警告"):
            _n = self._inj_count(_agw, "终结实体警告", 50)
            _max_resolved_warn = _n if _n > 0 else 50
        else:
            _max_resolved_warn = 0

        if _max_resolved_warn > 0:

            def _resolved_sort_key(it: Dict[str, Any]) -> int:
                ev = it.get("resolved_event") or {}
                try:
                    return int(ev.get("chapter") or 0)
                except (TypeError, ValueError):
                    return 0

            named = [x for x in resolved_list if str(x.get("name", "") or "").strip()]
            named.sort(key=_resolved_sort_key, reverse=True)
            for item in named[:_max_resolved_warn]:
                ev = item.get("resolved_event") or {}
                et = str(item.get("entity_type") or "characters").strip()
                if et not in resolved_warnings:
                    et = "characters"
                line = (
                    f"⚠️ {item['name']}：已于第{ev.get('chapter', '?')}章终结；"
                    f"{str(ev.get('description', '') or '').strip()}"
                )
                if isinstance(resolved_warnings.get(et), list):
                    resolved_warnings[et].append(line)
            if len(named) > _max_resolved_warn:
                resolved_warnings["_overflow"] = (
                    f"（另有 {len(named) - _max_resolved_warn} 条更早的已终结实体未列出；"
                    "写作时勿无代价复活已归档实体。）"
                )

        latest_snapshot = self.snapshot_manager.get_latest_snapshot(chapter_number)
        snapshot_summary = self.snapshot_manager.get_snapshot_summary(latest_snapshot)

        _ag = "writer"
        chapter_card = (
            dict(chapter_card_override)
            if isinstance(chapter_card_override, dict) and chapter_card_override
            else self._resolve_current_chapter_card(chapter_number, state_manager)
        )
        has_plot_card = bool(chapter_card_plot_text(chapter_card))
        payload = {
            "目标章节号": chapter_number,
            "块故事": slim_block_story_for_writer(
                block_story, has_chapter_card=has_plot_card,
            ),
        }
        if self._inj_enabled(_ag, "大纲"):
            payload["大纲"] = slim_outline
        if self._inj_enabled(_ag, "本卷基本信息"):
            vol_structure = world_state.get("大纲", {}).get("卷结构", {})
            for vol_name_key, vol_data in vol_structure.items():
                chap_range = str(vol_data.get("对应章节", "") or "")
                import re as _re
                m = _re.search(r'(\d+)[^\d]+(\d+)', chap_range)
                if m and int(m.group(1)) <= chapter_number <= int(m.group(2)):
                    payload["本卷基本信息"] = vol_data
                    break
        w_full = self._inj_count(_ag, "完整前文", self._full_chapters) if self._inj_enabled(_ag, "完整前文") else 0
        if self._inj_enabled(_ag, "最近状态追踪"):
            trace_count = self._inj_count(_ag, "最近状态追踪", 10)
            payload["最近状态追踪"] = _state_traces_before_full_foreword(
                state_manager, chapter_number, w_full, trace_count
            )
        if self._inj_enabled(_ag, "活跃实体"):
            payload["活跃实体"] = active_details
        if self._inj_enabled(_ag, "冷却实体摘要") and cooling_summaries:
            payload["冷却实体摘要"] = cooling_summaries
        if self._inj_enabled(_ag, "终结实体警告"):
            payload["终结实体警告"] = resolved_warnings
        if self._inj_enabled(_ag, "已解锁世界秘闻"):
            payload["已解锁世界秘闻"] = lore_details
        if w_full > 0:
            payload["前文内容"] = self._get_recent_chapters_content(
                chapter_number,
                file_manager,
                state_manager,
                full_count=w_full,
            )
        if review_comments:
            payload["审稿意见"] = review_comments
        if original_content:
            payload["问题正文"] = original_content
        hint = str(user_hint or "").strip()
        if hint:
            payload["用户剧情参考"] = hint

        if has_plot_card and isinstance(chapter_card, dict) and self._inj_enabled(_ag, "本章章节卡"):
            payload["本章章节卡"] = chapter_card
        elif self._inj_enabled(_ag, "本章块内写作指引"):
            scope_hint = build_writer_block_scope_hint(chapter_number, state_manager)
            if scope_hint:
                payload["本章块内写作指引"] = scope_hint

        return payload

    def build_context_for_block_outline(self,
                                        block_blueprint: Dict[str, Any],
                                        state_manager,
                                        vol_basic_info: Dict[str, Any] = None,
                                        anchor_chapter: Optional[int] = None,
                                        read_only: bool = False) -> Dict[str, Any]:
        """
        为 BlockOutlineAgent 构建上下文（与 agent_prompt/block_outline 分层契约一致）。
        block_blueprint 用于解析块起始章节号（段落）、更新实体生命周期；节拍相关键经
        apply_beat_blueprint_to_block_payload 并入 payload。
        承接信息使用「前文列表」（来自已落盘 block_outlines.json），不再注入块纲侧「最近状态追踪」。
        """
        world_state = state_manager.load_world_state()
        full_outline = world_state.get("大纲", {})
        slim_outline = slim_outline_for_agents(full_outline)

        # 活跃实体摘要
        seg_chapter_number = 0
        # 从蓝图中解析起始章节号
        import re as _re
        seg_str = str(block_blueprint.get("段落", "") or "")
        m = _re.search(r"第(\d+)", seg_str)
        if m:
            seg_chapter_number = int(m.group(1))
        resolved_anchor = None
        if anchor_chapter is not None:
            try:
                ac = int(anchor_chapter)
                if ac > 0:
                    resolved_anchor = ac
            except (TypeError, ValueError):
                resolved_anchor = None
        chapter_number = resolved_anchor if resolved_anchor is not None else seg_chapter_number

        active_summaries = {}
        try:
            if not read_only:
                self.entity_manager.update_lifecycle_by_chapter(
                    chapter_number, self._cooling_window, self._cold_window,
                    self._importance_multiplier)
            active_ids = self.entity_manager.get_active_entities(chapter_number, self._cooling_window)
            for etype, ids in active_ids.items():
                for eid in ids:
                    s = self.entity_manager.get_entity_summary(eid, max_timeline_entries=2)
                    if s:
                        active_summaries[eid] = self._compact_summary_for_outline(s, etype)
        except Exception:
            pass

        foreshadow_context = ""
        if self.foreshadow_ledger:
            try:
                foreshadow_context = self.foreshadow_ledger.format_pending_for_context(
                    current_chapter=chapter_number,
                    dormant_window=self._foreshadow_dormant_window,
                    max_count=min(int(self._max_active_foreshadows or 0), 10)
                )
            except Exception:
                pass

        _ag = "block_outline"
        block_bo = (self._injection_config or {}).get(_ag) or {}

        def _bo_on(field: str, *fallbacks: str) -> bool:
            entry = block_bo.get(field)
            if entry is None:
                for fb in fallbacks:
                    entry = block_bo.get(fb)
                    if entry is not None:
                        break
            if entry is None:
                return True
            return bool(entry.get("enabled", True))

        def _bo_prev_chapter_count() -> int:
            e_fl = block_bo.get("前文列表")
            if isinstance(e_fl, dict) and e_fl.get("count") is not None:
                n = int(e_fl.get("count", 10) or 10)
            else:
                e_lt = block_bo.get("最近状态追踪")
                if isinstance(e_lt, dict) and e_lt.get("count") is not None:
                    n = int(e_lt.get("count", 10) or 10)
                else:
                    n = self._inj_count(_ag, "前文列表", 10)
            return max(1, min(n, 200))

        payload = {
            "大纲": slim_outline,
        }
        if vol_basic_info and self._inj_enabled(_ag, "本卷基本信息"):
            payload["本卷基本信息"] = vol_basic_info
        if self._inj_enabled(_ag, "活跃实体摘要"):
            payload["活跃实体摘要"] = active_summaries
        if self._inj_enabled(_ag, "冷却实体摘要"):
            cooling_ids = self.entity_manager.get_entities_by_lifecycle(LIFECYCLE_COOLING)
            cooling_summaries = {}
            for etype, ids in cooling_ids.items():
                for eid in ids:
                    summary = self.entity_manager.get_cooling_summary(eid)
                    if summary:
                        cooling_summaries[eid] = summary
            payload["冷却实体摘要"] = cooling_summaries
        if _bo_on("前文列表", "最近状态追踪"):
            payload["前文列表"] = state_manager.get_block_outline_foreword_chapter_summaries(
                chapter_number, count=_bo_prev_chapter_count()
            )
        if self._inj_enabled(_ag, "未回收伏笔"):
            payload["未回收伏笔"] = foreshadow_context
        apply_beat_blueprint_to_block_payload(
            payload,
            block_blueprint,
            novel_config={"agent_injection": self._injection_config},
            anchor_chapter=chapter_number,
        )
        gate_block_outline_payload_by_config(payload, self._injection_config)
        reorder_block_outline_payload_keys(payload)
        return payload

    def build_context_for_volume_outline(self,
                                         vol_name: str,
                                         vol_basic_info: Dict[str, Any],
                                         state_manager) -> Dict[str, Any]:
        """为 VolumeOutlineAgent 构建上下文（对齐 agent_prompt/volume_outline_agent.md 的输入契约）。"""
        _ag = "volume_outline"
        world_state = state_manager.load_world_state()
        full_outline = world_state.get("大纲", {}) or {}

        # 以当前卷起始章为锚点，驱动实体冷却/追踪计算
        import re as _re
        anchor = 1
        corr = str((vol_basic_info or {}).get("对应章节", "") or "")
        m = _re.search(r"(\d+)", corr)
        if m:
            anchor = int(m.group(1))

        # 按用户约束：卷纲 Agent 仅注入「完整大纲 / 当前卷名 / 当前卷章节范围 / 最近状态追踪」。
        payload: Dict[str, Any] = {}
        if self._inj_enabled(_ag, "大纲"):
            payload["大纲"] = full_outline
        if self._inj_enabled(_ag, "当前卷名"):
            payload["当前卷名"] = vol_name
        if self._inj_enabled(_ag, "当前卷章节范围"):
            payload["当前卷章节范围"] = corr
        if self._inj_enabled(_ag, "最近状态追踪"):
            trace_count = self._inj_count(_ag, "最近状态追踪", 10)
            payload["最近状态追踪"] = state_manager.get_slim_state_traces(anchor, count=trace_count)
        return payload

    def _resolve_current_chapter_card(
        self, chapter_number: int, state_manager
    ) -> Optional[Dict[str, Any]]:
        """从 block_outlines 里定位当前章所在块，再从 章节列表 中取出当前章 card。

        返回 None 表示未找到，调用方应在 payload 中跳过 `本章章节卡` 字段。
        """
        if state_manager is None:
            return None
        try:
            block = state_manager.get_block_outline_for_chapter(chapter_number)
        except Exception:
            return None
        if not isinstance(block, dict):
            return None
        chs = block.get("章节列表")
        if not isinstance(chs, list):
            return None
        import re as _re
        for ch in chs:
            if not isinstance(ch, dict):
                continue
            chno = str(ch.get("章节号", "") or "").strip()
            m = _re.search(r"第\s*(\d+)\s*章", chno)
            if m and int(m.group(1)) == chapter_number:
                return ch
        return None

    def _build_resolved_warnings(self, max_count: int = 50) -> Dict[str, Any]:
        """构造"终结实体警告"载荷；与 Writer 端保持一致格式，便于复用同一渲染器。"""
        resolved_warnings: Dict[str, Any] = {
            "characters": [],
            "locations": [],
            "items": [],
            "factions": [],
        }
        if max_count <= 0:
            return resolved_warnings
        try:
            resolved_list = self.entity_manager.get_resolved_entities_summary() or []
        except Exception:
            return resolved_warnings

        def _sort_key(it: Dict[str, Any]) -> int:
            ev = it.get("resolved_event") or {}
            try:
                return int(ev.get("chapter") or 0)
            except (TypeError, ValueError):
                return 0

        named = [x for x in resolved_list if str(x.get("name", "") or "").strip()]
        named.sort(key=_sort_key, reverse=True)
        for item in named[:max_count]:
            ev = item.get("resolved_event") or {}
            et = str(item.get("entity_type") or "characters").strip()
            if et not in resolved_warnings:
                et = "characters"
            line = (
                f"⚠️ {item['name']}：已于第{ev.get('chapter', '?')}章终结；"
                f"{str(ev.get('description', '') or '').strip()}"
            )
            if isinstance(resolved_warnings.get(et), list):
                resolved_warnings[et].append(line)
        if len(named) > max_count:
            resolved_warnings["_overflow"] = (
                f"（另有 {len(named) - max_count} 条更早的已终结实体未列出；"
                "下游应视为不可复活/不可用。）"
            )
        return resolved_warnings

    def build_context_for_state_update(self,
                                       chapter_number: int,
                                       chapter_outline: Dict[str, Any],
                                       chapter_content: str,
                                       file_manager,
                                       state_manager=None,
                                       read_only: bool = False) -> Dict[str, Any]:
        """
        为 StateUpdateAgent 构建上下文：
        - 章节内容（本章正文）
        - 本章章节卡（块纲 `章节列表` 中当前章 card，用作"本章本应推进到哪里"的校准锚点）
        - 活跃实体完整状态（与「最近状态追踪」同章节窗口，变化前基准）
        - 冷却实体精简摘要（同窗口内曾出现者）
        - 上一章摘要（连续性判断）
        """
        if not read_only:
            self.entity_manager.update_lifecycle_by_chapter(
                chapter_number, self._cooling_window, self._cold_window,
                self._importance_multiplier)

        chapter_card = self._resolve_current_chapter_card(chapter_number, state_manager)

        _ag = "state_update"
        su_trace_count = self._inj_count(_ag, "最近状态追踪", 2)
        active_details, cooling_summaries = self._build_state_update_entity_injection(
            chapter_number, su_trace_count
        )

        # 上一章摘要：仅用于连续性判断
        prev_summary = ""
        recent_traces = []
        if state_manager is not None:
            recent_traces = state_manager.get_recent_state_traces(chapter_number, count=su_trace_count)
            if recent_traces:
                last_trace = recent_traces[-1]
                prev_summary = json.dumps(last_trace.get("trace_summary", {}), ensure_ascii=False)
        if not prev_summary and chapter_number > 1:
            content = file_manager.load_final_chapter(chapter_number - 1)
            if content:
                prev_summary = content[:300] + "..." if len(content) > 300 else content

        payload: Dict[str, Any] = {
            "章节内容": chapter_content,
        }
        if chapter_card:
            payload["本章章节卡"] = chapter_card
        if self._inj_enabled(_ag, "活跃实体"):
            payload["活跃实体"] = active_details
        if self._inj_enabled(_ag, "冷却实体摘要"):
            payload["冷却实体摘要"] = cooling_summaries
        if self._inj_enabled(_ag, "最近状态追踪"):
            payload["最近状态追踪"] = recent_traces
        if self._inj_enabled(_ag, "上章摘要"):
            payload["上章摘要"] = prev_summary
        return payload

    def build_context_for_quality_check(self,
                                        chapter_number: int,
                                        chapter_outline: Dict[str, Any],
                                        polished_content: str,
                                        file_manager,
                                        state_manager=None,
                                        read_only: bool = False) -> Dict[str, Any]:
        """
        为质量评估 Agent 构建上下文（重构：无块纲依赖，直接从 VolumeOutline 块故事验证）：
        - 待评估正文（多为 Writer 草稿）
        - 块故事（来自 VolumeOutline 卷剧情块，用于验证本章是否越界）
        - 活跃实体 + 冷却实体摘要 + 终结实体警告
        - 最近状态追踪（完整正文窗口起点之前的 N 章）
        - 完整前文
        """
        if not read_only:
            self.entity_manager.update_lifecycle_by_chapter(
                chapter_number, self._cooling_window, self._cold_window,
                self._importance_multiplier)

        # 块故事：从 VolumeOutline 卷剧情块中定位当前章所在块
        block_story = None
        if state_manager is not None:
            try:
                world_state = state_manager.load_world_state()
                block_story = resolve_volume_block_story_for_chapter(
                    chapter_number, world_state, state_manager=state_manager
                )
            except Exception:
                pass

        ref_parts: List[str] = []
        if isinstance(block_story, dict) and block_story:
            ref_parts.append(json.dumps(block_story, ensure_ascii=False))
        elif isinstance(chapter_outline, dict) and chapter_outline:
            ref_parts.append(json.dumps(chapter_outline, ensure_ascii=False))
        ref_parts.append(str(polished_content))
        quality_ref_text = "\n".join(ref_parts)
        active_details, cooling_summaries = self._build_filtered_entity_injection(
            chapter_number,
            quality_ref_text,
            keep_core_characters=True,
            keep_core_for_cooling=False,
        )

        _ag = "quality_check"
        payload: Dict[str, Any] = {
            "章节正文": polished_content,
        }
        if block_story:
            payload["块故事"] = block_story
        chapter_card = self._resolve_current_chapter_card(chapter_number, state_manager)
        if isinstance(chapter_card, dict) and chapter_card:
            payload["本章章节卡"] = chapter_card
        elif isinstance(chapter_outline, dict) and chapter_outline:
            payload["本章章节卡"] = chapter_outline
        qc_full = self._inj_count(_ag, "完整前文", self._full_chapters) if self._inj_enabled(_ag, "完整前文") else 0
        if self._inj_enabled(_ag, "最近状态追踪"):
            qc_trace_count = self._inj_count(_ag, "最近状态追踪", 2)
            payload["最近状态追踪"] = _state_traces_before_full_foreword(
                state_manager, chapter_number, qc_full, qc_trace_count
            )
        if self._inj_enabled(_ag, "活跃实体"):
            payload["活跃实体"] = active_details
        if self._inj_enabled(_ag, "冷却实体摘要"):
            payload["冷却实体摘要"] = cooling_summaries
        if self._inj_enabled(_ag, "终结实体警告"):
            qc_resolved_n = self._inj_count(_ag, "终结实体警告", 50)
            payload["终结实体警告"] = self._build_resolved_warnings(
                max_count=qc_resolved_n if qc_resolved_n > 0 else 50
            )
        if qc_full > 0:
            payload["前文内容"] = self._get_recent_chapters_content(
                chapter_number,
                file_manager,
                state_manager,
                full_count=qc_full,
            )
        return payload

    def retrieve_relevant_context(self,
                                  chapter_number: int,
                                  chapter_outline: Dict[str, Any],
                                  state_manager,
                                  file_manager) -> Dict[str, Any]:
        """兼容旧接口"""
        mentioned_entity_ids = self.extract_entities_from_outline(chapter_outline)
        entity_details = self._get_entity_details(mentioned_entity_ids)
        latest_snapshot = self.snapshot_manager.get_latest_snapshot(chapter_number)
        snapshot_summary = self.snapshot_manager.get_snapshot_summary(latest_snapshot)
        recent_chapters_content = self._get_recent_chapters_content(
            chapter_number,
            file_manager,
            state_manager,
            full_count=self._full_chapters,
        )
        recent_chapters_summary = self._get_recent_chapters_key_info(
            chapter_number, state_manager, self._key_info_chapters)
        return {
            "相关实体": entity_details,
            "里程碑快照": snapshot_summary,
            "前文内容": recent_chapters_content,
            "最近章节关键信息": recent_chapters_summary,
            "提及的实体ID": mentioned_entity_ids
        }

    def extract_entities_from_outline(self, chapter_outline: Dict[str, Any]) -> Dict[str, List[str]]:
        outline_text = json.dumps(chapter_outline, ensure_ascii=False)
        entity_index = self.entity_manager.load_entity_index()
        mentioned = {"characters": [], "locations": [], "items": [], "factions": []}
        for entity_type in mentioned:
            for entity_id, info in entity_index.get(entity_type, {}).items():
                if info["name"] in outline_text:
                    mentioned[entity_type].append(entity_id)
        return mentioned

    def get_entity_summaries(self, entity_ids: Dict[str, List[str]]) -> Dict[str, Any]:
        return self._get_entity_details(entity_ids)

    # ========== 私有方法 ==========

    @staticmethod
    def _character_importance_rank(imp: str) -> int:
        return {"core": 3, "major": 2, "minor": 1}.get(str(imp or "").lower(), 0)

    def _dedupe_writer_characters_by_name(
        self,
        active_details: Dict[str, Any],
        entity_index: Dict[str, Any],
    ) -> None:
        """
        多个 entity_id 共用同一显示名时，只保留一条注入 Writer。

        优先保留 index 中 last_chapter 较新者，其次 importance（major>minor）。
        """
        chars = active_details.get("characters")
        if not isinstance(chars, dict) or len(chars) < 2:
            return
        idx_chars = entity_index.get("characters") or {}
        by_name: Dict[str, List[str]] = {}
        for eid, card in chars.items():
            if not isinstance(card, dict):
                continue
            name = str(idx_chars.get(eid, {}).get("name") or "").strip()
            if not name:
                continue
            by_name.setdefault(name, []).append(eid)

        remove_ids: List[str] = []
        for _name, eids in by_name.items():
            if len(eids) < 2:
                continue

            def _pick_key(eid: str) -> Tuple[int, int, str]:
                info = idx_chars.get(eid, {}) if isinstance(idx_chars.get(eid), dict) else {}
                last = int(info.get("last_chapter") or 0)
                rank = self._character_importance_rank(info.get("importance", "minor"))
                return (last, rank, eid)

            keep = max(eids, key=_pick_key)
            for eid in eids:
                if eid != keep:
                    remove_ids.append(eid)

        for eid in remove_ids:
            chars.pop(eid, None)

    def _get_entity_details(self, entity_ids: Dict[str, List[str]]) -> Dict[str, Any]:
        """与 Writer「活跃实体」同源：按索引重要度分档，供旧接口 / 大纲提及实体检索。"""
        details: Dict[str, Any] = {"characters": {}, "locations": {}, "items": {}, "factions": {}}
        index = self.entity_manager.load_entity_index()
        for entity_type, ids in entity_ids.items():
            if entity_type not in details:
                continue
            for entity_id in ids:
                card = self.entity_manager.get_entity_card(entity_id, entity_type)
                if not card:
                    continue
                info = index.get(entity_type, {}).get(entity_id) or {}
                imp = str(info.get("importance", card.get("importance", "minor")) or "minor").lower()
                tier = writer_entity_card_tier(imp)
                ls = info.get("lifecycle_status") or LIFECYCLE_ACTIVE
                lc_cn = self._lifecycle_to_cn(ls)
                if entity_type == "characters":
                    blob = self._compact_character_for_writer_tier(card, tier, lc_cn)
                    hn = str(card.get("name", "") or "").strip()
                    if hn:
                        blob["_heading_name"] = hn
                    details["characters"][entity_id] = blob
                else:
                    details[entity_type][entity_id] = self._compact_non_character_for_writer_tier(
                        card, entity_type, tier, lc_cn
                    )
        return details

    def _filter_entity_ids_by_reference(self,
                                        entity_ids: Dict[str, List[str]],
                                        reference_text: str,
                                        keep_core_characters: bool = True) -> Dict[str, List[str]]:
        """仅保留当前任务文本里被提及的实体，核心角色可强制保留。"""
        if not reference_text:
            return entity_ids

        entity_index = self.entity_manager.load_entity_index()
        filtered = {"characters": [], "locations": [], "items": [], "factions": []}

        for entity_type, ids in entity_ids.items():
            for entity_id in ids:
                info = entity_index.get(entity_type, {}).get(entity_id, {})
                name = info.get("name", "") or ""
                if not name:
                    continue

                if entity_type == "characters" and keep_core_characters:
                    if info.get("importance", "minor") == "core":
                        filtered["characters"].append(entity_id)
                        continue

                if name in reference_text:
                    filtered[entity_type].append(entity_id)

        return filtered

    def _compact_non_character_for_writer(self, card: Dict[str, Any], entity_type: str) -> Dict[str, Any]:
        cs = card.get("current_state", {}) or {}
        ka = card.get("key_attributes", {}) or {}
        type_cn = {"locations": "地点", "items": "物品", "factions": "阵营", "lore": "秘闻"}.get(entity_type, entity_type)
        base = {
            "名称": card.get("name", ""),
            "类型": type_cn,
        }
        # 地点/物品/阵营：原「摘要」字段改为「描述」（卡片 summary）；不重复注入 key_attributes 的 description
        if entity_type in ("locations", "items", "factions"):
            base["描述"] = card.get("summary", "")
        else:
            base["摘要"] = card.get("summary", "")
        if entity_type == "locations":
            base["状态"] = cs.get("status", "")
            base["危险因素"] = ka.get("hazard", "")
        elif entity_type == "items":
            base["持有者"] = cs.get("owner", "")
            base["状态"] = cs.get("status", "")
            base["效果"] = ka.get("effect", "")
        elif entity_type == "factions":
            base["状态"] = cs.get("status", "")
            base["立场"] = ka.get("stance", "")
            base["目标"] = ka.get("goal", "")
        elif entity_type == "lore":
            base["内容"] = cs.get("content", "")
        return self._remove_empty(base)

    def _compact_summary_for_outline(self, summary: Dict[str, Any], entity_type: str) -> Dict[str, Any]:
        cs = summary.get("current_state", {}) or {}
        if entity_type == "characters":
            return self._remove_empty({
                "名称": summary.get("name", ""),
                "类型": "角色",
                "状态": cs.get("status", ""),
                "位置": cs.get("location", ""),
                "摘要": summary.get("summary", "")
            })
        if entity_type == "items":
            return self._remove_empty({
                "名称": summary.get("name", ""),
                "类型": "物品",
                "持有者": cs.get("owner", ""),
                "状态": cs.get("status", ""),
                "摘要": summary.get("summary", "")
            })
        return self._remove_empty({
            "名称": summary.get("name", ""),
            "类型": {"locations": "地点", "factions": "阵营", "lore": "秘闻"}.get(entity_type, entity_type),
            "状态": cs.get("status", ""),
            "摘要": summary.get("summary", "")
        })

    @staticmethod
    def _trim_map(data: Dict[str, Any], limit: int) -> Dict[str, Any]:
        if not isinstance(data, dict):
            return {}
        items = list(data.items())
        if len(items) <= limit:
            return data
        return dict(items[:limit])

    @staticmethod
    def _importance_to_cn(importance: str) -> str:
        return {"core": "核心", "major": "重要", "minor": "次要"}.get(importance, "次要")

    @staticmethod
    def _lifecycle_to_cn(status: str) -> str:
        return {
            LIFECYCLE_ACTIVE: "活跃",
            LIFECYCLE_COOLING: "冷却",
            LIFECYCLE_COLD: "冷藏",
            LIFECYCLE_RESOLVED: "终结"
        }.get(status, "活跃")

    @classmethod
    def _remove_empty(cls, data: Any):
        if isinstance(data, dict):
            cleaned = {}
            for key, value in data.items():
                compact_value = cls._remove_empty(value)
                if compact_value in ("", None, [], {}, False):
                    continue
                cleaned[key] = compact_value
            return cleaned
        if isinstance(data, list):
            cleaned = [cls._remove_empty(item) for item in data]
            return [item for item in cleaned if item not in ("", None, [], {}, False)]
        return data

    @staticmethod
    def _chapter_title_for_foreword(state_manager, chapter_idx: int) -> str:
        if not state_manager:
            return ""
        outline = state_manager.get_chapter_outline(chapter_idx) or {}
        return str(outline.get("章节名称", "") or "").strip()

    def _foreword_section_marker(
        self, chapter_idx: int, state_manager, kind: str
    ) -> str:
        """kind: 'full' | 'summary'。有细纲章节名时用 【第N章｜名称】，否则保持旧标记便于兼容。"""
        name = self._chapter_title_for_foreword(state_manager, chapter_idx)
        if kind == "full":
            if name:
                return f"【第{chapter_idx}章｜{name}】"
            return f"【第{chapter_idx}章完整内容】"
        if kind == "summary":
            if name:
                return f"【第{chapter_idx}章｜{name}｜摘要】"
            return f"【第{chapter_idx}章摘要】"
        raise ValueError(f"unknown foreword kind: {kind!r}")

    def _get_recent_chapters_content(
        self,
        current_chapter: int,
        file_manager,
        state_manager=None,
        full_count: int = 1,
    ) -> str:
        if current_chapter == 1:
            return ""
        contents = []
        for i in range(max(1, current_chapter - full_count), current_chapter):
            content = file_manager.load_chapter_content(i)
            if content:
                contents.append(
                    f"{self._foreword_section_marker(i, state_manager, 'full')}\n{content}\n"
                )
        return "\n".join(contents)

    def _get_recent_chapters_key_info(self, current_chapter: int,
                                      state_manager, count: int = 3) -> str:
        if current_chapter <= 1:
            return ""
        parts = []
        for i in range(max(1, current_chapter - count), current_chapter):
            outline = state_manager.get_chapter_outline(i)
            if not outline:
                continue
            chapter_name = outline.get("章节名称", f"第{i}章")
            plot_dev = outline.get("剧情发展", [])
            if isinstance(plot_dev, list) and plot_dev:
                key_points = [plot_dev[0]]
                if len(plot_dev) > 1:
                    key_points.append(plot_dev[-1])
                parts.append(f"【{chapter_name}】\n" + "\n".join(f"- {p}" for p in key_points))
        return ("【最近章节关键信息】\n" + "\n\n".join(parts)) if parts else ""


def resolve_volume_block_story_for_chapter(
    chapter_number: int,
    world_state: Dict[str, Any],
    state_manager=None,
) -> Dict[str, Any]:
    """
    从 VolumeOutline 的卷剧情块中定位当前章所在块，返回块故事等字段。

    优先读取 ``state_dir/volume_outlines.json``（与 Writer 一致），再回退到 ``outline.json`` 合并进
    ``world_state['大纲']['卷结构']`` 的数据，避免 LogicCheck 等路径只读到空的「卷剧情块」占位。
    """
    outline = world_state.get("大纲", {}) or {}
    vol_structure = outline.get("卷结构", {}) or {}

    current_vol_blocks: List[Dict[str, Any]] = []
    current_vol: Optional[str] = None
    vol_basic_info: Dict[str, Any] = {}

    if state_manager is not None:
        vol_outlines_file = os.path.join(state_manager.state_dir, "volume_outlines.json")
        if os.path.isfile(vol_outlines_file):
            try:
                with open(vol_outlines_file, "r", encoding="utf-8") as f:
                    vol_outlines_data = json.load(f)
                if isinstance(vol_outlines_data, dict):
                    for vol_name, vol_data in vol_outlines_data.items():
                        if not isinstance(vol_data, dict):
                            continue
                        chap_range = str(vol_data.get("对应章节", "") or "")
                        m = _re_scope.search(r"(\d+)[^\d]+(\d+)", chap_range)
                        if not m:
                            continue
                        start, end = int(m.group(1)), int(m.group(2))
                        if start <= chapter_number <= end:
                            current_vol = str(vol_name)
                            vol_basic_info = vol_data
                            blocks = vol_data.get("卷剧情块", [])
                            current_vol_blocks = (
                                [b for b in blocks if isinstance(b, dict)]
                                if isinstance(blocks, list)
                                else []
                            )
                            break
            except Exception:
                pass

    if not current_vol_blocks:
        for vol_name, vol_data in vol_structure.items():
            if not isinstance(vol_data, dict):
                continue
            chap_range = str(vol_data.get("对应章节", "") or "")
            m = _re_scope.search(r"(\d+)[^\d]+(\d+)", chap_range)
            if not m:
                continue
            start, end = int(m.group(1)), int(m.group(2))
            if start <= chapter_number <= end:
                current_vol = str(vol_name)
                vol_basic_info = vol_data
                current_vol_blocks = _vol_blocks(vol_data)
                break

    if not current_vol_blocks:
        return {
            "卷名": current_vol or "当前卷",
            "块对应章节": f"第{chapter_number}章",
            "块故事": f"第{chapter_number}章所在块（具体块故事待卷纲填充）",
            "本卷基本信息": (
                vol_basic_info or (vol_structure.get(current_vol, {}) if current_vol else {})
            ),
            "驱动力问题": "",
            "块边界标志": "",
        }

    vol_chap = ""
    if current_vol and isinstance(vol_structure.get(current_vol), dict):
        vol_chap = str(vol_structure[current_vol].get("对应章节", "") or "")
    if not vol_chap and vol_basic_info:
        vol_chap = str(vol_basic_info.get("对应章节", "") or "")

    ranges = volume_beat_ranges({"卷剧情块": current_vol_blocks, "对应章节": vol_chap})

    current_block: Optional[Dict[str, Any]] = None
    block_start, block_end = 0, 0
    for start, end, block in ranges:
        if start <= chapter_number <= end:
            current_block = block
            block_start, block_end = start, end
            break

    if current_block is None and ranges:
        block_start, block_end, current_block = ranges[-1][0], ranges[-1][1], ranges[-1][2]

    if not current_block:
        return {
            "卷名": current_vol,
            "块对应章节": "",
            "块故事": "",
            "本卷基本信息": (
                vol_basic_info or (vol_structure.get(current_vol, {}) if current_vol else {})
            ),
        }

    block_scope = format_volume_beat_chapter_scope(block_start, block_end, current_block)

    return {
        "卷名": current_vol,
        "块对应章节": block_scope,
        "块故事": current_block.get("块故事", ""),
        "转线类型": current_block.get("转线类型", ""),
        "主钩子类型": current_block.get("主钩子类型", []),
        "信息差策略": current_block.get("信息差策略", ""),
        "主角修为锚点": current_block.get("主角修为锚点", ""),
        "本卷基本信息": (
            vol_basic_info or (vol_structure.get(current_vol, {}) if current_vol else {})
        ),
    }
