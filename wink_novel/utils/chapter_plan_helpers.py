"""章节规划：块纲存储、窗口解析、与对话 work 结果合并。"""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_BOOTSTRAP_BLOCK_COUNT = 3

def _sanitize_vol_key(vol_key: str) -> str:
    s = (vol_key or "").strip() or "未命名卷"
    s = re.sub(r"[/\\|:：]+", "·", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:100] if len(s) > 100 else s


def _storage_key_matches_volume(storage_key: Any, safe_vol: str) -> bool:
    """精确匹配新版「卷名|章段」键；无分隔符的旧键保留兼容模糊匹配。"""
    if not safe_vol:
        return True
    key = str(storage_key or "")
    if "|" in key:
        return key.startswith(f"{safe_vol}|")
    return safe_vol in key

_CHAPTER_RANGE_PATTERNS = (
    re.compile(r"第\s*(\d+)\s*章\s*[-至~～到]\s*第?\s*(\d+)\s*章"),  # 第36章至第40章
    re.compile(r"第\s*(\d+)\s*章\s*[-至~～到]\s*(\d+)\s*章"),  # 第36章至40章
    re.compile(r"第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章"),  # 第36-40章、第36至40章
)
_CHAPTER_RANGE_CONNECTOR_RE = re.compile(
    r"第\s*\d+\s*章?\s*[-至~～到]\s*第?\s*\d+\s*章"
)
_CHAPTER_SINGLE_RE = re.compile(r"第\s*(\d+)\s*章")
_CHAPTER_RANGE_BARE_RE = re.compile(r"(\d+)\s*[-–—~至～到]\s*(\d+)")
_CHAPTER_RANGE_CN_RANGE_RE = re.compile(
    r"第?\s*([一二两三四五六七八九十百]+)\s*[-–—~至～到]\s*第?\s*([一二两三四五六七八九十百]+)\s*章?"
)
_FOLLOWING_CHAPTERS_RE = re.compile(r"(?:后续|后面|接下来|再规划)\s*(\d+)\s*章")
_FOLLOWING_CHAPTERS_CN_RE = re.compile(r"(?:后续|后面|接下来|再规划)([一二两三四五六七八九十百]+)章")
_WRITTEN_PLAN_OVERRIDE_PATTERNS = (
    re.compile(
        r"(?:允许|确认|同意|请|需要|我要).{0,12}"
        r"(?:修改|更新|覆盖|重写).{0,12}(?:已写|已有正文|正文已生成)"
    ),
    re.compile(
        r"(?:修改|更新|覆盖|重写).{0,12}(?:已写|已有正文|正文已生成).{0,10}"
        r"(?:章节规划|剧情规划|章卡)"
    ),
    re.compile(
        r"(?:已写|已有正文|正文已生成).{0,12}(?:章节规划|剧情规划|章卡).{0,10}"
        r"(?:修改|更新|覆盖|重写)"
    ),
)
_CN_DIGIT = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_CN_UNIT = {"十": 10, "百": 100}


def _cn_numeral_to_int(text: str) -> Optional[int]:
    s = str(text or "").strip()
    if not s:
        return None
    if s.isdigit():
        return int(s)
    if s in _CN_DIGIT:
        return _CN_DIGIT[s]
    total = 0
    num = 0
    for ch in s:
        if ch in _CN_DIGIT:
            num = _CN_DIGIT[ch]
        elif ch in _CN_UNIT:
            unit = _CN_UNIT[ch]
            if num == 0:
                num = 1
            total += num * unit
            num = 0
        else:
            return None
    return total + num


def format_chapter_range_label(win_start: int, win_end: int) -> str:
    if win_start == win_end:
        return f"第{win_start}章"
    return f"第{win_start}-{win_end}章"


def explicitly_allows_written_plan_update(text: str) -> bool:
    """用户是否明确授权修改已有正文对应的规划，而非仅提到这些章节。"""
    message = str(text or "").strip()
    return bool(message) and any(
        pattern.search(message)
        for pattern in _WRITTEN_PLAN_OVERRIDE_PATTERNS
    )


def parse_chapter_range(text: str) -> Optional[Tuple[int, int]]:
    """解析章节闭区间；支持第1-10章、第1章-第10章、1-100、第一至十章等。"""
    s = str(text or "").strip()
    if not s:
        return None
    for pattern in _CHAPTER_RANGE_PATTERNS:
        m = pattern.search(s)
        if m:
            a, b = int(m.group(1)), int(m.group(2))
            if b < a:
                a, b = b, a
            return a, b
    if _CHAPTER_RANGE_CONNECTOR_RE.search(s):
        return None
    m_cn = _CHAPTER_RANGE_CN_RANGE_RE.search(s)
    if m_cn:
        a = _cn_numeral_to_int(m_cn.group(1))
        b = _cn_numeral_to_int(m_cn.group(2))
        if a and b:
            if b < a:
                a, b = b, a
            return a, b
    m2 = _CHAPTER_SINGLE_RE.search(s)
    if m2:
        n = int(m2.group(1))
        return n, n
    m_cn_one = re.search(r"第?\s*([一二两三四五六七八九十百]+)\s*章", s)
    if m_cn_one:
        n = _cn_numeral_to_int(m_cn_one.group(1))
        if n:
            return n, n
    # 裸数字范围只作为旧数据标签兼容兜底，并放在明确“第N章”之后。
    # 这样“第1卷第10章”“第20章，目标3000字”不会被两个无关数字扩成批量范围。
    m_bare = _CHAPTER_RANGE_BARE_RE.search(s)
    if m_bare:
        a, b = int(m_bare.group(1)), int(m_bare.group(2))
        if b < a:
            a, b = b, a
        return a, b
    return None


def normalize_chapter_range_label(text: str) -> str:
    """将各类章节跨度规范为「第{a}-{b}章」或「第{n}章」；无法解析时返回去空白原文。"""
    raw = str(text or "").strip()
    if not raw:
        return ""
    br = parse_chapter_range(raw)
    if not br:
        return raw
    return format_chapter_range_label(br[0], br[1])


def _split_range_evenly(start: int, end: int, parts: int) -> List[Tuple[int, int]]:
    if parts < 1 or start <= 0 or end < start:
        return []
    n = max(1, int(parts))
    spans: List[Tuple[int, int]] = []
    cursor = start
    for i in range(n):
        remaining_parts = n - i
        remaining = end - cursor + 1
        if remaining <= 0:
            break
        span = max(1, remaining // remaining_parts)
        seg_end = min(end, cursor + span - 1)
        spans.append((cursor, seg_end))
        cursor = seg_end + 1
    if spans:
        spans[-1] = (spans[-1][0], end)
    return spans


def _assign_block_ranges_from_volume(
    blocks: List[Dict[str, Any]],
    vol_start: int,
    vol_end: int,
) -> List[Dict[str, Any]]:
    if not blocks or vol_start <= 0 or vol_end < vol_start:
        return blocks
    out = [dict(b) for b in blocks if isinstance(b, dict)]
    if not out:
        return out
    missing = [
        i for i, b in enumerate(out)
        if not parse_chapter_range(str(b.get("对应章节") or ""))
    ]
    if not missing:
        return out
    if len(out) == 1:
        out[0]["对应章节"] = format_chapter_range_label(vol_start, vol_end)
        return out
    if len(missing) == len(out):
        for i, (s, e) in enumerate(_split_range_evenly(vol_start, vol_end, len(out))):
            out[i]["对应章节"] = format_chapter_range_label(s, e)
        return out
    # 部分块已有区间：只把「尚未覆盖」的连续空档分给缺失块，禁止整卷填到单块上（会重叠污染）
    covered: set = set()
    for i, b in enumerate(out):
        if i in missing:
            continue
        br = parse_chapter_range(str(b.get("对应章节") or ""))
        if not br:
            continue
        for n in range(br[0], br[1] + 1):
            if vol_start <= n <= vol_end:
                covered.add(n)
    uncovered = [n for n in range(vol_start, vol_end + 1) if n not in covered]
    if not uncovered:
        return out
    n_miss = len(missing)
    for mi, idx in enumerate(missing):
        remaining_parts = n_miss - mi
        remaining = len(uncovered)
        if remaining <= 0:
            break
        take = max(1, remaining // remaining_parts)
        chunk = uncovered[:take]
        uncovered = uncovered[take:]
        if chunk and chunk[-1] - chunk[0] + 1 == len(chunk):
            out[idx]["对应章节"] = format_chapter_range_label(chunk[0], chunk[-1])
    return out


def normalize_volume_outline_entry(vo: Dict[str, Any], vol_key: str = "") -> Tuple[Dict[str, Any], bool]:
    """规范单卷卷纲中的对应章节与块区间。"""
    if not isinstance(vo, dict):
        return {}, False
    base = dict(vo)
    changed = False
    vol_name = str(base.get("卷名") or vol_key or "").strip()
    if vol_name and base.get("卷名") != vol_name:
        base["卷名"] = vol_name
        changed = True
    vol_range_raw = str(base.get("对应章节") or "").strip()
    vol_range = normalize_chapter_range_label(vol_range_raw)
    if vol_range and vol_range != vol_range_raw:
        base["对应章节"] = vol_range
        changed = True
    elif vol_range:
        base["对应章节"] = vol_range
    vol_bounds = parse_chapter_range(base.get("对应章节") or "")
    blocks = list(base.get("卷剧情块") or [])
    new_blocks: List[Dict[str, Any]] = []
    for b in blocks:
        if not isinstance(b, dict):
            continue
        blk = dict(b)
        raw = str(blk.get("对应章节") or "").strip()
        norm = normalize_chapter_range_label(raw)
        if norm and norm != raw:
            blk["对应章节"] = norm
            changed = True
        elif norm:
            blk["对应章节"] = norm
        new_blocks.append(blk)
    if vol_bounds and new_blocks:
        filled = _assign_block_ranges_from_volume(new_blocks, vol_bounds[0], vol_bounds[1])
        if filled != new_blocks:
            changed = True
        new_blocks = filled
    if new_blocks != list(base.get("卷剧情块") or []):
        base["卷剧情块"] = new_blocks
        changed = True
    return base, changed


def normalize_volume_outlines(volume_outlines: Optional[Dict[str, Any]]) -> Tuple[Dict[str, Any], bool]:
    if not isinstance(volume_outlines, dict) or not volume_outlines:
        return {}, False
    out = dict(volume_outlines)
    changed_any = False
    for vk, vo in volume_outlines.items():
        key = str(vk or "").strip()
        if not key:
            continue
        normalized, changed = normalize_volume_outline_entry(
            vo if isinstance(vo, dict) else {},
            key,
        )
        if changed:
            out[key] = normalized
            changed_any = True
        elif key not in out:
            out[key] = normalized
    return out, changed_any


def validate_chapter_count_and_ranges(
    outline: Dict[str, Any],
    volume_outlines: Dict[str, Any],
    written_chapters: Optional[List[int]] = None,
) -> int:
    """校验章节数联改后的卷/块范围，成功时返回总章节数。"""
    outline = outline if isinstance(outline, dict) else {}
    volume_outlines = volume_outlines if isinstance(volume_outlines, dict) else {}
    volume_structure = outline.get("卷结构")
    if not isinstance(volume_structure, dict) or not volume_structure:
        raise ValueError("卷结构不能为空")

    volume_ranges: List[Tuple[int, int, str]] = []
    for vol_key, entry in volume_structure.items():
        key = str(vol_key or "").strip()
        if not key or not isinstance(entry, dict):
            raise ValueError("卷结构包含无效卷")
        resolved = volume_outlines.get(key)
        resolved = resolved if isinstance(resolved, dict) else {}
        raw_range = str(resolved.get("对应章节") or entry.get("对应章节") or "").strip()
        bounds = parse_chapter_range(raw_range)
        if not bounds:
            raise ValueError(f"{key} 缺少可解析的对应章节")
        volume_ranges.append((bounds[0], bounds[1], key))

        blocks = resolved.get("卷剧情块")
        if not isinstance(blocks, list) or not blocks:
            blocks = entry.get("卷剧情块")
        if not isinstance(blocks, list) or not blocks:
            raise ValueError(f"{key} 至少需要一个剧情块")
        block_ranges: List[Tuple[int, int]] = []
        for block_index, block in enumerate(blocks):
            if not isinstance(block, dict):
                raise ValueError(f"{key} 第{block_index + 1}块无效")
            block_bounds = parse_chapter_range(str(block.get("对应章节") or ""))
            if not block_bounds:
                raise ValueError(f"{key} 第{block_index + 1}块缺少可解析的对应章节")
            if block_bounds[0] < bounds[0] or block_bounds[1] > bounds[1]:
                raise ValueError(f"{key} 第{block_index + 1}块超出本卷范围")
            block_ranges.append(block_bounds)
        block_ranges.sort()
        cursor = bounds[0]
        for start, end in block_ranges:
            if start != cursor:
                raise ValueError(f"{key} 的剧情块范围存在重叠或断档（期望从第{cursor}章开始）")
            cursor = end + 1
        if cursor != bounds[1] + 1:
            raise ValueError(f"{key} 的剧情块未完整覆盖本卷章节范围")

    volume_ranges.sort()
    cursor = 1
    for start, end, key in volume_ranges:
        if start != cursor:
            raise ValueError(f"{key} 与前卷范围存在重叠或断档（期望从第{cursor}章开始）")
        cursor = end + 1
    range_total = cursor - 1

    raw_total = (outline.get("小说信息") or {}).get("总章节数")
    try:
        total = int(raw_total or range_total)
    except (TypeError, ValueError) as error:
        raise ValueError("总章节数必须是正整数") from error
    if total < 1:
        raise ValueError("总章节数必须是正整数")
    if total != range_total:
        raise ValueError(f"总章节数为 {total}，但卷范围实际覆盖至第 {range_total} 章")
    written = [int(number) for number in (written_chapters or []) if int(number) > 0]
    if written and max(written) > total:
        raise ValueError(f"总章节数不能小于已写正文的最大章号 {max(written)}")
    return total


def normalize_outline_volume_structure(outline: Optional[Dict[str, Any]]) -> Tuple[Dict[str, Any], bool]:
    """规范大纲「卷结构」内各卷及卷剧情块的对应章节写法。"""
    if not isinstance(outline, dict):
        return outline or {}, False
    vol_structure = outline.get("卷结构")
    if not isinstance(vol_structure, dict) or not vol_structure:
        return outline, False
    merged = dict(outline)
    vols = dict(vol_structure)
    changed = False
    for vol_key, vol_data in vol_structure.items():
        if not isinstance(vol_data, dict):
            continue
        entry = dict(vol_data)
        raw_range = str(entry.get("对应章节") or "").strip()
        norm_range = normalize_chapter_range_label(raw_range)
        if norm_range and norm_range != raw_range:
            entry["对应章节"] = norm_range
            changed = True
        elif norm_range:
            entry["对应章节"] = norm_range
        vol_bounds = parse_chapter_range(entry.get("对应章节") or "")
        blocks = entry.get("卷剧情块")
        if isinstance(blocks, list) and blocks:
            norm_blocks = []
            for b in blocks:
                if not isinstance(b, dict):
                    continue
                blk = dict(b)
                br_raw = str(blk.get("对应章节") or "").strip()
                br_norm = normalize_chapter_range_label(br_raw)
                if br_norm and br_norm != br_raw:
                    blk["对应章节"] = br_norm
                    changed = True
                elif br_norm:
                    blk["对应章节"] = br_norm
                norm_blocks.append(blk)
            if vol_bounds and norm_blocks:
                filled = _assign_block_ranges_from_volume(norm_blocks, vol_bounds[0], vol_bounds[1])
                if filled != norm_blocks:
                    changed = True
                norm_blocks = filled
            if norm_blocks != blocks:
                entry["卷剧情块"] = norm_blocks
                changed = True
        vols[vol_key] = entry
    if changed:
        merged["卷结构"] = vols
    return merged, changed


def bootstrap_volume_outlines_from_outline(outline: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """volume_outlines.json 尚不存在时，用大纲「卷结构」生成最小卷纲骨架。"""
    if not isinstance(outline, dict):
        return {}
    outline, _ = normalize_outline_volume_structure(outline)
    vol_structure = outline.get("卷结构")
    if not isinstance(vol_structure, dict) or not vol_structure:
        return {}
    result: Dict[str, Any] = {}
    for vol_key, vol_data in vol_structure.items():
        if not isinstance(vol_data, dict):
            continue
        vol_name = str(vol_key or "").strip()
        if not vol_name:
            continue
        chap_range = normalize_chapter_range_label(str(vol_data.get("对应章节") or "").strip())
        vol_bounds = parse_chapter_range(chap_range)
        blocks_from_outline = vol_data.get("卷剧情块")
        if isinstance(blocks_from_outline, list) and blocks_from_outline:
            vol_blocks = [dict(b) for b in blocks_from_outline if isinstance(b, dict)]
            for i, b in enumerate(vol_blocks):
                norm = normalize_chapter_range_label(str(b.get("对应章节") or "").strip())
                if norm:
                    b["对应章节"] = norm
                    vol_blocks[i] = b
            if vol_bounds:
                vol_blocks = _assign_block_ranges_from_volume(vol_blocks, vol_bounds[0], vol_bounds[1])
        elif vol_bounds:
            vol_blocks = []
            spans = _split_range_evenly(vol_bounds[0], vol_bounds[1], DEFAULT_BOOTSTRAP_BLOCK_COUNT)
            for i, (s, e) in enumerate(spans):
                vol_blocks.append({
                    "块序号": i + 1,
                    "块标题": vol_name if len(spans) == 1 else f"{vol_name}·块{i + 1}",
                    "对应章节": format_chapter_range_label(s, e),
                    "块故事": "",
                })
        else:
            vol_blocks = [{
                "块标题": vol_name,
                "对应章节": chap_range,
                "块故事": "",
            }]
        result[vol_name] = {
            "卷名": vol_name,
            "对应章节": chap_range,
            "卷剧情块": vol_blocks,
        }
    return result


def _block_bounds(
    block: Dict[str, Any],
    vol_chapter_range: str = "",
) -> Tuple[int, int]:
    for src in (
        str((block or {}).get("对应章节") or ""),
        str(vol_chapter_range or ""),
    ):
        br = parse_chapter_range(src)
        if br:
            return br
    return 1, 10


def parse_chapter_request_from_message(
    text: str,
    block_start: int,
    block_end: int,
    *,
    anchor_chapter: Optional[int] = None,
) -> Optional[Tuple[int, int, str]]:
    """从用户话术解析章级规划范围，如「前三章」「第1-3章」「第36章至第40章」「后续五章」。"""
    s = str(text or "").strip()
    if not s:
        return None

    m = re.search(r"前\s*(\d+)\s*章", s)
    if m:
        n = max(1, int(m.group(1)))
        ws = block_start
        we = min(block_end, block_start + n - 1)
        return ws, we, f"第{ws}-{we}章"

    m = re.search(r"前([一二两三四五六七八九十百]+)章", s)
    if m:
        n = _cn_numeral_to_int(m.group(1))
        if n and n > 0:
            ws = block_start
            we = min(block_end, block_start + n - 1)
            return ws, we, f"第{ws}-{we}章"

    br = parse_chapter_range(s)
    if br:
        ws, we = br
        ws = max(block_start, ws)
        we = min(block_end, we)
        if ws <= we:
            return ws, we, format_chapter_range_label(ws, we)

    following_n: Optional[int] = None
    m = _FOLLOWING_CHAPTERS_RE.search(s)
    if m:
        following_n = max(1, int(m.group(1)))
    else:
        m = _FOLLOWING_CHAPTERS_CN_RE.search(s)
        if m:
            following_n = _cn_numeral_to_int(m.group(1))
            if following_n is not None:
                following_n = max(1, following_n)
    if following_n:
        ws = max(block_start, int(anchor_chapter or block_start))
        we = min(block_end, ws + following_n - 1)
        if ws <= we:
            return ws, we, format_chapter_range_label(ws, we)

    chapter_nums: List[int] = []
    for m in re.finditer(r"第\s*([一二两三四五六七八九十百\d]+)\s*章", s):
        raw = m.group(1).strip()
        if re.match(r"^\d+\s*[-至~～]", raw):
            continue
        n = int(raw) if raw.isdigit() else _cn_numeral_to_int(raw)
        if n and block_start <= n <= block_end:
            chapter_nums.append(n)
    if chapter_nums and _CHAPTER_RANGE_CONNECTOR_RE.search(s):
        ws, we = min(chapter_nums), max(chapter_nums)
        return ws, we, format_chapter_range_label(ws, we)

    singles = _CHAPTER_SINGLE_RE.findall(s)
    if len(singles) == 1 and ("章" in s) and not _CHAPTER_RANGE_CONNECTOR_RE.search(s):
        n = int(singles[0])
        if block_start <= n <= block_end:
            return n, n, format_chapter_range_label(n, n)
    return None


def resolve_plan_window(
    *,
    block: Dict[str, Any],
    block_outlines: Dict[str, Any],
    vol_key: str,
    written_chapters: Optional[List[int]] = None,
    window_label: str = "",
    user_message: str = "",
    span: int = 10,
    vol_chapter_range: str = "",
) -> Tuple[int, int, str]:
    """确定本次章级规划的闭区间；用户话术优先于已有 window_label。"""
    b_start, b_end = _block_bounds(block, vol_chapter_range)

    default_ws, default_we, _ = block_plan_window(
        block,
        block_outlines=block_outlines,
        vol_key=vol_key,
        written_chapters=written_chapters,
        span=span,
        vol_chapter_range=vol_chapter_range,
    )

    if user_message:
        req = parse_chapter_request_from_message(
            user_message,
            b_start,
            b_end,
            anchor_chapter=default_ws,
        )
        if req:
            return req

    if window_label:
        wr = parse_chapter_range(window_label)
        if wr:
            ws, we = wr
            ws = max(b_start, ws)
            we = min(b_end, we)
            if ws <= we:
                return ws, we, format_chapter_range_label(ws, we)

    return default_ws, default_we, format_chapter_range_label(default_ws, default_we)


def filter_block_outline_to_range(
    block_outline: Dict[str, Any],
    win_start: int,
    win_end: int,
) -> Dict[str, Any]:
    """仅保留指定章号范围内的章节卡，并同步段落标签。"""
    bo = dict(block_outline or {})
    kept: List[Dict[str, Any]] = []
    for ch in bo.get("章节列表") or []:
        if not isinstance(ch, dict):
            continue
        n = chapter_num_from_card(ch)
        if n is not None and win_start <= n <= win_end:
            kept.append(dict(ch))
    kept.sort(key=lambda c: chapter_num_from_card(c) or 0)
    bo["章节列表"] = kept
    if win_start == win_end:
        bo["段落"] = f"第{win_start}章"
    else:
        bo["段落"] = f"第{win_start}-{win_end}章"
    return bo


def chapter_nums_from_block_outline(block_outline: Dict[str, Any]) -> List[int]:
    nums: List[int] = []
    for ch in (block_outline or {}).get("章节列表") or []:
        n = chapter_num_from_card(ch)
        if n is not None:
            nums.append(n)
    return sorted(set(nums))


def reconcile_plan_window_for_persist(
    *,
    win_start: int,
    win_end: int,
    range_label: str,
    raw_bo: Dict[str, Any],
    user_message: str,
    block: Dict[str, Any],
    block_outlines: Dict[str, Any],
    vol_key: str,
    written_chapters: Optional[List[int]] = None,
    span: int = 10,
    vol_chapter_range: str = "",
) -> Tuple[int, int, str]:
    """
    落盘前再次对齐规划窗口：优先用户话术，必要时在块范围内接纳模型输出的连续章段。
    """
    b_start, b_end = _block_bounds(block, vol_chapter_range)
    ws, we = int(win_start), int(win_end)

    default_ws, _, _ = block_plan_window(
        block,
        block_outlines=block_outlines,
        vol_key=vol_key,
        written_chapters=written_chapters,
        span=span,
        vol_chapter_range=vol_chapter_range,
    )
    if user_message:
        req = parse_chapter_request_from_message(
            user_message,
            b_start,
            b_end,
            anchor_chapter=default_ws,
        )
        if req:
            ws, we, range_label = req

    nums = chapter_nums_from_block_outline(raw_bo)
    if len(nums) >= 2:
        out_lo, out_hi = nums[0], nums[-1]
        contiguous = (out_hi - out_lo + 1 == len(nums))
        in_block = b_start <= out_lo <= out_hi <= b_end
        if contiguous and in_block and (out_lo < ws or out_hi > we):
            parsed = parse_chapter_range(user_message or "")
            if parsed and parsed[0] <= out_lo and parsed[1] >= out_hi:
                ws, we = max(b_start, parsed[0]), min(b_end, parsed[1])
            elif _CHAPTER_RANGE_CONNECTOR_RE.search(user_message or ""):
                ws, we = max(b_start, min(ws, out_lo)), min(b_end, max(we, out_hi))
            else:
                following = _FOLLOWING_CHAPTERS_RE.search(user_message or "")
                if not following:
                    following = _FOLLOWING_CHAPTERS_CN_RE.search(user_message or "")
                if following and out_lo >= ws and out_hi > we:
                    ws, we = max(b_start, min(ws, out_lo)), min(b_end, max(we, out_hi))

    return ws, we, format_chapter_range_label(ws, we)


def chapter_num_from_card(card: Dict[str, Any]) -> Optional[int]:
    if not isinstance(card, dict):
        return None
    for key in ("章节号", "章号"):
        m = _CHAPTER_SINGLE_RE.search(str(card.get(key) or ""))
        if m:
            return int(m.group(1))
    return None


def window_bounds(anchor: int, span: int = 10) -> Tuple[int, int]:
    """与 memory_retriever._chapter_window_bounds 一致：anchor 为中心窗口。"""
    try:
        c = max(1, int(anchor))
    except (TypeError, ValueError):
        c = 1
    r = max(1, int(span))
    lo = max(1, c - r)
    hi = max(lo, c + r)
    return lo, hi


def block_plan_window(
    block: Dict[str, Any],
    *,
    block_outlines: Dict[str, Any],
    vol_key: str,
    written_chapters: Optional[List[int]] = None,
    span: int = 10,
    vol_chapter_range: str = "",
) -> Tuple[int, int, str]:
    """
    返回 (win_start, win_end, range_label) 供规划对话使用。
    优先从块内第一个缺「本章剧情」的章起算窗口；若均已规划则取块末窗口。
    """
    block = block or {}
    b_start, b_end = _block_bounds(block, vol_chapter_range)
    if (
        b_start == 1
        and b_end == 10
        and not parse_chapter_range(str(block.get("对应章节") or ""))
        and not parse_chapter_range(str(vol_chapter_range or ""))
    ):
        return 1, min(10, span * 2 + 1), f"第1-{min(10, span * 2 + 1)}章"
    written = set(int(x) for x in (written_chapters or []) if x)

    def _has_plot(ch: int) -> bool:
        card = resolve_chapter_card(ch, block_outlines, vol_key)
        return bool(str((card or {}).get("本章剧情") or "").strip())

    anchor = b_start
    found_gap = False
    for ch in range(b_start, b_end + 1):
        if ch not in written and not _has_plot(ch):
            anchor = ch
            found_gap = True
            break
    else:
        anchor = max(b_start, b_end - span + 1)

    if found_gap:
        # 从首个真正待规划章向后取窗，禁止把前面已写/已规划章节重新带入批量生成。
        win_start = max(b_start, anchor)
        win_end = min(b_end, win_start + max(1, int(span)) - 1)
    else:
        win_start = max(b_start, anchor)
        win_end = b_end
    return win_start, win_end, f"第{win_start}-{win_end}章"


def resolve_chapter_card(
    chapter_number: int,
    block_outlines: Dict[str, Any],
    vol_key: str = "",
) -> Optional[Dict[str, Any]]:
    """从 block_outlines.json 全量 dict 中查找某章章节卡。"""
    if not isinstance(block_outlines, dict):
        return None
    safe_vol = _sanitize_vol_key(vol_key)
    candidates: List[Tuple[int, int, Dict[str, Any]]] = []
    for key, outline in block_outlines.items():
        if not isinstance(outline, dict):
            continue
        if not _storage_key_matches_volume(key, safe_vol):
            continue
        br = parse_chapter_range(str(outline.get("段落") or key))
        if not br:
            continue
        start, end = br
        if start <= chapter_number <= end:
            span = end - start
            candidates.append((span, start, outline))
    if not candidates:
        return None
    candidates.sort(key=lambda x: (x[0], -x[1]))
    outline = candidates[0][2]
    for ch in outline.get("章节列表") or []:
        if not isinstance(ch, dict):
            continue
        n = chapter_num_from_card(ch)
        if n == chapter_number:
            return ch
    return None


def find_block_outline_entry(
    block_outlines: Dict[str, Any],
    vol_key: str,
    window_label: str,
    *,
    prefer_widest: bool = False,
) -> Tuple[Optional[str], Optional[Dict[str, Any]]]:
    """返回 (storage_key, outline)。prefer_widest=True 时用于落盘合并。"""
    br = parse_chapter_range(window_label)
    if not br:
        return None, None
    ws, we = br
    safe_vol = _sanitize_vol_key(vol_key)
    best_key: Optional[str] = None
    best_outline: Optional[Dict[str, Any]] = None
    best_span = -1 if prefer_widest else 10**9
    for key, outline in (block_outlines or {}).items():
        if not isinstance(outline, dict):
            continue
        if not _storage_key_matches_volume(key, safe_vol):
            continue
        obr = parse_chapter_range(str(outline.get("段落") or key))
        if not obr:
            continue
        os_, oe = obr
        if os_ <= ws and oe >= we:
            span = oe - os_
            if prefer_widest:
                if span > best_span:
                    best_span = span
                    best_key = key
                    best_outline = outline
            elif span < best_span:
                best_span = span
                best_key = key
                best_outline = outline
    return best_key, best_outline


def find_block_outline_for_window(
    block_outlines: Dict[str, Any],
    vol_key: str,
    window_label: str,
) -> Optional[Dict[str, Any]]:
    _, outline = find_block_outline_entry(block_outlines, vol_key, window_label, prefer_widest=False)
    return outline


def block_storage_hint(
    block: Dict[str, Any],
    existing: Optional[Dict[str, Any]],
    range_label: str,
) -> str:
    """落盘时优先用已有块纲的段落标签，其次卷剧情块对应章节。"""
    if isinstance(existing, dict):
        para = str(existing.get("段落") or "").strip()
        if para:
            return para
    corr = str((block or {}).get("对应章节") or "").strip()
    if corr:
        return corr
    return str(range_label or "").strip()


def merge_block_outline_work(
    existing: Optional[Dict[str, Any]],
    work_outline: Dict[str, Any],
    *,
    range_label: str,
    storage_range_label: str = "",
) -> Dict[str, Any]:
    """合并对话 work 的 block_outline 到已有块纲（按章号覆盖/追加）。"""
    work_outline = work_outline if isinstance(work_outline, dict) else {}
    base = dict(existing) if isinstance(existing, dict) else {}
    hint = str(storage_range_label or range_label or "").strip()
    existing_para = str(base.get("段落") or "").strip()
    incoming_para = str(work_outline.get("段落") or range_label or "").strip()
    existing_range = parse_chapter_range(existing_para)
    incoming_range = parse_chapter_range(incoming_para)
    hint_range = parse_chapter_range(hint)
    # 单章/窄窗口更新时保留整块段落标签（如第1-10章），避免落盘键分裂
    if existing_range and incoming_range:
        es, ee = existing_range
        is_, ie = incoming_range
        if es <= is_ and ee >= ie and (ee - es) >= (ie - is_):
            base["段落"] = existing_para
        elif hint_range and (hint_range[1] - hint_range[0]) >= (ie - is_):
            hs, he = hint_range
            base["段落"] = f"第{hs}-{he}章" if hs != he else f"第{hs}章"
        elif incoming_para:
            base["段落"] = incoming_para
    elif hint_range:
        hs, he = hint_range
        base["段落"] = f"第{hs}-{he}章" if hs != he else f"第{hs}章"
    elif existing_para:
        base["段落"] = existing_para
    elif incoming_para:
        base["段落"] = incoming_para
    incoming = work_outline.get("章节列表")
    if not isinstance(incoming, list):
        incoming = []
    by_num: Dict[int, Dict[str, Any]] = {}
    for ch in base.get("章节列表") or []:
        if isinstance(ch, dict):
            n = chapter_num_from_card(ch)
            if n is not None:
                by_num[n] = dict(ch)
    for ch in incoming:
        if not isinstance(ch, dict):
            continue
        n = chapter_num_from_card(ch)
        if n is None:
            continue
        prev = by_num.get(n) or {}
        merged = {**prev, **ch}
        plot_text = str(merged.get("本章剧情") or "").strip()
        st = str(merged.get("规划状态") or "").strip().lower()
        if plot_text and st != "written":
            merged["规划状态"] = "approved"
        elif not st:
            merged["规划状态"] = str(prev.get("规划状态") or "draft")
        by_num[n] = merged
    base["章节列表"] = [by_num[k] for k in sorted(by_num.keys())]
    return base


def clear_chapters_in_block_outline(
    block_outline: Dict[str, Any],
    win_start: int,
    win_end: int,
    *,
    written_chapters: Optional[List[int]] = None,
) -> Tuple[Dict[str, Any], int]:
    """清空指定章号范围内的全部章节规划字段；已写正文章节跳过不清空。返回 (outline, skipped_written_count)。"""
    written_set = {int(n) for n in (written_chapters or []) if n}
    out = dict(block_outline or {})
    kept: List[Dict[str, Any]] = []
    skipped = 0
    for ch in out.get("章节列表") or []:
        if not isinstance(ch, dict):
            continue
        n = chapter_num_from_card(ch)
        item = dict(ch)
        if n is not None and win_start <= n <= win_end:
            if n in written_set:
                skipped += 1
            else:
                item = clear_chapter_plan_card_fields(item)
        kept.append(item)
    out["章节列表"] = kept
    return out, skipped


def patch_chapter_plot_in_block_outline(
    block_outline: Dict[str, Any],
    chapter_num: int,
    plot_text: str,
) -> Dict[str, Any]:
    """手动更新单章本章剧情（保留其它字段）。"""
    return patch_chapter_field_in_block_outline(
        block_outline,
        chapter_num,
        "本章剧情",
        plot_text,
    )


CHAPTER_PLAN_UI_FIELDS = (
    "章节名称",
    "本章剧情",
    "本章目标",
    "主角修为变化",
    "关键事件",
    "场景设定",
    "冲突",
    "伏笔",
    "章末钩子",
)


def clear_chapter_plan_card_fields(ch: Dict[str, Any]) -> Dict[str, Any]:
    """清空单章全部 UI 规划字段（删除/清空规划时使用）。"""
    item = dict(ch or {})
    for key in CHAPTER_PLAN_UI_FIELDS:
        item[key] = ""
    item["规划状态"] = "draft"
    return item


def extract_chapter_plan_ui_fields(obj: Optional[Dict[str, Any]]) -> Dict[str, str]:
    """从 LLM/卡片对象提取前端章节规划字段。"""
    src = obj if isinstance(obj, dict) else {}
    out: Dict[str, str] = {}
    for key in CHAPTER_PLAN_UI_FIELDS:
        val = str(src.get(key) or "").strip()
        if val:
            out[key] = val
    return out


def patch_chapter_field_in_block_outline(
    block_outline: Dict[str, Any],
    chapter_num: int,
    field: str,
    value: str,
) -> Dict[str, Any]:
    """手动更新单章规划字段（保留其它字段）。"""
    field = str(field or "").strip() or "本章剧情"
    if field not in CHAPTER_PLAN_UI_FIELDS:
        raise ValueError(f"unsupported chapter field: {field}")
    out = dict(block_outline or {})
    by_num: Dict[int, Dict[str, Any]] = {}
    for ch in out.get("章节列表") or []:
        if not isinstance(ch, dict):
            continue
        n = chapter_num_from_card(ch)
        if n is not None:
            by_num[n] = dict(ch)
    item = dict(by_num.get(chapter_num) or {})
    item["章节号"] = item.get("章节号") or f"第{chapter_num}章"
    text = str(value or "").strip()
    item[field] = text
    if field == "本章剧情":
        if text:
            item["规划状态"] = str(item.get("规划状态") or "approved")
        else:
            item["规划状态"] = "draft"
    by_num[chapter_num] = item
    out["章节列表"] = [by_num[k] for k in sorted(by_num.keys())]
    return out


def build_previous_block_context(
    *,
    blocks: List[Any],
    block_index: int,
    block_outlines: Dict[str, Any],
    vol_key: str,
) -> Optional[Dict[str, Any]]:
    """上一剧情块摘要，供下一块规划时承接末章局面。"""
    if block_index <= 0 or not isinstance(blocks, list):
        return None
    prev = blocks[block_index - 1]
    if not isinstance(prev, dict):
        return None
    prev_range = str(prev.get("对应章节") or "").strip()
    br = parse_chapter_range(prev_range)
    last_card: Optional[Dict[str, Any]] = None
    if br:
        last_card = resolve_chapter_card(br[1], block_outlines, vol_key)
    ctx: Dict[str, Any] = {
        "块序号": block_index,
        "块标题": str(prev.get("块标题") or "").strip(),
        "对应章节": prev_range,
        "块故事": str(prev.get("块故事") or "").strip(),
        "承接说明": (
            "规划当前块时，开局应自然承接上一块末章钩子与局面；"
            "勿重复上一块已完成的转折，可引用末章遗留冲突作为本块起点。"
        ),
    }
    if last_card:
        ctx["末章局面"] = {
            "章节号": last_card.get("章节号") or f"第{br[1]}章",
            "本章剧情": str(last_card.get("本章剧情") or "").strip(),
            "章末钩子": str(last_card.get("章末钩子") or "").strip(),
        }
    return ctx


def prune_subset_block_outline_keys(
    block_outlines: Dict[str, Any],
    vol_key: str,
    parent_start: int,
    parent_end: int,
    keep_key: str = "",
) -> List[str]:
    """删除严格落在父区间内的窄块纲键（单章更新误建的重复项）。"""
    safe_vol = _sanitize_vol_key(vol_key)
    removed: List[str] = []
    parent_span = parent_end - parent_start
    if parent_span <= 0:
        return removed
    for key in list((block_outlines or {}).keys()):
        if key == keep_key:
            continue
        if not _storage_key_matches_volume(key, safe_vol):
            continue
        outline = block_outlines.get(key)
        if not isinstance(outline, dict):
            continue
        r = parse_chapter_range(str(outline.get("段落") or key))
        if not r:
            continue
        s, e = r
        span = e - s
        if parent_start <= s and e <= parent_end and span < parent_span:
            removed.append(key)
    return removed


def approve_chapters_in_range(
    block_outline: Dict[str, Any],
    win_start: int,
    win_end: int,
) -> Dict[str, Any]:
    out = dict(block_outline or {})
    chs = []
    for ch in out.get("章节列表") or []:
        if not isinstance(ch, dict):
            continue
        n = chapter_num_from_card(ch)
        item = dict(ch)
        if n is not None and win_start <= n <= win_end:
            item["规划状态"] = "approved"
        chs.append(item)
    out["章节列表"] = chs
    return out


def sync_chapter_outlines_from_block(
    state_manager,
    block_outline: Dict[str, Any],
) -> None:
    """把块纲章节列表同步到 chapter_outlines.json（供细纲/状态页）。"""
    for ch in block_outline.get("章节列表") or []:
        if not isinstance(ch, dict):
            continue
        n = chapter_num_from_card(ch)
        if n is None:
            continue
        state_manager.add_chapter_outline(n, dict(ch))


def chapter_card_has_plan_content(card: Dict[str, Any]) -> bool:
    """章节卡是否含任意剧情规划字段（非空）。"""
    if not isinstance(card, dict):
        return False
    for key in CHAPTER_PLAN_UI_FIELDS:
        if str(card.get(key) or "").strip():
            return True
    return False


def find_block_storage_key_for_chapter(
    chapter_number: int,
    block_outlines: Dict[str, Any],
    vol_key: str = "",
) -> Tuple[Optional[str], Optional[Dict[str, Any]]]:
    """从 block_outlines.json 中定位章节所属块的 storage key 与块纲 dict。"""
    if not isinstance(block_outlines, dict):
        return None, None
    safe_vol = _sanitize_vol_key(vol_key) if (vol_key or "").strip() else ""
    candidates: List[Tuple[int, int, str, Dict[str, Any]]] = []
    for key, outline in block_outlines.items():
        if not isinstance(outline, dict):
            continue
        if not _storage_key_matches_volume(key, safe_vol):
            continue
        br = parse_chapter_range(str(outline.get("段落") or key))
        if not br:
            continue
        start, end = br
        if start <= chapter_number <= end:
            span = end - start
            candidates.append((span, start, str(key), outline))
    if not candidates:
        return None, None
    candidates.sort(key=lambda x: (x[0], -x[1]))
    _, _, key, outline = candidates[0]
    return key, outline


def extract_planned_chapter_cards(
    block_outlines: Dict[str, Any],
    min_chapter: int = 1,
) -> Dict[int, Dict[str, Any]]:
    """回退前快照：保留 min_chapter 及以后所有已有规划内容的章节卡。"""
    out: Dict[int, Dict[str, Any]] = {}
    if not isinstance(block_outlines, dict):
        return out
    try:
        lo = max(1, int(min_chapter))
    except (TypeError, ValueError):
        lo = 1
    for _key, outline in block_outlines.items():
        if not isinstance(outline, dict):
            continue
        for ch in outline.get("章节列表") or []:
            if not isinstance(ch, dict):
                continue
            n = chapter_num_from_card(ch)
            if n is None or n < lo:
                continue
            if not chapter_card_has_plan_content(ch):
                continue
            out[n] = dict(ch)
    return out


def merge_preserved_planned_chapters_into_block_outlines(
    restored: Dict[str, Any],
    preserved_cards: Dict[int, Dict[str, Any]],
    fallback_block_outlines: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """把回退前快照的章节规划合并回恢复后的 block_outlines（不覆盖正文状态）。"""
    out = dict(restored or {})
    if not preserved_cards:
        return out
    fallback = fallback_block_outlines if isinstance(fallback_block_outlines, dict) else {}
    for n in sorted(preserved_cards.keys()):
        card = preserved_cards[n]
        key, outline = find_block_storage_key_for_chapter(n, out)
        if not key and fallback:
            fkey, foutline = find_block_storage_key_for_chapter(n, fallback)
            if fkey and isinstance(foutline, dict):
                if fkey not in out or not isinstance(out.get(fkey), dict):
                    shell = {k: v for k, v in foutline.items() if k != "章节列表"}
                    shell["章节列表"] = []
                    out[fkey] = shell
                key, outline = fkey, out[fkey]
        if not key or not isinstance(outline, dict):
            continue
        storage = str(outline.get("段落") or key)
        out[key] = merge_block_outline_work(
            outline,
            {"章节列表": [dict(card)]},
            range_label=f"第{n}章",
            storage_range_label=storage,
        )
    return out


def chapter_has_plan_card(state_manager, chapter_number: int) -> bool:
    card = resolve_chapter_card_from_state(state_manager, chapter_number)
    return bool(str((card or {}).get("本章剧情") or "").strip())


def resolve_chapter_card_from_state(state_manager, chapter_number: int) -> Optional[Dict[str, Any]]:
    block = state_manager.get_block_outline_for_chapter(chapter_number)
    if not isinstance(block, dict):
        return None
    for ch in block.get("章节列表") or []:
        if isinstance(ch, dict) and chapter_num_from_card(ch) == chapter_number:
            return ch
    return None


def _count_block_chapter_progress(
    block: Dict[str, Any],
    block_outlines: Dict[str, Any],
    vol_key: str,
    written_chapters: List[int],
    vol_chapter_range: str = "",
) -> Dict[str, Any]:
    """统计单块章节规划进度。"""
    b_start, b_end = _block_bounds(block, vol_chapter_range)
    total = max(0, b_end - b_start + 1)
    written = set(int(x) for x in (written_chapters or []) if x)
    planned = 0
    approved = 0
    first_gap: Optional[int] = None
    for ch in range(b_start, b_end + 1):
        card = resolve_chapter_card(ch, block_outlines, vol_key)
        plot = str((card or {}).get("本章剧情") or "").strip()
        st = str((card or {}).get("规划状态") or "").strip().lower()
        if plot:
            planned += 1
            if st == "approved":
                approved += 1
        elif ch not in written and first_gap is None:
            first_gap = ch
    written_in_block = sum(1 for ch in range(b_start, b_end + 1) if ch in written)
    return {
        "章节范围": f"第{b_start}-{b_end}章" if b_start != b_end else f"第{b_start}章",
        "总章数": total,
        "已规划": planned,
        "已确认": approved,
        "已写正文": written_in_block,
        "首个待规划章": f"第{first_gap}章" if first_gap else "",
        "块故事已填": bool(str((block or {}).get("块故事") or "").strip()),
        "修为锚点已填": bool(str((block or {}).get("主角修为锚点") or "").strip()),
    }


def build_plot_plan_state_snapshot(
    *,
    vol_key: str,
    vol_basic_info: Optional[Dict[str, Any]],
    volume_outline: Optional[Dict[str, Any]],
    block: Dict[str, Any],
    block_index: int,
    block_outlines: Dict[str, Any],
    written_chapters: List[int],
) -> Dict[str, Any]:
    """为剧情规划对话助手生成状态快照，供主动分析与引导。"""
    vol_basic = vol_basic_info if isinstance(vol_basic_info, dict) else {}
    vol_outline = volume_outline if isinstance(volume_outline, dict) else {}
    vol_range = str(vol_outline.get("对应章节") or "").strip()
    blocks = vol_outline.get("卷剧情块") if isinstance(vol_outline.get("卷剧情块"), list) else []
    vol_story = str(
        vol_basic.get("本卷故事") or vol_basic.get("本卷目标") or vol_basic.get("核心目标") or "",
    ).strip()

    block_summaries: List[Dict[str, Any]] = []
    total_chapters = 0
    total_planned = 0
    total_written = 0
    first_incomplete_block: Optional[int] = None
    for i, b in enumerate(blocks):
        if not isinstance(b, dict):
            continue
        prog = _count_block_chapter_progress(b, block_outlines, vol_key, written_chapters, vol_range)
        block_summaries.append({
            "块序号": i + 1,
            "块标题": str(b.get("块标题") or b.get("对应章节") or f"块{i + 1}").strip(),
            **prog,
        })
        total_chapters += prog["总章数"]
        total_planned += prog["已规划"]
        total_written += prog["已写正文"]
        incomplete = (
            not prog["块故事已填"]
            or not prog["修为锚点已填"]
            or prog["已规划"] < prog["总章数"]
        )
        if incomplete and first_incomplete_block is None:
            first_incomplete_block = i + 1

    cur_prog = _count_block_chapter_progress(block, block_outlines, vol_key, written_chapters, vol_range)
    blocks_missing_anchor = sum(
        1 for b in blocks
        if isinstance(b, dict) and not str(b.get("主角修为锚点") or "").strip()
    )
    next_action = ""
    if not vol_story:
        next_action = "先完善本卷故事（scope=volume），明确卷级目标后再拆块与章"
    elif blocks and blocks_missing_anchor == len(blocks):
        next_action = (
            "为各卷剧情块填写「主角修为锚点」（scope=block，volume_outline_patch），"
            "勿写入大纲「主角等级变化」"
        )
    elif not cur_prog["块故事已填"]:
        next_action = f"完善当前块（块{block_index + 1}）的块故事（scope=block），再细化章节"
    elif not cur_prog["修为锚点已填"]:
        next_action = f"完善块{block_index + 1}的「主角修为锚点」（scope=block），格式如 E级初期→D级巅峰"
    elif cur_prog["首个待规划章"]:
        gap = cur_prog["首个待规划章"]
        next_action = f"从{gap}起规划章节剧情（scope=chapter），建议每次 3–5 章分段推进"
    elif cur_prog["已确认"] < cur_prog["已规划"]:
        next_action = "当前窗口章节已有草稿，可请用户确认后标记 approved"
    elif first_incomplete_block and first_incomplete_block != block_index + 1:
        next_action = f"当前块已基本就绪，建议切换到块{first_incomplete_block}继续"
    else:
        next_action = "本卷当前块规划较完整，可复盘一致性或推进下一块/下卷"

    return {
        "卷名": vol_key,
        "本卷故事已填": bool(vol_story),
        "本卷故事字数": len(vol_story),
        "剧情块数": len(blocks),
        "卷级章节进度": {
            "总章数": total_chapters,
            "已规划": total_planned,
            "已写正文": total_written,
            "完成率": f"{round(100 * total_planned / total_chapters)}%" if total_chapters else "0%",
        },
        "各块进度": block_summaries,
        "当前焦点块": {
            "块序号": block_index + 1,
            **cur_prog,
        },
        "建议下一步": next_action,
    }


_PLAN_CARD_SUMMARY_KEYS = (
    "章节号",
    "本章剧情",
    "本章目标",
    "关键事件",
    "场景设定",
    "冲突",
    "伏笔",
    "章末钩子",
    "规划状态",
)


def slim_plan_card(
    card: Optional[Dict[str, Any]],
    *,
    plot_max: int = 600,
) -> Optional[Dict[str, Any]]:
    """章节规划卡摘要，供 Agent / 规划工作流注入。"""
    if not isinstance(card, dict):
        return None
    out: Dict[str, Any] = {}
    for key in _PLAN_CARD_SUMMARY_KEYS:
        val = str(card.get(key) or "").strip()
        if not val:
            continue
        if key == "本章剧情" and len(val) > plot_max:
            val = val[:plot_max] + "…"
        out[key] = val
    if not out:
        return None
    if "章节号" not in out and card.get("章节号"):
        out["章节号"] = card.get("章节号")
    return out


def build_layer0_prev_chapter_context(
    chapter_num: int,
    block_outlines: Dict[str, Any],
    vol_key: str = "",
) -> Optional[Dict[str, Any]]:
    """Layer 0：默认注入上一章规划（承接底线）。"""
    ch = int(chapter_num)
    if ch <= 1:
        return None
    prev = ch - 1
    card = resolve_chapter_card(prev, block_outlines, vol_key)
    if card:
        slim = slim_plan_card(card)
        if slim:
            return {"章节号": prev, **slim}
    return {"章节号": prev, "说明": "上一章尚无规划卡"}


def _slim_trace_entry(trace: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if not isinstance(trace, dict):
        return None
    try:
        chap = int(trace.get("chapter") or 0)
    except (TypeError, ValueError):
        return None
    if chap <= 0:
        return None
    title = str(trace.get("chapter_title") or "").strip() or f"第{chap}章"
    ts = trace.get("trace_summary") if isinstance(trace.get("trace_summary"), dict) else {}
    cp = trace.get("current_plot") if isinstance(trace.get("current_plot"), dict) else {}
    # 章末态势：新字段「章末态势」优先；兼容旧「主线」/「故事走向」
    ending = str(ts.get("章末态势") or ts.get("主线") or cp.get("故事走向") or "").strip()
    location = str(ts.get("地点") or cp.get("当前地点") or "").strip()
    # 本章剧情摘要（180-250 字）：新字段 chapter_synopsis 优先；兼容旧 trace_summary.本章情节 / current_plot.本章情节
    synopsis = str(
        trace.get("chapter_synopsis")
        or ts.get("本章情节")
        or cp.get("本章情节")
        or ""
    ).strip()
    roles = ts.get("高优先角色")
    if not isinstance(roles, list) or not roles:
        roles = []
        for c in (trace.get("character_updates") or [])[:12]:
            if not isinstance(c, dict):
                continue
            if c.get("importance") not in ("core", "major"):
                continue
            name = str(c.get("name") or "").strip()
            if name:
                roles.append(name)
            if len(roles) >= 5:
                break
    hooks = ts.get("遗留钩子")
    if not isinstance(hooks, list):
        hooks = []
    if not hooks:
        # 兼容旧数据：opening_reference 已废弃但仍可能存在
        opening = trace.get("opening_reference") or []
        if isinstance(opening, list):
            hooks = [str(x).strip() for x in opening if str(x).strip()][:3]
    summary_block: Dict[str, Any] = {
        "章末态势": ending,
        "地点": location,
        "高优先角色": roles[:5] if isinstance(roles, list) else [],
        "遗留钩子": hooks[:3] if isinstance(hooks, list) else [],
    }
    out: Dict[str, Any] = {
        "chapter": chap,
        "chapter_title": title,
        "trace_summary": summary_block,
    }
    if synopsis:
        out["chapter_synopsis"] = synopsis
    return out


def get_state_traces_for_chapter_range(
    state_manager: Any,
    chapter_nums: List[int],
) -> List[Dict[str, Any]]:
    nums = {int(n) for n in (chapter_nums or []) if int(n) > 0}
    if not nums:
        return []
    traces = state_manager.load_state_traces()
    out: List[Dict[str, Any]] = []
    for item in traces:
        if not isinstance(item, dict):
            continue
        try:
            chap = int(item.get("chapter") or 0)
        except (TypeError, ValueError):
            continue
        if chap not in nums:
            continue
        slim = _slim_trace_entry(item)
        if slim:
            out.append(slim)
    out.sort(key=lambda x: int(x.get("chapter") or 0))
    return out


def build_neighbor_plan_context(
    chapter_num: int,
    block_outlines: Dict[str, Any],
    vol_key: str = "",
    *,
    prev_span: int = 3,
    next_span: int = 2,
    include: Optional[List[str]] = None,
    state_manager: Any = None,
) -> Dict[str, Any]:
    """Layer 1：按需加载焦点章前后若干章的规划卡与状态追踪。"""
    ch = int(chapter_num)
    prev_span = max(0, min(int(prev_span or 3), 10))
    next_span = max(0, min(int(next_span or 2), 10))
    include_set = set(include or ["plan_cards", "state_traces"])

    prev_chs = [n for n in range(ch - prev_span, ch) if n >= 1]
    next_chs = [n for n in range(ch + 1, ch + next_span + 1)]
    all_neighbor = sorted(set(prev_chs + next_chs))

    range_parts: List[str] = []
    if prev_chs:
        if len(prev_chs) == 1:
            range_parts.append(f"第{prev_chs[0]}章")
        else:
            range_parts.append(f"第{prev_chs[0]}-{prev_chs[-1]}章")
    if next_chs:
        if len(next_chs) == 1:
            range_parts.append(f"第{next_chs[0]}章")
        else:
            range_parts.append(f"第{next_chs[0]}-{next_chs[-1]}章")
    range_label = "、".join(range_parts) if range_parts else "（无邻章）"

    result: Dict[str, Any] = {
        "焦点章节": ch,
        "读取范围": range_label,
        "前向章数": prev_span,
        "后向章数": next_span,
    }

    if "plan_cards" in include_set:
        cards: List[Dict[str, Any]] = []
        for num in all_neighbor:
            card = resolve_chapter_card(num, block_outlines, vol_key)
            slim = slim_plan_card(card) if card else None
            if slim:
                cards.append(slim)
            else:
                cards.append({"章节号": f"第{num}章", "说明": "尚无规划卡"})
        result["邻章规划记忆"] = cards

    if "state_traces" in include_set and state_manager is not None:
        result["邻章状态追踪"] = get_state_traces_for_chapter_range(
            state_manager,
            all_neighbor,
        )

    plan_count = len(result.get("邻章规划记忆") or [])
    trace_count = len(result.get("邻章状态追踪") or [])
    result["章数统计"] = {
        "邻章数": len(all_neighbor),
        "规划卡数": plan_count,
        "状态追踪数": trace_count,
    }
    return result


def build_chapter_plan_user_payload(
    *,
    block: Dict[str, Any],
    vol_key: str,
    block_index: int,
    block_outlines: Dict[str, Any],
    window_label: str,
    win_start: int,
    win_end: int,
    user_message: str,
    history: List[Dict[str, str]],
    written_chapters: List[int],
    vol_basic_info: Optional[Dict[str, Any]] = None,
    full_outline: Optional[Dict[str, Any]] = None,
    volume_outline: Optional[Dict[str, Any]] = None,
    all_volume_outlines: Optional[Dict[str, Any]] = None,
    layer0_prev_chapter: Optional[Dict[str, Any]] = None,
    loaded_neighbor_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """组装剧情规划对话 user payload（卷 / 块 / 章三层上下文）。"""
    from utils.memory_retriever import slim_outline_for_agents

    existing_cards = []
    for ch in range(win_start, win_end + 1):
        card = resolve_chapter_card(ch, block_outlines, vol_key)
        if card:
            existing_cards.append(card)
    written_notes = [
        {"章节号": f"第{n}章", "状态": "written"} for n in written_chapters
        if win_start <= n <= win_end
    ]
    vol_outline = volume_outline if isinstance(volume_outline, dict) else {}
    vol_range = str(vol_outline.get("对应章节") or "").strip()
    blocks = vol_outline.get("卷剧情块") if isinstance(vol_outline.get("卷剧情块"), list) else []
    b_start, b_end = _block_bounds(block, vol_range)
    block_range_label = str(block.get("对应章节") or "").strip()
    if not block_range_label and b_end >= b_start:
        block_range_label = f"第{b_start}-{b_end}章" if b_start != b_end else f"第{b_start}章"
    state_snapshot = build_plot_plan_state_snapshot(
        vol_key=vol_key,
        vol_basic_info=vol_basic_info,
        volume_outline=volume_outline,
        block=block,
        block_index=block_index,
        block_outlines=block_outlines,
        written_chapters=written_chapters,
    )
    prev_block_ctx = build_previous_block_context(
        blocks=blocks,
        block_index=block_index,
        block_outlines=block_outlines,
        vol_key=vol_key,
    )
    payload: Dict[str, Any] = {
        "规划说明": (
            "你是主动引导型规划教练，不是被动执行器。先读「规划状态快照」诊断缺口，"
            "再决定 chating（分析/提问/建议）或 work（用户意图明确且信息足够时）。"
            "可通过对话维护任意卷、块、章；当前卷/块/窗口只负责解释“本卷/本块/本章”，"
            "用户点名其它目标或要求批量处理时，必须结合「全书卷纲」「全书已有章卡索引」显式跨目标写回。"
            "用户提到具体章号（如「第四章」）时，硬性章节范围以**本轮**为准，可不同于上一轮；"
            "只要章号落在本块章节范围内即可规划，勿要求用户扩大块范围。"
        ),
        "规划状态快照": state_snapshot,
        "卷名": vol_key,
        "剧情块序号": block_index + 1,
        "当前焦点块": dict(block or {}),
        "本块对应剧情块": dict(block or {}),
        "本块章节范围": block_range_label,
        "卷纲": {
            "卷名": vol_outline.get("卷名") or vol_key,
            "对应章节": vol_outline.get("对应章节") or "",
            "卷剧情块": blocks,
        },
        "窗口章节范围": window_label,
        "硬性章节范围": window_label,
        "必须输出章数": max(1, win_end - win_start + 1),
        "章级规划约束": (
            f"本次仅规划 {window_label}（共 {max(1, win_end - win_start + 1)} 章），"
            f"本块整体覆盖 {block_range_label}，可分段逐章规划；"
            "单个 block_outline 不得输出本次范围外章节，不得默认填满整块。"
            "若用户明确要求跨块/跨卷批量规划，改用 block_outlines_patches，"
            "其中每一项分别遵守其目标块范围。"
        ),
        "当前章节规划": {
            "段落": window_label,
            "章节列表": existing_cards,
        },
        "已写章节": written_notes,
        "对话历史": history[-12:],
        "用户本轮输入": str(user_message or "").strip(),
    }
    if prev_block_ctx:
        payload["上一剧情块"] = prev_block_ctx
        payload["跨块承接约束"] = (
            "当前块不是本卷第一块：章级规划须承接「上一剧情块」末章局面，"
            "本块第一章的开局应与上一块结尾连贯。"
        )
    if vol_basic_info:
        payload["大纲·本卷"] = vol_basic_info
    if full_outline:
        payload["大纲"] = slim_outline_for_agents(full_outline)
    if isinstance(all_volume_outlines, dict) and all_volume_outlines:
        payload["全书卷纲"] = {
            str(key): {
                "卷名": str((entry or {}).get("卷名") or key),
                "对应章节": str((entry or {}).get("对应章节") or ""),
                "卷剧情块": [
                    dict(block)
                    for block in ((entry or {}).get("卷剧情块") or [])
                    if isinstance(block, dict)
                ],
            }
            for key, entry in all_volume_outlines.items()
            if isinstance(entry, dict)
        }
        card_index: List[Dict[str, Any]] = []
        indexed_card_count = 0
        for storage_key, plan in (block_outlines or {}).items():
            if not isinstance(plan, dict):
                continue
            cards: List[Dict[str, Any]] = []
            for card in plan.get("章节列表") or []:
                if not isinstance(card, dict):
                    continue
                compact = {
                    key: (
                        str(card.get(key))[:180]
                        if key == "本章剧情"
                        else str(card.get(key))[:120]
                    )
                    for key in (
                        "章节号", "章号", "章节名称", "本章剧情", "本章目标",
                        "主角修为变化", "章末钩子",
                    )
                    if card.get(key) not in (None, "")
                }
                if compact:
                    cards.append(compact)
                    indexed_card_count += 1
                if indexed_card_count >= 300:
                    break
            if cards:
                card_index.append({
                    "storage_key": str(storage_key),
                    "段落": str(plan.get("段落") or ""),
                    "章节列表": cards,
                })
            if indexed_card_count >= 300:
                break
        if card_index:
            payload["全书已有章卡索引"] = card_index
    if layer0_prev_chapter:
        payload["承接上下文"] = {"上一章规划": layer0_prev_chapter}
    if loaded_neighbor_context:
        payload["已加载邻章记忆"] = loaded_neighbor_context
    return payload


_GENERIC_PLOT_PLAN_MESSAGES = frozenset({
    "",
    "剧情规划已更新",
    "规划内容已更新",
    "已更新",
    "规划内容已写入，详见上方章节卡或卷纲。",
})

_GENERIC_PLOT_PLAN_PREFIXES = (
    "我先从当前规划状态帮你分析",
    "规划内容已写入",
)

_SKIP_NARRATIVE_KEYS = frozenset({
    "type", "scope", "block_index", "block_outline", "outline_patch",
    "volume_outline_patch", "volume_outlines_patches", "block_outlines_patches",
    "operations", "delete_operations", "章节列表", "cascade_warning", "规划状态",
    "章节号", "章号", "段落", "主角修为变化", "本章冲突焦点", "情节模式",
    "关键动作/对抗", "登场角色", "伏笔操作", "章末钩子", "本章剧情",
    "本章目标", "关键事件", "场景设定", "冲突", "伏笔",
    "卷结构", "卷剧情块",
})

_ANALYSIS_HINTS = (
    "复盘", "分析", "有没有问题", "逻辑漏洞", "节奏", "一致", "建议", "怎么样",
    "如何", "是否", "合理", "漏洞", "问题", "评估", "诊断", "看看", "检查",
    "觉得", "钩子", "强度", "评价", "怎么看",
)
_ACTION_HINTS = (
    "改成", "改为", "规划", "修改", "写", "加", "删", "确认", "更新", "重写",
    "补充", "填入", "生成", "产出", "执行", "落地", "完善", "细化", "拆分",
    "分块", "锚点", "设置", "同步",
)

_BLOCK_POWER_ANCHOR_PAREN_RE = re.compile(
    r"块\s*(\d+)\s*[（(]([^）)]+→[^）)]+(?:[（(][^）)]*[）)])?)[）)]"
)
_BLOCK_POWER_ANCHOR_COLON_RE = re.compile(
    r"块\s*(\d+)\s*(?:[（(][^）)]*[）)])?\s*[：:]\s*"
    r"((?:[^→\n]+→[^→\n]+(?:[（(][^）)]*[）)])?))"
)


def is_generic_plot_plan_message(text: str) -> bool:
    s = str(text or "").strip()
    if not s:
        return True
    if s in _GENERIC_PLOT_PLAN_MESSAGES:
        return True
    return any(s.startswith(p) for p in _GENERIC_PLOT_PLAN_PREFIXES)


def _longest_narrative_text(obj: Any, *, skip_keys: Optional[frozenset] = None, depth: int = 0) -> str:
    if depth > 6:
        return ""
    skip = skip_keys or _SKIP_NARRATIVE_KEYS
    if isinstance(obj, str):
        s = obj.strip()
        if len(s) >= 8 and not is_generic_plot_plan_message(s):
            return s
        return ""
    if isinstance(obj, dict):
        best = ""
        for k, v in obj.items():
            if k in skip:
                continue
            cand = _longest_narrative_text(v, skip_keys=skip, depth=depth + 1)
            if len(cand) > len(best):
                best = cand
        return best
    if isinstance(obj, list):
        best = ""
        for item in obj[:24]:
            cand = _longest_narrative_text(item, skip_keys=skip, depth=depth + 1)
            if len(cand) > len(best):
                best = cand
        return best
    return ""


def prose_from_failed_json(full_text: str) -> str:
    """模型 JSON 结构异常时，尽量拼出可读分析段落。"""
    raw = str(full_text or "").strip()
    if not raw:
        return ""
    raw = re.sub(r"^```(?:json)?\s*", "", raw, flags=re.IGNORECASE)
    raw = re.sub(r"\s*```$", "", raw)
    lines: List[str] = []
    for line in raw.splitlines():
        t = line.strip()
        if not t or t in ("{", "}", "[", "]", "},", "],"):
            continue
        if re.match(r'^"?(type|scope|block_index)"?\s*:', t):
            continue
        if re.match(r'^"(block_outline|outline_patch|volume_outline_patch)"\s*:', t):
            break
        t = re.sub(r'^"[^"]+"\s*:\s*"?', "", t)
        t = t.rstrip('",')
        t = t.replace("\\n", "\n").replace('\\"', '"')
        if len(t) >= 4 and not t.startswith("{") and not t.startswith("["):
            lines.append(t)
    joined = "\n".join(lines).strip()
    return joined if len(joined) >= 20 else ""


def extract_plot_plan_message_text(
    parsed: Dict[str, Any],
    full_text: str = "",
) -> str:
    """从模型 JSON / 原始输出中提取应对用户展示的自然语言。"""
    parsed = parsed if isinstance(parsed, dict) else {}
    msg = parsed.get("message")
    if isinstance(msg, dict):
        text = str(msg.get("message") or "").strip()
        if text and not is_generic_plot_plan_message(text):
            return text
        alt = _longest_narrative_text(msg, skip_keys=frozenset({"block_outline", "outline_patch", "volume_outline_patch"}))
        if alt and not is_generic_plot_plan_message(alt):
            return alt
    if isinstance(msg, str):
        text = msg.strip()
        if text and not is_generic_plot_plan_message(text):
            return text

    for key in ("reply", "analysis", "content", "text", "回复", "分析"):
        val = parsed.get(key)
        if isinstance(val, str) and val.strip() and not is_generic_plot_plan_message(val):
            return val.strip()

    raw = str(full_text or "")
    for pattern in (
        r'"message"\s*:\s*\{\s*"message"\s*:\s*"((?:\\.|[^"\\])*)"',
        r'"message"\s*:\s*"((?:\\.|[^"\\])*)"',
    ):
        m = re.search(pattern, raw, re.DOTALL)
        if not m:
            continue
        try:
            text = json.loads(f'"{m.group(1)}"').strip()
        except Exception:
            text = m.group(1).strip()
        if text and not is_generic_plot_plan_message(text):
            return text

    prefix = prose_before_json(raw)
    if prefix and not is_generic_plot_plan_message(prefix):
        return prefix

    narrative = _longest_narrative_text(parsed)
    if narrative and not is_generic_plot_plan_message(narrative):
        return narrative

    prose = prose_from_failed_json(raw)
    if prose and not is_generic_plot_plan_message(prose):
        return prose
    return ""


def resolve_plot_plan_display_message(
    parsed: Dict[str, Any],
    full_text: str = "",
    *,
    fallback: str = "",
) -> str:
    """综合解析应对用户展示的回复，避免只剩占位句。"""
    text = extract_plot_plan_message_text(parsed, full_text)
    if text:
        return text
    fb = str(fallback or "").strip()
    if fb and not is_generic_plot_plan_message(fb):
        return fb
    return ""


def is_plot_plan_analysis_request(user_message: str) -> bool:
    """用户是否在要分析/讨论，而非明确要求改稿。"""
    s = str(user_message or "").strip()
    if not s:
        return False
    has_analysis = any(h in s for h in _ANALYSIS_HINTS)
    has_action = any(h in s for h in _ACTION_HINTS)
    return has_analysis and not has_action


def prose_before_json(full_text: str) -> str:
    """提取 JSON 前的自然语言（模型偶发在 JSON 前输出分析）。"""
    raw = str(full_text or "").strip()
    idx = raw.find("{")
    if idx <= 0:
        return ""
    prefix = raw[:idx].strip()
    return prefix if len(prefix) >= 8 else ""


def extract_outline_patch(parsed: Dict[str, Any], msg_obj: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    parsed = parsed if isinstance(parsed, dict) else {}
    msg_obj = msg_obj if isinstance(msg_obj, dict) else {}
    patch = msg_obj.get("outline_patch") if isinstance(msg_obj.get("outline_patch"), dict) else None
    if not patch:
        patch = parsed.get("outline_patch") if isinstance(parsed.get("outline_patch"), dict) else None
    return patch if isinstance(patch, dict) and patch else None


def extract_volume_outlines_patches(
    parsed: Dict[str, Any],
    msg_obj: Dict[str, Any],
) -> Dict[str, Dict[str, Any]]:
    """Agent 显式给出的多卷 volume_outline patch（卷键 → patch）。"""
    parsed = parsed if isinstance(parsed, dict) else {}
    msg_obj = msg_obj if isinstance(msg_obj, dict) else {}
    raw = msg_obj.get("volume_outlines_patches")
    if not isinstance(raw, dict):
        raw = parsed.get("volume_outlines_patches")
    if not isinstance(raw, dict):
        return {}
    out: Dict[str, Dict[str, Any]] = {}
    for vk, patch in raw.items():
        key = str(vk or "").strip()
        if key and isinstance(patch, dict) and patch:
            out[key] = patch
    return out


def extract_block_outlines_patches(
    parsed: Dict[str, Any],
    msg_obj: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """解析跨块章卡 patch；每项必须明确卷键、0 基块下标和 block_outline。"""
    parsed = parsed if isinstance(parsed, dict) else {}
    msg_obj = msg_obj if isinstance(msg_obj, dict) else {}
    raw = msg_obj.get("block_outlines_patches")
    if not isinstance(raw, list):
        raw = parsed.get("block_outlines_patches")
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, Any]] = []
    seen: set = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        vol_key = str(item.get("vol_key") or item.get("卷键") or "").strip()
        try:
            block_index = int(item.get("block_index"))
        except (TypeError, ValueError):
            continue
        block_outline = item.get("block_outline")
        if not vol_key or block_index < 0 or not isinstance(block_outline, dict):
            continue
        cards = block_outline.get("章节列表")
        if not isinstance(cards, list) or not cards:
            continue
        signature = (
            vol_key,
            block_index,
            json.dumps(block_outline, ensure_ascii=False, sort_keys=True),
        )
        if signature in seen:
            continue
        seen.add(signature)
        out.append({
            "vol_key": vol_key,
            "block_index": block_index,
            "block_outline": block_outline,
        })
    return out


def extract_plot_plan_delete_operations(
    parsed: Dict[str, Any],
    msg_obj: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """解析 Agent 显式删除指令；删除必须走与手动 CRUD 相同的安全校验。"""
    parsed = parsed if isinstance(parsed, dict) else {}
    msg_obj = msg_obj if isinstance(msg_obj, dict) else {}
    candidates: List[Any] = []
    for container in (msg_obj, parsed):
        raw = container.get("operations")
        if isinstance(raw, list):
            candidates.extend(raw)
        raw = container.get("delete_operations")
        if isinstance(raw, list):
            candidates.extend(raw)
    out: List[Dict[str, Any]] = []
    seen: set = set()
    for item in candidates:
        if not isinstance(item, dict):
            continue
        op = str(item.get("op") or item.get("action") or "").strip().lower()
        if op not in ("delete", "remove", "删除"):
            continue
        scope = str(item.get("scope") or "").strip().lower()
        vol_key = str(item.get("vol_key") or item.get("卷键") or "").strip()
        if scope not in ("volume", "block", "chapter") or not vol_key:
            continue
        try:
            block_index = int(item.get("block_index", 0))
        except (TypeError, ValueError):
            continue
        chapter_num = item.get("chapter_num")
        if scope == "chapter":
            try:
                chapter_num = int(chapter_num)
            except (TypeError, ValueError):
                continue
            if chapter_num < 1:
                continue
        else:
            chapter_num = None
        if block_index < 0:
            continue
        signature = (scope, vol_key, block_index, chapter_num)
        if signature in seen:
            continue
        seen.add(signature)
        out.append({
            "op": "delete",
            "scope": scope,
            "vol_key": vol_key,
            "block_index": block_index,
            "chapter_num": chapter_num,
        })
    return out


def _extract_volume_outline_patch(parsed: Dict[str, Any], msg_obj: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    parsed = parsed if isinstance(parsed, dict) else {}
    msg_obj = msg_obj if isinstance(msg_obj, dict) else {}
    patch = msg_obj.get("volume_outline_patch") if isinstance(msg_obj.get("volume_outline_patch"), dict) else None
    if not patch:
        patch = parsed.get("volume_outline_patch") if isinstance(parsed.get("volume_outline_patch"), dict) else None
    if isinstance(patch, dict) and patch.get("卷剧情块"):
        return patch
    outline_patch = msg_obj.get("outline_patch") if isinstance(msg_obj.get("outline_patch"), dict) else None
    if not outline_patch:
        outline_patch = parsed.get("outline_patch") if isinstance(parsed.get("outline_patch"), dict) else None
    if isinstance(outline_patch, dict) and outline_patch.get("卷剧情块"):
        return {"卷剧情块": outline_patch.get("卷剧情块")}
    return None


def normalize_plot_plan_work(parsed: Dict[str, Any], msg_obj: Dict[str, Any]) -> Tuple[str, Dict[str, Any]]:
    """纠正 scope 与 patch 位置漂移（如块级 patch 误标为 volume/chapter）。"""
    parsed = dict(parsed or {})
    scope = str(parsed.get("scope") or "chapter").strip().lower()
    if scope not in ("volume", "block", "chapter"):
        scope = "chapter"
    vo_patch = _extract_volume_outline_patch(parsed, msg_obj if isinstance(msg_obj, dict) else {})
    if vo_patch:
        parsed["scope"] = "block"
        parsed["volume_outline_patch"] = vo_patch
        return "block", parsed
    return scope, parsed


def parse_block_power_anchors_from_text(text: str) -> Dict[int, str]:
    """从「块1(E→D) → 块2(...)」或「块1：E→D」类文案解析块序号→修为锚点。"""
    raw = str(text or "").strip()
    if not raw or "块" not in raw or "→" not in raw:
        return {}
    out: Dict[int, str] = {}
    for pattern in (_BLOCK_POWER_ANCHOR_PAREN_RE, _BLOCK_POWER_ANCHOR_COLON_RE):
        for m in pattern.finditer(raw):
            try:
                idx = int(m.group(1))
            except (TypeError, ValueError):
                continue
            anchor = str(m.group(2) or "").strip()
            if idx > 0 and anchor:
                out[idx] = anchor
    return out


def apply_block_power_anchors_to_volume_outline(
    vo: Dict[str, Any],
    anchors: Dict[int, str],
    *,
    overwrite: bool = False,
) -> Dict[str, Any]:
    if not anchors:
        return dict(vo or {})
    base = dict(vo or {})
    blocks = list(base.get("卷剧情块") or [])
    if not blocks:
        return base
    for i, block in enumerate(blocks):
        if not isinstance(block, dict):
            continue
        idx = i + 1
        try:
            declared = int(block.get("块序号", 0))
            if declared > 0:
                idx = declared
        except (TypeError, ValueError):
            pass
        anchor = anchors.get(idx)
        if not anchor:
            continue
        if overwrite or not str(block.get("主角修为锚点") or "").strip():
            blocks[i] = {**block, "主角修为锚点": anchor}
    base["卷剧情块"] = blocks
    return base


def sync_block_power_anchors_from_outline_level_change(
    vo: Dict[str, Any],
    vol_basic: Optional[Dict[str, Any]],
    *,
    overwrite: bool = False,
) -> Tuple[Dict[str, Any], bool]:
    """将大纲卷结构「主角等级变化」中按块描述的锚点，同步到卷纲各块的「主角修为锚点」。"""
    level_change = str((vol_basic or {}).get("主角等级变化") or "").strip()
    anchors = parse_block_power_anchors_from_text(level_change)
    if not anchors:
        return dict(vo or {}), False
    merged = apply_block_power_anchors_to_volume_outline(vo, anchors, overwrite=overwrite)
    changed = merged != (vo or {})
    return merged, changed


def plot_plan_work_has_patch(
    parsed: Dict[str, Any],
    scope: str,
    msg_obj: Dict[str, Any],
) -> bool:
    """work 模式是否携带可落盘的有效 patch。"""
    parsed = parsed if isinstance(parsed, dict) else {}
    msg_obj = msg_obj if isinstance(msg_obj, dict) else {}
    scope, parsed = normalize_plot_plan_work(parsed, msg_obj)
    if extract_plot_plan_delete_operations(parsed, msg_obj):
        return True
    if extract_block_outlines_patches(parsed, msg_obj):
        return True
    if scope == "volume":
        patch = extract_outline_patch(parsed, msg_obj)
        if extract_removed_volume_keys(parsed, msg_obj, outline_patch=patch):
            return True
        if isinstance(patch, dict):
            if patch.get("卷剧情块") or patch.get("卷结构") or len(patch) > 0:
                return True
        return bool(extract_volume_outlines_patches(parsed, msg_obj))
    if scope == "block":
        if _extract_volume_outline_patch(parsed, msg_obj) is not None:
            return True
        op = extract_outline_patch(parsed, msg_obj)
        if isinstance(op, dict) and op.get("卷结构"):
            return True
        return bool(extract_volume_outlines_patches(parsed, msg_obj))
    bo = msg_obj.get("block_outline") if isinstance(msg_obj.get("block_outline"), dict) else None
    if not bo:
        bo = parsed.get("block_outline") if isinstance(parsed.get("block_outline"), dict) else None
    return isinstance(bo, dict) and bool(bo.get("章节列表"))


def extract_removed_volume_keys(
    parsed: Dict[str, Any],
    msg_obj: Dict[str, Any],
    *,
    outline_patch: Optional[Dict[str, Any]] = None,
) -> List[str]:
    """从 work JSON 解析待删除的卷键（outline_patch.删除卷 或顶层 remove_volumes）。"""
    parsed = parsed if isinstance(parsed, dict) else {}
    msg_obj = msg_obj if isinstance(msg_obj, dict) else {}
    patch = outline_patch if isinstance(outline_patch, dict) else extract_outline_patch(parsed, msg_obj)
    candidates: List[Any] = []
    if isinstance(patch, dict):
        raw = patch.get("删除卷")
        if raw is None:
            raw = patch.get("remove_volumes")
        if isinstance(raw, list):
            candidates.extend(raw)
        elif isinstance(raw, str) and raw.strip():
            candidates.append(raw)
    top = parsed.get("删除卷")
    if top is None:
        top = parsed.get("remove_volumes")
    if isinstance(top, list):
        candidates.extend(top)
    elif isinstance(top, str) and top.strip():
        candidates.append(top)
    out: List[str] = []
    seen: set = set()
    for item in candidates:
        key = str(item or "").strip()
        if key and key not in seen:
            seen.add(key)
            out.append(key)
    return out


def apply_outline_volume_removals(
    outline: Dict[str, Any],
    removed_keys: List[str],
) -> Tuple[Dict[str, Any], List[str]]:
    """删除卷结构，并让相邻卷吸收章段，避免制造全书章节断档。

    删除卷表示删除这一层叙事分组，不应暗中重编号已有章节。优先由前一卷
    吸收范围；删除首卷时由后一卷吸收。相邻卷的边缘剧情块同步扩展。
    """
    base = dict(outline or {})
    removed: List[str] = []
    if not removed_keys:
        return base, removed
    vols = dict(base.get("卷结构") or {})
    for key in removed_keys:
        vk = str(key or "").strip()
        if not vk or vk not in vols:
            continue
        keys = list(vols)
        if len(keys) <= 1:
            raise ValueError("至少保留一卷，无法删除")
        removed_index = keys.index(vk)
        removed_entry = vols.get(vk)
        removed_range = parse_chapter_range(
            str((removed_entry or {}).get("对应章节") or ""),
        ) if isinstance(removed_entry, dict) else None
        neighbor_key = keys[removed_index - 1] if removed_index > 0 else keys[1]
        neighbor_entry = dict(vols.get(neighbor_key) or {})
        neighbor_range = parse_chapter_range(str(neighbor_entry.get("对应章节") or ""))
        if not removed_range or not neighbor_range:
            raise ValueError("删除卷或相邻卷缺少可解析的章节范围，无法安全删除")

        start = min(removed_range[0], neighbor_range[0])
        end = max(removed_range[1], neighbor_range[1])
        neighbor_entry["对应章节"] = format_chapter_range_label(start, end)
        blocks = [
            dict(block)
            for block in (neighbor_entry.get("卷剧情块") or [])
            if isinstance(block, dict)
        ]
        if not blocks:
            raise ValueError(f"{neighbor_key} 至少需要一个剧情块，无法安全承接被删除卷")
        edge_index = len(blocks) - 1 if removed_index > 0 else 0
        edge_range = parse_chapter_range(str(blocks[edge_index].get("对应章节") or ""))
        if not edge_range:
            raise ValueError(f"{neighbor_key} 的边缘剧情块缺少章节范围，无法安全删除")
        blocks[edge_index]["对应章节"] = format_chapter_range_label(
            min(removed_range[0], edge_range[0]),
            max(removed_range[1], edge_range[1]),
        )
        for block_index, block in enumerate(blocks):
            block["块序号"] = block_index + 1
        neighbor_entry["卷剧情块"] = blocks
        vols[neighbor_key] = neighbor_entry
        vols.pop(vk, None)
        removed.append(vk)
    if removed:
        base["卷结构"] = vols
    return base, removed


def count_written_chapters_in_range(
    start: int,
    end: int,
    written_chapters: Optional[List[int]] = None,
) -> int:
    lo, hi = min(start, end), max(start, end)
    return sum(1 for n in (written_chapters or []) if lo <= int(n) <= hi)


def prune_plan_data_above_chapter_limit(
    block_outlines: Dict[str, Any],
    chapter_outlines: List[Any],
    chapter_titles: Dict[str, Any],
    total_chapters: int,
) -> Tuple[Dict[str, Any], List[Any], Dict[str, Any], int]:
    """缩短总章节数后清除越界的未写章卡、细纲和展示标题。"""
    limit = max(0, int(total_chapters))
    plans: Dict[str, Any] = {}
    removed = 0
    for key, outline in (block_outlines or {}).items():
        if not isinstance(outline, dict):
            plans[key] = outline
            continue
        cleaned = dict(outline)
        cards: List[Dict[str, Any]] = []
        for card in outline.get("章节列表") or []:
            if not isinstance(card, dict):
                continue
            number = chapter_num_from_card(card)
            if number is not None and number > limit:
                removed += 1
                continue
            cards.append(dict(card))
        cleaned["章节列表"] = cards
        plan_range = parse_chapter_range(str(cleaned.get("段落") or key))
        if plan_range and plan_range[0] > limit and not cards:
            continue
        plans[key] = cleaned

    outlines: List[Any] = []
    for item in chapter_outlines or []:
        if not isinstance(item, dict):
            outlines.append(item)
            continue
        chapter_numbers = [
            number
            for item_key in item
            for number in [parse_chapter_range(str(item_key))]
            if number is not None
        ]
        if chapter_numbers and all(bounds[0] > limit for bounds in chapter_numbers):
            removed += 1
            continue
        outlines.append(item)

    titles: Dict[str, Any] = {}
    for key, value in (chapter_titles or {}).items():
        try:
            chapter_number = int(key)
        except (TypeError, ValueError):
            titles[key] = value
            continue
        if chapter_number > limit:
            removed += 1
            continue
        titles[str(key)] = value
    return plans, outlines, titles, removed


def remove_block_from_volume_outline(
    vo: Dict[str, Any],
    block_index: int,
) -> Dict[str, Any]:
    """从卷纲删除指定块（至少保留一块），由相邻块吸收其章段并重排序号。

    删除的是叙事分块而不是小说章号；若只 pop 而不吸收范围，会立即制造卷内断档。
    """
    base = dict(vo or {})
    blocks = list(base.get("卷剧情块") or [])
    if len(blocks) <= 1:
        raise ValueError("每卷至少保留一个剧情块，无法删除")
    if block_index < 0 or block_index >= len(blocks):
        raise ValueError("卷剧情块不存在")
    removed = blocks.pop(block_index)
    removed_range = parse_chapter_range(
        str((removed or {}).get("对应章节") or ""),
    ) if isinstance(removed, dict) else None
    if removed_range:
        # 优先让前一块吸收；删除首块时由新的首块吸收，保持全卷章号与后续卷不变。
        neighbor_index = block_index - 1 if block_index > 0 else 0
        neighbor = dict(blocks[neighbor_index] or {})
        neighbor_range = parse_chapter_range(str(neighbor.get("对应章节") or ""))
        if not neighbor_range:
            raise ValueError("相邻剧情块缺少可解析的对应章节，无法安全删除")
        start = min(removed_range[0], neighbor_range[0])
        end = max(removed_range[1], neighbor_range[1])
        neighbor["对应章节"] = format_chapter_range_label(start, end)
        blocks[neighbor_index] = neighbor
    renumbered: List[Dict[str, Any]] = []
    for i, b in enumerate(blocks):
        if not isinstance(b, dict):
            continue
        blk = dict(b)
        blk["块序号"] = i + 1
        renumbered.append(blk)
    base["卷剧情块"] = renumbered
    return base


def apply_volume_outline_removals(
    volume_outlines: Dict[str, Any],
    removed_keys: List[str],
) -> Tuple[Dict[str, Any], List[str]]:
    """从卷纲文件中删除指定卷键。"""
    base = dict(volume_outlines or {})
    removed: List[str] = []
    for key in removed_keys:
        vk = str(key or "").strip()
        if vk and vk in base:
            base.pop(vk, None)
            removed.append(vk)
    return base, removed


def merge_outline_patch_full(outline: Dict[str, Any], patch: Dict[str, Any]) -> Dict[str, Any]:
    """深合并 outline_patch，合并 卷结构 下所有卷键；支持 删除卷。"""
    def _merge_mapping(
        current: Dict[str, Any],
        incoming: Dict[str, Any],
    ) -> Dict[str, Any]:
        merged = dict(current or {})
        for key, value in incoming.items():
            previous = merged.get(key)
            if isinstance(previous, dict) and isinstance(value, dict):
                merged[key] = _merge_mapping(previous, value)
            elif isinstance(value, dict):
                merged[key] = _merge_mapping({}, value)
            else:
                merged[key] = value
        return merged

    base = dict(outline or {})
    patch = patch if isinstance(patch, dict) else {}
    removed = extract_removed_volume_keys({}, {}, outline_patch=patch)
    if removed:
        base, _ = apply_outline_volume_removals(base, removed)
    vol_patch = patch.get("卷结构")
    if isinstance(vol_patch, dict):
        vols = dict(base.get("卷结构") or {})
        for vk, vv in vol_patch.items():
            if isinstance(vv, dict):
                prev = vols.get(vk)
                vols[vk] = _merge_mapping(
                    prev if isinstance(prev, dict) else {},
                    vv,
                )
        base["卷结构"] = vols
    for k, v in patch.items():
        if k not in ("卷结构", "删除卷", "remove_volumes"):
            previous = base.get(k)
            if isinstance(previous, dict) and isinstance(v, dict):
                base[k] = _merge_mapping(previous, v)
            elif isinstance(v, dict):
                base[k] = _merge_mapping({}, v)
            else:
                base[k] = v
    return base


def merge_outline_volume_patch(
    outline: Dict[str, Any],
    vol_key: str,
    patch: Dict[str, Any],
) -> Dict[str, Any]:
    """深合并 outline_patch（兼容旧调用；合并 patch 中全部卷结构键）。"""
    _ = vol_key
    return merge_outline_patch_full(outline, patch)


def _match_volume_block_index(
    blocks: List[Any],
    incoming: Dict[str, Any],
    used: set,
) -> Optional[int]:
    """按块序号字段或对应章节匹配已有卷纲块，返回下标。

    优先扫描「块序号」字段相等，避免删除块后序号未重排时把 块序号=N 误当成下标 N-1。
    """
    try:
        bi = int(incoming.get("块序号", 0) or 0)
    except (TypeError, ValueError):
        bi = 0
    if bi > 0:
        for i, ob in enumerate(blocks):
            if i in used or not isinstance(ob, dict):
                continue
            try:
                obi = int(ob.get("块序号", 0) or 0)
            except (TypeError, ValueError):
                obi = 0
            if obi == bi:
                return i
        # 仅当目标槽位自身无冲突序号时，才回退到「序号≈下标」
        idx = bi - 1
        if 0 <= idx < len(blocks) and idx not in used and isinstance(blocks[idx], dict):
            try:
                slot_bi = int(blocks[idx].get("块序号", 0) or 0)
            except (TypeError, ValueError):
                slot_bi = 0
            if slot_bi <= 0 or slot_bi == bi:
                return idx
    corr = str(incoming.get("对应章节") or "").strip()
    if corr:
        for i, ob in enumerate(blocks):
            if i in used or not isinstance(ob, dict):
                continue
            if str(ob.get("对应章节") or "").strip() == corr:
                return i
    return None


def merge_outline_blocks_into_volume_blocks(
    existing_blocks: Any,
    incoming_blocks: Any,
) -> List[Dict[str, Any]]:
    """将大纲「卷剧情块」结构合并进卷纲块，保留卷纲侧叙事字段。

    大纲通常只含块序号/块标题/对应章节/块故事；卷纲另有块目标/块冲突等。
    整表替换会抹掉 Agent 或抽卡写入的富字段，因此按块匹配后做字段级合并：
    - 结构字段（块序号/块标题/对应章节）以大纲非空值为准
    - 其余叙事字段：仅当卷纲侧为空时用大纲补齐，避免覆盖 Agent 写回
    """
    structure_keys = frozenset({"块序号", "块标题", "对应章节"})
    existing = [dict(b) for b in (existing_blocks or []) if isinstance(b, dict)]
    incoming = [dict(b) for b in (incoming_blocks or []) if isinstance(b, dict)]
    if not incoming:
        return existing

    def _nonempty(v: Any) -> bool:
        if v is None:
            return False
        if isinstance(v, str):
            return bool(v.strip())
        if isinstance(v, (list, dict)):
            return bool(v)
        return True

    used: set = set()
    merged: List[Dict[str, Any]] = []
    for ib in incoming:
        idx = _match_volume_block_index(existing, ib, used)
        if idx is not None:
            used.add(idx)
            base_blk = dict(existing[idx] or {})
            for k, v in ib.items():
                if not _nonempty(v):
                    continue
                if k in structure_keys or not _nonempty(base_blk.get(k)):
                    base_blk[k] = v
            merged.append(base_blk)
        else:
            merged.append(ib)
    return merged


def sync_volume_outline_from_outline_entry(
    vo: Dict[str, Any],
    vol_key: str,
    outline_entry: Dict[str, Any],
) -> Tuple[Dict[str, Any], bool]:
    """将大纲卷结构中的块结构镜像到卷纲（剧情规划左侧导航读卷纲）。

    块列表按序号/对应章节合并，不整表替换，以免抹掉卷纲侧块目标等字段。
    """
    if not isinstance(outline_entry, dict):
        return dict(vo or {}), False
    base = dict(vo or {})
    changed = False

    if not base.get("卷名"):
        base["卷名"] = vol_key
        changed = True

    span = str(outline_entry.get("对应章节") or "").strip()
    if span and base.get("对应章节") != span:
        base["对应章节"] = span
        changed = True

    incoming_blocks = outline_entry.get("卷剧情块")
    if isinstance(incoming_blocks, list) and incoming_blocks:
        valid = [dict(b) for b in incoming_blocks if isinstance(b, dict)]
        if valid:
            merged_blocks = merge_outline_blocks_into_volume_blocks(
                base.get("卷剧情块"),
                valid,
            )
            if merged_blocks != list(base.get("卷剧情块") or []):
                base["卷剧情块"] = merged_blocks
                changed = True

    return base, changed


def apply_agent_volume_outline_patches(
    volume_outlines: Dict[str, Any],
    *,
    outline_patch: Optional[Dict[str, Any]] = None,
    volume_outlines_patches: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Dict[str, Any]]]:
    """落盘 Agent 显式给出的卷纲 patch（含 outline 中对应章节/卷剧情块镜像，不自动推算块顺延）。"""
    volume_outlines = dict(volume_outlines or {})
    changed: Dict[str, Dict[str, Any]] = {}

    for vk, patch in (volume_outlines_patches or {}).items():
        key = str(vk or "").strip()
        if not key or not isinstance(patch, dict) or not patch:
            continue
        cur = dict(volume_outlines.get(key) or {})
        merged = merge_volume_outline_block_patch(cur, patch)
        if merged != cur:
            volume_outlines[key] = merged
            changed[key] = merged

    vol_struct = (outline_patch or {}).get("卷结构") if isinstance(outline_patch, dict) else None
    if isinstance(vol_struct, dict):
        for vk, entry in vol_struct.items():
            key = str(vk or "").strip()
            if not key or not isinstance(entry, dict):
                continue
            cur = dict(volume_outlines.get(key) or changed.get(key) or {})
            synced, entry_changed = sync_volume_outline_from_outline_entry(cur, key, entry)
            if entry_changed:
                volume_outlines[key] = synced
                changed[key] = synced

    return volume_outlines, changed


def merge_volume_outline_block_patch(
    vo: Dict[str, Any],
    patch: Dict[str, Any],
) -> Dict[str, Any]:
    """合并 volume_outline_patch 中的卷剧情块（按块序号字段或对应章节匹配）。"""
    base = dict(vo or {})
    patch = patch if isinstance(patch, dict) else {}
    incoming = patch.get("卷剧情块")
    if not isinstance(incoming, list):
        for k, v in patch.items():
            base[k] = v
        return base
    blocks = list(base.get("卷剧情块") or [])
    used: set = set()
    for ib in incoming:
        if not isinstance(ib, dict):
            continue
        idx = _match_volume_block_index(blocks, ib, used)
        if idx is not None:
            used.add(idx)
            blocks[idx] = {**dict(blocks[idx] or {}), **ib}
            continue
        blocks.append(ib)
        used.add(len(blocks) - 1)
    declared_sequences: List[int] = []
    for block in blocks:
        if not isinstance(block, dict):
            declared_sequences = []
            break
        try:
            sequence = int(block.get("块序号") or 0)
        except (TypeError, ValueError):
            declared_sequences = []
            break
        if sequence < 1:
            declared_sequences = []
            break
        declared_sequences.append(sequence)
    if (
        declared_sequences
        and len(set(declared_sequences)) == len(declared_sequences)
    ):
        blocks = [
            block
            for _, block in sorted(
                zip(declared_sequences, blocks),
                key=lambda pair: pair[0],
            )
        ]
    base["卷剧情块"] = blocks
    for k, v in patch.items():
        if k != "卷剧情块":
            base[k] = v
    return base


def load_all_block_outlines(state_manager) -> Dict[str, Any]:
    import json
    import os
    block_file = os.path.join(state_manager.state_dir, "block_outlines.json")
    try:
        with open(block_file, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def build_single_chapter_plan_payload(
    *,
    block: Dict[str, Any],
    vol_key: str,
    block_index: int,
    block_outlines: Dict[str, Any],
    chapter_num: int,
    user_hint: str,
    written_chapters: List[int],
    vol_basic_info: Optional[Dict[str, Any]] = None,
    full_outline: Optional[Dict[str, Any]] = None,
    volume_outline: Optional[Dict[str, Any]] = None,
    context_preview: Optional[Dict[str, Any]] = None,
    state_traces: Optional[List[Dict[str, Any]]] = None,
    loaded_neighbor_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """单章剧情生成：强制只规划一章。"""
    window_label = f"第{chapter_num}章"
    layer0 = build_layer0_prev_chapter_context(chapter_num, block_outlines, vol_key)
    base = build_chapter_plan_user_payload(
        block=block,
        vol_key=vol_key,
        block_index=block_index,
        block_outlines=block_outlines,
        window_label=window_label,
        win_start=chapter_num,
        win_end=chapter_num,
        user_message=user_hint or f"请规划第{chapter_num}章的本章剧情",
        history=[],
        written_chapters=written_chapters,
        vol_basic_info=vol_basic_info,
        full_outline=full_outline,
        volume_outline=volume_outline,
        layer0_prev_chapter=layer0,
        loaded_neighbor_context=loaded_neighbor_context,
    )
    base["任务模式"] = "single_chapter_generate"
    base["目标章节"] = chapter_num
    base["硬性章节范围"] = window_label
    base["必须输出章数"] = 1
    base["用户剧情概要"] = str(user_hint or "").strip()
    if context_preview:
        base["小说当前状态"] = context_preview
    if state_traces:
        recent = sorted(
            [t for t in state_traces if isinstance(t, dict)],
            key=lambda x: int(x.get("chapter") or 0),
            reverse=True,
        )[:5]
        base["最近状态追踪"] = recent
    base["输出要求"] = (
        "必须输出 type=work, scope=chapter 的 JSON。"
        f"章节列表仅含第{chapter_num}章一条；本章剧情 300-500 字因果句。"
        "须同时填写：本章目标、关键事件、场景设定、冲突、伏笔、章末钩子。"
    )
    return base


def build_draw_cards_plan_payload(
    *,
    block: Dict[str, Any],
    vol_key: str,
    block_index: int,
    block_outlines: Dict[str, Any],
    chapter_num: int,
    written_chapters: List[int],
    vol_basic_info: Optional[Dict[str, Any]] = None,
    full_outline: Optional[Dict[str, Any]] = None,
    volume_outline: Optional[Dict[str, Any]] = None,
    context_preview: Optional[Dict[str, Any]] = None,
    state_traces: Optional[List[Dict[str, Any]]] = None,
    loaded_neighbor_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """抽卡：根据小说状态生成 3 个互异剧情方案（不落盘）。"""
    window_label = f"第{chapter_num}章"
    layer0 = build_layer0_prev_chapter_context(chapter_num, block_outlines, vol_key)
    base = build_chapter_plan_user_payload(
        block=block,
        vol_key=vol_key,
        block_index=block_index,
        block_outlines=block_outlines,
        window_label=window_label,
        win_start=chapter_num,
        win_end=chapter_num,
        user_message=f"为第{chapter_num}章抽取3个不同方向的剧情方案",
        history=[],
        written_chapters=written_chapters,
        vol_basic_info=vol_basic_info,
        full_outline=full_outline,
        volume_outline=volume_outline,
        layer0_prev_chapter=layer0,
        loaded_neighbor_context=loaded_neighbor_context,
    )
    base["任务模式"] = "draw_plot_cards"
    base["目标章节"] = chapter_num
    if context_preview:
        base["小说当前状态"] = context_preview
    if state_traces:
        recent = sorted(
            [t for t in state_traces if isinstance(t, dict)],
            key=lambda x: int(x.get("chapter") or 0),
            reverse=True,
        )[:5]
        base["最近状态追踪"] = recent
    base["输出要求"] = (
        "只输出 JSON，格式："
        '{"options":[{"id":"a","title":"短标题","summary":"80-120字摘要","plot":"完整本章剧情300-500字",'
        '"fields":{"本章剧情":"...","本章目标":"...","关键事件":"...","场景设定":"...","冲突":"...","伏笔":"...","章末钩子":"..."}},'
        '{"id":"b",...},{"id":"c",...}]}'
        "三个方案须在冲突类型、节奏或悬念上明显不同；fields 中各字段须完整；勿落盘；勿输出其它文字。"
    )
    return base


SINGLE_CHAPTER_PLAN_SYSTEM = """你是小说章节剧情规划助手。根据输入上下文，为指定单章生成剧情规划。
只输出 JSON，格式：
{
  "type": "work",
  "scope": "chapter",
  "message": {"message": "简要说明"},
    "block_outline": {
    "段落": "第X-Y章",
    "章节列表": [{
      "章节号": "第N章",
      "章节名称": "本章标题",
      "本章剧情": "300-500字因果句",
      "本章目标": "本章主角动机/目标",
      "主角修为变化": "本章末主角修为/等级变化，如 算术学徒5级→7级",
      "关键事件": "2-4条关键事件",
      "场景设定": "场景与出场人物",
      "冲突": "本章冲突/阻碍",
      "伏笔": "伏笔或悬念设置",
      "章末钩子": "章末悬念",
      "规划状态": "approved"
    }]
  }
}
章节列表仅含目标章一条。"""


DRAW_CARDS_PLAN_SYSTEM = """你是小说章节剧情策划。根据小说当前状态，为目标章生成3个互异剧情方案供用户抽卡选择。
只输出 JSON：
{
  "options": [
    {
      "id": "a",
      "title": "方案标题",
      "summary": "80-120字摘要",
      "plot": "完整本章剧情300-500字",
      "fields": {
        "章节名称": "...",
        "本章剧情": "...",
        "本章目标": "...",
        "主角修为变化": "...",
        "关键事件": "...",
        "场景设定": "...",
        "冲突": "...",
        "伏笔": "...",
        "章末钩子": "..."
      }
    },
    {"id": "b", "title": "...", "summary": "...", "plot": "...", "fields": {...}},
    {"id": "c", "title": "...", "summary": "...", "plot": "...", "fields": {...}}
  ]
}
三个方案须在冲突、节奏或悬念类型上明显不同；每个方案的 fields 须完整填写。"""
