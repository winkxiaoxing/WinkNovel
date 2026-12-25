"""
世界知识图谱 — 从实体记忆系统聚合节点与边，供前端动态关系图使用。
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Set

REL_HOSTILE = re.compile(r"敌|仇|杀|恨|对抗|追杀|结仇|打压|陷害|敌对")
REL_FRIENDLY = re.compile(r"信任|友|盟|亲信|拥护|师徒|同盟|示好|合作|信任")
REL_ROMANCE = re.compile(r"恋|情|婚|喜欢|爱慕")
REL_SUSPICIOUS = re.compile(r"疑|注意|试探|警惕|可疑")


def _normalize_name(raw: str) -> str:
    s = str(raw or "").strip()
    s = re.sub(r'^[,.\s"\']+', "", s)
    s = s.replace('"', "").replace("'", "")
    return s[:40]


def _classify_relation(text: str) -> str:
    t = str(text or "")
    if REL_HOSTILE.search(t):
        return "hostile"
    if REL_FRIENDLY.search(t):
        return "friendly"
    if REL_ROMANCE.search(t):
        return "romance"
    if REL_SUSPICIOUS.search(t):
        return "suspicious"
    return "neutral"


def _short_label(text: str, max_len: int = 8) -> str:
    s = str(text or "").strip()
    if len(s) <= max_len:
        return s
    return s[: max_len - 1] + "…"


def _chapter_num(val: Any, default: int = 1) -> int:
    try:
        n = int(val)
        return max(1, n)
    except (TypeError, ValueError):
        return default


def build_world_graph(
    em,
    max_chapter: int,
    at_chapter: Optional[int] = None,
    include_types: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """
    聚合世界图谱数据。
    at_chapter: 时间轴切片，仅展示该章及之前已登场实体（预留章节演化扩展）。
    """
    if include_types is None:
        include_types = ["characters", "factions", "locations"]

    slice_ch = at_chapter if at_chapter is not None else max_chapter
    slice_ch = max(1, min(slice_ch, max_chapter or slice_ch or 1))

    index = em.load_entity_index()
    nodes: List[Dict[str, Any]] = []
    edges: List[Dict[str, Any]] = []
    edge_keys: Set[str] = set()
    name_to_id: Dict[str, str] = {}

    type_map = {
        "characters": "character",
        "factions": "faction",
        "locations": "location",
        "items": "item",
        "lore": "lore",
    }

    def add_edge(source: str, target: str, label: str, kind: str, edge_type: str = "relation") -> None:
        if not source or not target or source == target:
            return
        key = f"{source}|{target}|{edge_type}|{kind}"
        rev = f"{target}|{source}|{edge_type}|{kind}"
        if key in edge_keys or rev in edge_keys:
            return
        edge_keys.add(key)
        edges.append({
            "id": key,
            "source": source,
            "target": target,
            "label": _short_label(label, 10),
            "kind": kind,
            "type": edge_type,
        })

    # ── 节点：先建索引内实体 ──
    for etype in include_types:
        bucket = index.get(etype) or {}
        for eid, info in bucket.items():
            card = em.get_entity_card(eid, etype, read_only=True)
            first = _chapter_num(
                (card or {}).get("first_appearance") or info.get("first_chapter"),
                1,
            )
            last = _chapter_num(
                (card or {}).get("last_appearance") or info.get("last_chapter"),
                first,
            )
            if first > slice_ch:
                continue

            imp = (card or {}).get("importance") or info.get("importance") or "minor"
            lc = (card or {}).get("lifecycle_status") or info.get("lifecycle_status") or "active"
            cs = (card or {}).get("current_state") or {}
            ka = (card or {}).get("key_attributes") or {}

            subtitle = ""
            if etype == "characters":
                subtitle = str(cs.get("power_level") or cs.get("status") or "")[:24]
            elif etype == "factions":
                subtitle = str(ka.get("stance") or cs.get("status") or "")[:24]
            elif etype == "locations":
                subtitle = str(cs.get("status") or ka.get("description", ""))[:24]

            node = {
                "id": eid,
                "type": type_map.get(etype, etype),
                "entity_type": etype,
                "name": str((card or {}).get("name") or info.get("name") or eid),
                "importance": imp,
                "lifecycle": lc,
                "first_chapter": first,
                "last_chapter": last,
                "subtitle": subtitle,
                "summary": str((card or {}).get("summary") or "")[:200],
                "faction": str(ka.get("faction") or "") if etype == "characters" else "",
                "visible": True,
                "resolved": lc == "resolved",
            }
            nodes.append(node)
            name_to_id[node["name"]] = eid

    node_ids = {n["id"] for n in nodes}

    # ── 边：人物关系 ──
    for node in nodes:
        if node["entity_type"] != "characters":
            continue
        card = em.get_entity_card(node["id"], "characters", read_only=True)
        if not card:
            continue
        rels = (card.get("current_state") or {}).get("relationships") or {}
        if not isinstance(rels, dict):
            continue
        for target_raw, desc in rels.items():
            tname = _normalize_name(target_raw)
            if len(tname) < 2:
                continue
            tid = name_to_id.get(tname)
            if not tid and tname:
                tid = f"ext:{tname}"
                if tid not in node_ids:
                    nodes.append({
                        "id": tid,
                        "type": "character",
                        "entity_type": "characters",
                        "name": tname,
                        "importance": "minor",
                        "lifecycle": "active",
                        "first_chapter": 1,
                        "last_chapter": slice_ch,
                        "subtitle": "",
                        "summary": "",
                        "faction": "",
                        "visible": True,
                        "resolved": False,
                        "external": True,
                    })
                    node_ids.add(tid)
                    name_to_id[tname] = tid
            if tid and tid in node_ids:
                kind = _classify_relation(desc)
                add_edge(node["id"], tid, str(desc or ""), kind)

    # ── 边：人物 → 势力 ──
    faction_names = {n["name"]: n["id"] for n in nodes if n["type"] == "faction"}
    for node in nodes:
        if node["type"] != "character" or node.get("external"):
            continue
        faction = str(node.get("faction") or "").strip()
        if not faction:
            card = em.get_entity_card(node["id"], "characters", read_only=True)
            ka = (card or {}).get("key_attributes") or {}
            faction = str(ka.get("faction") or "").strip()
        if not faction:
            continue
        fid = faction_names.get(faction)
        if not fid:
            for fname, fid2 in faction_names.items():
                if faction in fname or fname in faction:
                    fid = fid2
                    break
        if fid:
            add_edge(node["id"], fid, "所属", "friendly", "membership")

    # ── 边：势力冲突 ──
    for node in nodes:
        if node["type"] != "faction":
            continue
        card = em.get_entity_card(node["id"], "factions", read_only=True)
        if not card:
            continue
        conflict = str((card.get("key_attributes") or {}).get("conflict_with") or "").strip()
        if not conflict:
            continue
        for other in nodes:
            if other["type"] != "faction" or other["id"] == node["id"]:
                continue
            if other["name"] in conflict or conflict in other["name"]:
                add_edge(node["id"], other["id"], "对立", "hostile", "conflict")

    protagonist_id = None
    for n in nodes:
        if n["type"] == "character" and n.get("importance") == "core" and not n.get("external"):
            protagonist_id = n["id"]
            break

    return {
        "at_chapter": slice_ch,
        "max_chapter": max_chapter,
        "protagonist_id": protagonist_id,
        "nodes": nodes,
        "edges": edges,
        "stats": {
            "node_count": len(nodes),
            "edge_count": len(edges),
            "characters": sum(1 for n in nodes if n["type"] == "character"),
            "factions": sum(1 for n in nodes if n["type"] == "faction"),
            "locations": sum(1 for n in nodes if n["type"] == "location"),
        },
    }
