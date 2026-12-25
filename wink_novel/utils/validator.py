"""
数据验证器
"""
import json
import re
from typing import Dict, Any, List, Optional
from json_repair import repair_json

from core.llm_user_errors import empty_llm_response_message, format_json_parse_error, is_json_decode_error

_TURNING_POINT_HEAD_RE = re.compile(r"^\s*(第[^：:]{1,32}章[^：:]{0,24})\s*[:：]\s*(.*)$", re.DOTALL)


def extract_json(response: str) -> str:
    """从可能包含 markdown 代码块的字符串中提取 JSON"""
    # 匹配 ```json ... ``` 或 ``` ... ```
    match = re.search(r'```(?:json)?\s*([\s\S]*?)\s*```', response)
    if match:
        return match.group(1)
    return response


def _parse_llm_json(response: str, *, label: str = "模型输出") -> Any:
    """解析 LLM 返回的 JSON；失败时抛出带中文说明的 ValueError。"""
    context_label = (label or "模型输出").strip() or "模型输出"
    raw = str(response or "").strip()
    if not raw:
        raise ValueError(empty_llm_response_message(context_label=context_label))
    extracted = extract_json(raw).strip()
    if not extracted:
        raise ValueError(empty_llm_response_message(context_label=context_label))
    try:
        return json.loads(repair_json(extracted))
    except json.JSONDecodeError as e:
        raise ValueError(format_json_parse_error(context_label=context_label)) from e
    except Exception as e:
        if is_json_decode_error(e):
            raise ValueError(format_json_parse_error(context_label=context_label)) from e
        raise ValueError(format_json_parse_error(context_label=context_label)) from e


def validate_outline_format(response: str) -> Dict[str, Any]:
    """验证大纲格式"""
    parsed = _parse_llm_json(response, label="大纲 Agent 输出")
    if not isinstance(parsed, dict):
        raise ValueError(format_json_parse_error(context_label="大纲 Agent 输出"))
    return parsed


def _normalize_turning_point_item(item: Any) -> Dict[str, str]:
    """统一关键转折点：新 schema 为对象；旧数据为「第X章左右：事件」字符串。"""
    if isinstance(item, dict):
        return {
            "约至章": str(item.get("约至章", "") or "").strip(),
            "事件": str(item.get("事件", "") or "").strip(),
            "局面变化": str(item.get("局面变化", "") or "").strip(),
            "期待调控": str(item.get("期待调控", "") or "").strip(),
        }
    if isinstance(item, str):
        s = item.strip()
        m = _TURNING_POINT_HEAD_RE.match(s)
        if m:
            return {
                "约至章": m.group(1).strip(),
                "事件": (m.group(2) or "").strip(),
                "局面变化": "",
                "期待调控": "",
            }
        return {"约至章": "", "事件": s, "局面变化": "", "期待调控": ""}
    return {
        "约至章": "",
        "事件": str(item).strip(),
        "局面变化": "",
        "期待调控": "",
    }


def _normalize_beat_item(item: Any) -> Dict[str, str]:
    """卷剧情节拍条目：统一为新九键结构，同时兼容旧字段。"""
    if isinstance(item, dict):
        return {
            "约至章": str(item.get("约至章", "") or "").strip(),
            "剧情": str(item.get("剧情", "") or "").strip(),
            "本段主角目标": str(item.get("本段主角目标", item.get("本段目标", "")) or "").strip(),
            "关键阻碍": str(item.get("关键阻碍", "") or "").strip(),
            "验收标准": str(item.get("验收标准", "") or "").strip(),
            "失败后果": str(item.get("失败后果", "") or "").strip(),
            "主角修为锚点": str(item.get("主角修为锚点", "") or "").strip(),
            "局面变化": str(item.get("局面变化", "") or "").strip(),
            "期待调控": str(item.get("期待调控", "") or "").strip(),
        }
    if isinstance(item, str):
        s = item.strip()
        return {
            "约至章": "",
            "剧情": s,
            "本段主角目标": "",
            "关键阻碍": "",
            "验收标准": "",
            "失败后果": "",
            "主角修为锚点": "",
            "局面变化": "",
            "期待调控": "",
        }
    return {
        "约至章": "",
        "剧情": str(item).strip(),
        "本段主角目标": "",
        "关键阻碍": "",
        "验收标准": "",
        "失败后果": "",
        "主角修为锚点": "",
        "局面变化": "",
        "期待调控": "",
    }


def _normalize_emotion_anchor_item(item: Any) -> Dict[str, str]:
    if isinstance(item, dict):
        return {
            "依附价值": str(item.get("依附价值", "") or "").strip(),
            "目标情绪": str(item.get("目标情绪", "") or "").strip(),
            "对应": str(item.get("对应", "") or "").strip(),
        }
    if isinstance(item, str) and item.strip():
        return {"依附价值": "", "目标情绪": "", "对应": item.strip()}
    return {"依附价值": "", "目标情绪": "", "对应": ""}


def _normalize_world_background(v: Any) -> Dict[str, str]:
    keys = ("世界运行规则", "核心矛盾来源", "硬限制与代价", "认知层级")
    if isinstance(v, dict):
        return {k: str(v.get(k, "") or "").strip() for k in keys}
    raw = str(v or "").strip()
    return {
        "世界运行规则": raw,
        "核心矛盾来源": "",
        "硬限制与代价": "",
        "认知层级": "",
    }


def _normalize_cheat_setting(v: Any) -> Dict[str, Any]:
    base = {"名称": "", "作用": "", "使用限制": ""}
    if isinstance(v, dict):
        name = str(v.get("名称", "") or "").strip()
        if not name:
            name = str(v.get("类型", "") or "").strip()
        action = str(v.get("作用", "") or "").strip()
        if not action:
            action = str(v.get("触发与交互", "") or "").strip()
        limits = v.get("使用限制", "")
        if not limits:
            limits = v.get("硬限制", "")
        if isinstance(limits, list):
            limits_s = "；".join(str(x).strip() for x in limits if str(x).strip())
        else:
            limits_s = str(limits or "").strip()
        return {"名称": name, "作用": action, "使用限制": limits_s}
    raw = str(v or "").strip()
    if not raw:
        return base
    return {"名称": "", "作用": raw, "使用限制": ""}


def _ensure_outline_core_keys(outline: Dict[str, Any]) -> Dict[str, Any]:
    o = dict(outline)
    o["世界背景"] = _normalize_world_background(o.get("世界背景"))
    cheat_raw = o.get("金手指设置", o.get("系统设置"))
    o["金手指设置"] = _normalize_cheat_setting(cheat_raw)
    return o


def normalize_outline(outline: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """
    规范化大纲 JSON，兼容旧版 string[] 关键转折点与残缺对象；
    供存储、加载与 API 返回统一结构，便于前端与子 Agent 消费。
    """
    if not outline or not isinstance(outline, dict):
        return outline if isinstance(outline, dict) else {}
    vols = outline.get("卷结构")
    if not isinstance(vols, dict):
        return _ensure_outline_core_keys(dict(outline))
    new_vols: Dict[str, Any] = {}
    for name, vol in vols.items():
        if not isinstance(vol, dict):
            new_vols[name] = vol
            continue
        v = dict(vol)
        raw_beats = v.get("卷剧情节拍")
        if isinstance(raw_beats, list):
            v["卷剧情节拍"] = [_normalize_beat_item(x) for x in raw_beats]
        raw_turns = v.get("关键转折点")
        if isinstance(raw_turns, list):
            v["关键转折点"] = [_normalize_turning_point_item(x) for x in raw_turns]
        anchors = v.get("情绪锚点")
        if anchors is None:
            v["情绪锚点"] = []
        elif not isinstance(anchors, list):
            v["情绪锚点"] = []
        else:
            v["情绪锚点"] = [_normalize_emotion_anchor_item(x) for x in anchors if x is not None]
        new_vols[name] = v
    out = dict(outline)
    out["卷结构"] = new_vols
    return _ensure_outline_core_keys(out)

def validate_chapter_outline_format(response: str) -> Dict[str, Any]:
    """验证章节细纲格式"""
    parsed = _parse_llm_json(response, label="块纲 Agent 输出")
    if not isinstance(parsed, dict):
        raise ValueError(format_json_parse_error(context_label="块纲 Agent 输出"))
    return parsed

def parse_logic_check_result(response: str) -> Dict[str, Any]:
    """解析逻辑检查结果"""
    parsed = _parse_llm_json(response, label="逻辑检查 Agent 输出")
    if not isinstance(parsed, dict):
        raise ValueError(format_json_parse_error(context_label="逻辑检查 Agent 输出"))
    return parsed

def parse_draft_chapter_result(response: str) -> Dict[str, Any]:
    """解析草稿结果"""
    parsed = _parse_llm_json(response, label="正文写作 Agent 输出")
    if not isinstance(parsed, dict):
        raise ValueError(format_json_parse_error(context_label="正文写作 Agent 输出"))
    return parsed

def parse_final_chapter_result(response: str) -> Dict[str, Any]:
    """解析润色结果"""
    parsed = _parse_llm_json(response, label="润色 Agent 输出")
    if not isinstance(parsed, dict):
        raise ValueError(format_json_parse_error(context_label="润色 Agent 输出"))
    return parsed

def parse_state_update_result(response: str) -> Dict[str, Any]:
    """解析并规范化状态更新结果"""
    parsed = _parse_llm_json(response, label="状态更新 Agent 输出")
    if not isinstance(parsed, dict):
        return {}

    defaults = {
        "当前剧情": {},
        "角色状态更新": {},
        "地点状态更新": {},
        "物品状态更新": {},
        "阵营状态更新": {},
        "新增角色": [],
        "新增实体": {},
        "秘闻状态更新": {},
        "生命周期变更": {"转为resolved": [], "转为cooling": []},
        "伏笔变更": {"新增": [], "激活": [], "回收": []},
        "本章开篇参考": {"关键遗留状态": []}
    }
    for key, default in defaults.items():
        if key not in parsed or parsed[key] is None:
            parsed[key] = default

    lifecycle = parsed.get("生命周期变更")
    if isinstance(lifecycle, dict):
        lifecycle.setdefault("转为resolved", [])
        lifecycle.setdefault("转为cooling", [])

    parsed = normalize_state_update_payload(parsed)

    role_updates = parsed.get("角色状态更新", {})
    if isinstance(role_updates, dict):
        for _, update in role_updates.items():
            if not isinstance(update, dict):
                continue
            event = str(update.get("事件摘要", "") or "").strip()
            if len(event) > 40:
                update["事件摘要"] = event[:40]
            _validate_role_update_groups(update)
    return parsed


_ENTITY_BUCKET_KEYS = ("物品", "地点", "阵营", "秘闻")


def _char_entry_name(entry: Any) -> str:
    if not isinstance(entry, dict):
        return ""
    return str(entry.get("姓名") or entry.get("名称") or "").strip()


def _merge_new_char_entries(target: List[Dict[str, Any]], incoming: List[Any]) -> None:
    if not isinstance(incoming, list):
        return
    existing = {_char_entry_name(c) for c in target if _char_entry_name(c)}
    for item in incoming:
        if not isinstance(item, dict):
            continue
        name = _char_entry_name(item)
        if not name or name in existing:
            continue
        target.append(dict(item))
        existing.add(name)


def _merge_entity_bucket(target: Dict[str, List], bucket: Dict[str, Any],
                         skip_keys: Optional[set] = None) -> None:
    if not isinstance(bucket, dict):
        return
    skip = skip_keys or set()
    for key in _ENTITY_BUCKET_KEYS:
        target.setdefault(key, [])
        if key in skip:
            continue
        items = bucket.get(key)
        if not isinstance(items, list):
            continue
        existing_names = {
            str(x.get("名称") or "").strip()
            for x in target[key] if isinstance(x, dict) and x.get("名称")
        }
        for item in items:
            if not isinstance(item, dict):
                continue
            name = str(item.get("名称") or "").strip()
            if name and name in existing_names:
                continue
            target[key].append(_normalize_new_item_entry(item))
            if name:
                existing_names.add(name)

    # Agent 偶发把物品/秘闻直接挂在「新增实体」顶层
    for key in _ENTITY_BUCKET_KEYS:
        if key in skip or key in bucket:
            continue
        items = bucket.get(key)
        if isinstance(items, list):
            _merge_entity_bucket(target, {key: items})


def _normalize_new_item_entry(item: Dict[str, Any]) -> Dict[str, Any]:
    """字段别名归一，避免 Agent 用归属/类型时落库为空。"""
    out = dict(item)
    if not out.get("持有者") and out.get("归属"):
        out["持有者"] = out["归属"]
    if not out.get("类别") and out.get("类型"):
        out["类别"] = out["类型"]
    if not out.get("描述") and isinstance(out.get("状态"), str) and out.get("状态"):
        # 新建物品时「状态」常为描述性文本
        if not out.get("持有者"):
            out.setdefault("描述", out["状态"])
    return out


def _promote_characters_from_state_updates(parsed: Dict[str, Any]) -> None:
    """角色状态更新里出现的名字若未登记，补入新增角色，保证后续先建卡再更新。"""
    new_chars = parsed.setdefault("新增角色", [])
    if not isinstance(new_chars, list):
        new_chars = []
        parsed["新增角色"] = new_chars
    existing = {_char_entry_name(c) for c in new_chars if _char_entry_name(c)}

    char_updates = parsed.get("角色状态更新", {})
    if not isinstance(char_updates, dict):
        return
    for name, update in char_updates.items():
        name = str(name or "").strip()
        if not name or name in existing:
            continue
        if not isinstance(update, dict):
            update = {}
        entry: Dict[str, Any] = {
            "姓名": name,
            "层级": update.get("层级", "次要"),
            "身份": update.get("事件摘要", ""),
        }
        fixed = update.get("固有")
        if isinstance(fixed, dict) and fixed:
            entry["固有属性"] = fixed
        new_chars.append(entry)
        existing.add(name)


def normalize_state_update_payload(parsed: Dict[str, Any]) -> Dict[str, Any]:
    """
    将 StateUpdateAgent 输出归一为处理器可消费的平铺结构。
    原则：宁可多不可少——合并嵌套字段、补全新增角色，不丢弃 Agent 已给出的信息。
    """
    if not isinstance(parsed, dict):
        return {}

    nested_root = parsed.get("新增实体")
    if isinstance(nested_root, dict):
        inner_chars = nested_root.get("新增角色")
        if isinstance(inner_chars, list):
            _merge_new_char_entries(parsed.setdefault("新增角色", []), inner_chars)

        inner_bucket = nested_root.get("新增实体")
        if isinstance(inner_bucket, dict):
            _merge_entity_bucket(
                parsed.setdefault("新增实体", {}),
                inner_bucket,
            )
        else:
            _merge_entity_bucket(
                parsed.setdefault("新增实体", {}),
                nested_root,
                skip_keys={"新增角色", "新增实体"},
            )

    bucket = parsed.setdefault("新增实体", {})
    if isinstance(bucket, dict):
        for key in ("物品", "地点", "阵营", "秘闻"):
            items = bucket.get(key)
            if isinstance(items, list):
                bucket[key] = [_normalize_new_item_entry(x) if isinstance(x, dict) else x for x in items]

    item_updates = parsed.get("物品状态更新")
    if isinstance(item_updates, dict):
        for name, upd in item_updates.items():
            if isinstance(upd, dict):
                if not upd.get("持有者") and upd.get("归属"):
                    upd["持有者"] = upd["归属"]

    _promote_characters_from_state_updates(parsed)
    return parsed


_VALID_GROUPS = {"处境", "驱动", "实力", "身体", "关系变化", "固有"}
_VALID_SITUATION_KEYS = {"位置", "状态", "情绪"}
_VALID_DRIVE_KEYS = {"短期目标", "行动"}
_VALID_POWER_KEYS = {"等级", "能力", "持有物", "资源"}


def _validate_role_update_groups(update: Dict[str, Any]):
    """Validate and prune role update to the new flat-group schema.

    Expected groups: 处境, 驱动, 实力, 身体, 关系变化, 固有.
    Each group contains only Chinese-keyed scalar values (or dict for 关系变化).
    The EntityTimelineProcessor handles CN→EN mapping.
    """
    for group_name in _VALID_GROUPS:
        val = update.get(group_name)
        if val is not None and not isinstance(val, (dict, str)):
            update[group_name] = {}

    situation = update.get("处境")
    if isinstance(situation, dict):
        update["处境"] = {k: str(v).strip()[:60] for k, v in situation.items()
                         if k in _VALID_SITUATION_KEYS and v not in ("", None)}

    drive = update.get("驱动")
    if isinstance(drive, dict):
        update["驱动"] = {k: str(v).strip()[:80] for k, v in drive.items()
                         if k in _VALID_DRIVE_KEYS and v not in ("", None)}

    power = update.get("实力")
    if isinstance(power, dict):
        update["实力"] = {k: str(v).strip()[:100] for k, v in power.items()
                         if k in _VALID_POWER_KEYS and v not in ("", None)}

    body = update.get("身体")
    if isinstance(body, str):
        update["身体"] = body.strip()[:80] or ""

    rel = update.get("关系变化")
    if isinstance(rel, dict):
        update["关系变化"] = {k: str(v).strip()[:40] for k, v in rel.items()
                            if k and v not in ("", None)}
    elif rel is not None:
        update.pop("关系变化", None)

    fixed = update.get("固有")
    if isinstance(fixed, dict):
        update["固有"] = {k: str(v).strip()[:60] for k, v in fixed.items()
                         if k and v not in ("", None)}
    elif fixed is not None:
        update.pop("固有", None)
