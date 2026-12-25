"""实体维护：按最新出场章节及前 N 章构建正文上下文（不读取出场章之后的内容）。"""

from __future__ import annotations

from typing import Any, Dict, List, Optional


def _timeline_chapter_numbers(entity_card: Optional[Dict[str, Any]]) -> List[int]:
    """从 timeline 提取所有出场章号。"""
    out: List[int] = []
    if not isinstance(entity_card, dict):
        return out
    for entry in entity_card.get("timeline") or []:
        if not isinstance(entry, dict):
            continue
        try:
            ch = int(entry.get("chapter") or 0)
        except (TypeError, ValueError):
            continue
        if ch > 0:
            out.append(ch)
    return out


def resolve_entity_anchor_chapter(
    entity_card: Optional[Dict[str, Any]],
    entity_index_info: Optional[Dict[str, Any]] = None,
) -> int:
    """
    最新出场章锚点：取 timeline / last_appearance / 索引 last_chapter 中的最大值。
    例：timeline 含第 3、4、6、8 章 → 锚点为 8。
    """
    candidates: List[int] = []
    candidates.extend(_timeline_chapter_numbers(entity_card))

    if isinstance(entity_card, dict):
        for key in ("last_appearance", "first_appearance"):
            try:
                v = int(entity_card.get(key) or 0)
            except (TypeError, ValueError):
                v = 0
            if v > 0:
                candidates.append(v)

    if isinstance(entity_index_info, dict):
        try:
            lc = int(entity_index_info.get("last_chapter") or 0)
        except (TypeError, ValueError):
            lc = 0
        if lc > 0:
            candidates.append(lc)

    return max(candidates) if candidates else 0


def load_entity_index_info(
    entity_manager: Any,
    entity_id: str,
    entity_type: str,
) -> Dict[str, Any]:
    """读取实体索引中的 last_chapter 等元信息。"""
    eid = str(entity_id or "").strip()
    etype = str(entity_type or "characters").strip() or "characters"
    if not eid or entity_manager is None:
        return {}
    try:
        index = entity_manager.load_entity_index() or {}
        return dict((index.get(etype) or {}).get(eid) or {})
    except Exception:
        return {}


def build_entity_chapter_context(
    novel_name: str,
    novel_manager: Any,
    entity_card: Optional[Dict[str, Any]],
    *,
    prev_span: int = 2,
    max_body_chars: int = 10000,
    entity_index_info: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    读取最新出场锚点章及其前 prev_span 章正文（不超过锚点章）。
    例：出场于 3/4/6/8 章、prev_span=2 → 读取第 6–8 章。
    """
    appearance_chapters = sorted(set(_timeline_chapter_numbers(entity_card)))
    anchor = resolve_entity_anchor_chapter(entity_card, entity_index_info)
    if anchor < 1:
        return {
            "锚点章节": None,
            "最新出场章": None,
            "出场章节记录": appearance_chapters,
            "读取范围": "",
            "前文章数": max(0, int(prev_span or 0)),
            "章节正文": [],
            "说明": "实体尚无出场章节记录，无法加载正文上下文",
        }

    span = max(0, min(int(prev_span or 0), 5))
    start = max(1, anchor - span)
    chapters: List[Dict[str, Any]] = []

    for ch in range(start, anchor + 1):
        try:
            content = str(
                novel_manager.get_chapter_content(novel_name, ch, "final")
                or novel_manager.get_chapter_content(novel_name, ch)
                or ""
            ).strip()
        except Exception:
            content = ""
        title = ""
        try:
            chapters_meta = novel_manager.list_chapters(novel_name) or []
            for row in chapters_meta:
                if int(row.get("chapter_number") or 0) == ch:
                    title = str(row.get("title") or "").strip()
                    break
        except Exception:
            pass
        if not content:
            continue
        chapters.append({
            "章节号": ch,
            "章节名称": title,
            "正文": content[:max_body_chars],
            "字数": len(content),
            "是否出场章": ch in appearance_chapters,
        })

    range_label = f"第{start}章–第{anchor}章" if start < anchor else f"第{anchor}章"
    return {
        "锚点章节": anchor,
        "最新出场章": anchor,
        "出场章节记录": appearance_chapters,
        "读取范围": range_label,
        "前文章数": span,
        "章节正文": chapters,
        "说明": (
            f"实体曾在 {appearance_chapters or [anchor]} 章出场；"
            f"以最新出场第{anchor}章为锚点，读取其前{span}章至第{anchor}章正文，"
            "不读取出场章之后的内容"
        ),
    }
