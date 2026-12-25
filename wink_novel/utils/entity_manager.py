"""
实体管理器 - 维护实体卡片和时间线，支持生命周期冷热分层
"""

import json
import os
from datetime import datetime
from typing import Dict, Any, List, Optional
from utils.logger import setup_logger
from utils.atomic_io import atomic_write_json, read_json_with_recovery


# 生命周期状态常量
LIFECYCLE_ACTIVE = "active"       # 活跃：最近 cooling_window 章内出现
LIFECYCLE_COOLING = "cooling"     # 冷却中：超过 cooling_window 章未出现
LIFECYCLE_COLD = "cold"           # 冷存储：超过 cold_window 章未出现
LIFECYCLE_RESOLVED = "resolved"   # 已终结：明确死亡/回收/销毁

# 重要程度常量
IMPORTANCE_CORE = "core"     # 核心：主角/主要反派，永不冷却
IMPORTANCE_MAJOR = "major"   # 重要：主要配角，冷却窗口 × 2
IMPORTANCE_MINOR = "minor"   # 次要：路人/工具角色，冷却窗口 × 0.5


class EntityManager:
    """实体管理器 - 负责实体卡片的创建、读取、更新，支持生命周期管理"""

    def __init__(self, novel_state_dir: str):
        if not novel_state_dir:
            raise ValueError("EntityManager 需要明确的 novel_state_dir，不能为空")

        self.novel_state_dir = novel_state_dir
        self.entity_cards_dir = os.path.join(novel_state_dir, "entity_cards")
        self.entity_index_file = os.path.join(novel_state_dir, "entity_index.json")
        self.archived_dir = os.path.join(self.entity_cards_dir, "archived")

        self.logger = setup_logger()
        self.ensure_directories()

    def ensure_directories(self):
        os.makedirs(self.entity_cards_dir, exist_ok=True)
        os.makedirs(self.archived_dir, exist_ok=True)
        for entity_type in ["characters", "locations", "items", "factions", "lore"]:
            os.makedirs(os.path.join(self.entity_cards_dir, entity_type), exist_ok=True)

    def load_entity_index(self) -> Dict[str, Dict]:
        empty = {"characters": {}, "locations": {}, "items": {}, "factions": {}, "lore": {}}
        return read_json_with_recovery(
            self.entity_index_file,
            empty,
            expected_type=dict,
        )

    def save_entity_index(self, index: Dict[str, Dict]):
        atomic_write_json(self.entity_index_file, index)

    def create_entity_card(self,
                           entity_id: str,
                           entity_type: str,
                           name: str,
                           chapter: int,
                           attributes: Dict[str, Any] = None) -> Dict[str, Any]:
        if attributes is None:
            attributes = {}

        if entity_type == "characters":
            importance = attributes.get("importance", IMPORTANCE_MINOR)
            current_state = self._normalize_character_state(attributes.get("current_state", {}))
            key_attributes = attributes.get("key_attributes", {})
            if importance == IMPORTANCE_CORE:
                key_attributes.setdefault("personality", "")
                key_attributes.setdefault("motivation", "")
                key_attributes.setdefault("background", "")
                key_attributes.setdefault("speaking_style", "")
                key_attributes.setdefault("speech_templates", [])
                key_attributes.setdefault("faction", "")
            elif importance == IMPORTANCE_MAJOR:
                key_attributes.setdefault("personality", "")
                key_attributes.setdefault("motivation", "")
                key_attributes.setdefault("background", "")
                key_attributes.setdefault("speech_templates", [])
                key_attributes.setdefault("faction", "")
        elif entity_type == "items":
            current_state = attributes.get("current_state", {})
            current_state.setdefault("owner", "")
            current_state.setdefault("status", "")
            key_attributes = attributes.get("key_attributes", {})
            key_attributes.setdefault("description", "")
            key_attributes.setdefault("category", "")
            key_attributes.setdefault("effect", "")
        elif entity_type == "locations":
            current_state = attributes.get("current_state", {})
            current_state.setdefault("status", "")
            key_attributes = attributes.get("key_attributes", {})
            key_attributes.setdefault("description", "")
            key_attributes.setdefault("hazard", "")
        elif entity_type == "factions":
            current_state = attributes.get("current_state", {})
            current_state.setdefault("status", "")
            key_attributes = attributes.get("key_attributes", {})
            key_attributes.setdefault("stance", "")
            key_attributes.setdefault("goal", "")
            key_attributes.setdefault("conflict_with", "")
        else:
            current_state = attributes.get("current_state", {})
            key_attributes = attributes.get("key_attributes", {})

        entity_card = {
            "entity_id": entity_id,
            "entity_type": entity_type,
            "name": name,
            "importance": attributes.get("importance", IMPORTANCE_MINOR),
            "first_appearance": chapter,
            "last_appearance": chapter,
            "lifecycle_status": LIFECYCLE_ACTIVE,
            "cooling_since": None,
            "resolved_event": None,
            "current_state": current_state,
            "timeline": [{
                "chapter": chapter,
                "event": attributes.get("first_event", f"{name}首次出现"),
                "state_changes": []
            }],
            "key_attributes": key_attributes,
            "summary": attributes.get("summary", ""),
            "created_at": datetime.now().isoformat(),
            "updated_at": datetime.now().isoformat()
        }

        self._save_entity_card(entity_card)
        self._add_to_index(entity_id, entity_type, name, chapter,
                           attributes.get("importance", IMPORTANCE_MINOR))
        self.logger.info(f"创建实体卡片: {entity_type}/{entity_id} - {name}")
        return entity_card

    def get_entity_card(
        self,
        entity_id: str,
        entity_type: str = None,
        read_only: bool = False,
    ) -> Optional[Dict[str, Any]]:
        if entity_type is None:
            entity_type = self._find_entity_type(entity_id)
            if entity_type is None:
                return None

        card_path = os.path.join(self.entity_cards_dir, entity_type, f"{entity_id}.json")
        if not os.path.exists(card_path):
            archived_path = os.path.join(self.archived_dir, entity_type, f"{entity_id}.json")
            if os.path.exists(archived_path):
                card_path = archived_path
            else:
                return None

        cache_key = (card_path, os.path.getmtime(card_path))
        if read_only and cache_key in getattr(self, "_card_cache", {}):
            return self._card_cache[cache_key]

        with open(card_path, 'r', encoding='utf-8') as f:
            card = json.load(f)
        from utils.entity_patch_helpers import repair_entity_card_malformed_keys
        if not read_only:
            if repair_entity_card_malformed_keys(card):
                self._save_entity_card(card)
        if card.get("entity_type") == "characters":
            prev_state = json.dumps(card.get("current_state") or {}, sort_keys=True, ensure_ascii=False)
            card["current_state"] = self._normalize_character_state(card.get("current_state", {}))
            if not read_only and json.dumps(card.get("current_state") or {}, sort_keys=True, ensure_ascii=False) != prev_state:
                self._save_entity_card(card)
        if read_only:
            if not hasattr(self, "_card_cache"):
                self._card_cache = {}
            if len(self._card_cache) > 512:
                self._card_cache.clear()
            self._card_cache[cache_key] = card
        return card

    def update_entity_timeline(self,
                               entity_id: str,
                               chapter: int,
                               event: str,
                               state_changes: Dict[str, Any] = None,
                               max_timeline: int = 50,
                               compress_keep: int = 10) -> bool:
        entity_card = self.get_entity_card(entity_id)
        if entity_card is None:
            self.logger.warning(f"实体 {entity_id} 不存在，无法更新时间线")
            return False

        current = entity_card.setdefault("current_state", {})
        if entity_card.get("entity_type") == "characters":
            current = self._normalize_character_state(current)
            entity_card["current_state"] = current

        compact_changes = self._prune_state_changes_for_timeline(current, state_changes or {})

        if event:
            entity_card["timeline"].append({
                "chapter": chapter,
                "event": event,
                "state_changes": compact_changes if compact_changes else []
            })

        if compact_changes:
            for key, val in compact_changes.items():
                if key == "relationships" and isinstance(val, dict):
                    current.setdefault("relationships", {}).update(val)
                else:
                    current[key] = val

        # 时间线超出上限时压缩：保留首条 + 最近 compress_keep 条，中间合并为摘要
        timeline = entity_card["timeline"]
        if len(timeline) > max_timeline:
            first = timeline[0]
            recent = timeline[-compress_keep:]
            middle_count = len(timeline) - 1 - compress_keep
            summary_entry = {
                "chapter": recent[0]["chapter"] - 1,
                "event": f"[压缩摘要] 第2章至第{recent[0]['chapter']-1}章共{middle_count}条记录已压缩",
                "state_changes": []
            }
            entity_card["timeline"] = [first, summary_entry] + recent

        entity_card["last_appearance"] = chapter
        entity_card["updated_at"] = datetime.now().isoformat()

        if entity_card.get("lifecycle_status") != LIFECYCLE_RESOLVED:
            entity_card["lifecycle_status"] = LIFECYCLE_ACTIVE
            entity_card["cooling_since"] = None
            entity_card.pop("lifecycle_manual", None)

        self._save_entity_card(entity_card)
        self._update_index_last_chapter(entity_id, entity_card["entity_type"], chapter)
        return True

    # ========== 生命周期管理 ==========

    def resolve_entity(self, entity_id: str, chapter: int, event: str) -> bool:
        """将实体标记为已终结（死亡/回收/销毁）"""
        entity_card = self.get_entity_card(entity_id)
        if entity_card is None:
            return False

        entity_card["lifecycle_status"] = LIFECYCLE_RESOLVED
        entity_card["resolved_event"] = {"chapter": chapter, "description": event}
        entity_card["updated_at"] = datetime.now().isoformat()

        entity_card["timeline"].append({
            "chapter": chapter,
            "event": f"[终结] {event}",
            "state_changes": {"lifecycle_status": LIFECYCLE_RESOLVED}
        })

        self._save_entity_card(entity_card)
        self._update_index_lifecycle(entity_id, entity_card["entity_type"], LIFECYCLE_RESOLVED)
        self.logger.info(f"实体已终结: {entity_id} - {event}")
        return True

    def set_importance(self, entity_id: str, importance: str) -> bool:
        """更新实体重要程度（core/major/minor），同步更新索引和卡片"""
        if importance not in (IMPORTANCE_CORE, IMPORTANCE_MAJOR, IMPORTANCE_MINOR):
            return False
        card = self.get_entity_card(entity_id)
        if card is None:
            return False
        card["importance"] = importance
        card["updated_at"] = datetime.now().isoformat()
        self._save_entity_card(card)
        index = self.load_entity_index()
        etype = card["entity_type"]
        if etype in index and entity_id in index[etype]:
            index[etype][entity_id]["importance"] = importance
            self.save_entity_index(index)
        return True

    def clear_lifecycle_manual(self, entity_id: str) -> bool:
        """解除生命周期手动锁定，之后由章节间隔规则自动重算（终结实体不受影响）。"""
        card = self.get_entity_card(entity_id)
        if card is None:
            return False
        etype = card["entity_type"]
        card.pop("lifecycle_manual", None)
        card["updated_at"] = datetime.now().isoformat()
        self._save_entity_card(card)
        index = self.load_entity_index()
        if etype in index and entity_id in index[etype]:
            index[etype][entity_id].pop("lifecycle_manual", None)
            self.save_entity_index(index)
        return True

    def set_manual_lifecycle(
        self,
        entity_id: str,
        status: str,
        *,
        cooling_since_chapter: Optional[int] = None,
        resolved_chapter: Optional[int] = None,
        resolved_note: Optional[str] = None,
    ) -> bool:
        """
        手动设置实体生命周期（写入 lifecycle_manual，自动更新会跳过该实体）。
        status: active / cooling / cold / resolved
        终结时需 resolved_chapter 与 resolved_note（可为空串，将写入占位说明）。
        """
        if status not in (LIFECYCLE_ACTIVE, LIFECYCLE_COOLING, LIFECYCLE_COLD, LIFECYCLE_RESOLVED):
            return False
        card = self.get_entity_card(entity_id)
        if card is None:
            return False
        etype = card["entity_type"]

        if status == LIFECYCLE_RESOLVED:
            ch = resolved_chapter if resolved_chapter is not None else int(card.get("last_appearance") or 1)
            note = (resolved_note or "").strip() or "（用户手动标记终结）"
            ok = self.resolve_entity(entity_id, ch, note)
            if not ok:
                return False
            card = self.get_entity_card(entity_id, etype)
            if card:
                card["lifecycle_manual"] = True
                card["updated_at"] = datetime.now().isoformat()
                self._save_entity_card(card)
            index = self.load_entity_index()
            if etype in index and entity_id in index[etype]:
                index[etype][entity_id]["lifecycle_manual"] = True
                self.save_entity_index(index)
            return True

        card["lifecycle_status"] = status
        card["lifecycle_manual"] = True
        card["resolved_event"] = None
        if status == LIFECYCLE_COOLING:
            since = cooling_since_chapter
            if since is None:
                since = int(card.get("last_appearance") or 1)
            card["cooling_since"] = max(1, since)
        else:
            card["cooling_since"] = None
        card["updated_at"] = datetime.now().isoformat()
        self._save_entity_card(card)

        index = self.load_entity_index()
        if etype in index and entity_id in index[etype]:
            index[etype][entity_id]["lifecycle_status"] = status
            index[etype][entity_id]["lifecycle_manual"] = True
            self.save_entity_index(index)
        return True

    def update_lifecycle_by_chapter(self, current_chapter: int,
                                    cooling_window: int = 20,
                                    cold_window: int = 50,
                                    importance_multiplier: Dict[str, float] = None):
        """
        根据当前章节批量更新实体生命周期状态。
        冷却阈值按重要程度分级：
          core  → multiplier=0 表示永不冷却
          major → multiplier × cooling_window（默认2.0倍）
          minor → multiplier × cooling_window（默认0.5倍）
        """
        if importance_multiplier is None:
            importance_multiplier = {IMPORTANCE_CORE: 0, IMPORTANCE_MAJOR: 2.0, IMPORTANCE_MINOR: 0.5}

        index = self.load_entity_index()
        for entity_type in ["characters", "locations", "items", "factions"]:
            for entity_id, info in index.get(entity_type, {}).items():
                if info.get("lifecycle_manual"):
                    continue
                if info.get("lifecycle_status") == LIFECYCLE_RESOLVED:
                    continue

                importance = info.get("importance", IMPORTANCE_MINOR)
                multiplier = importance_multiplier.get(importance, 1.0)

                # core 实体（multiplier=0）永不进入冷却
                if multiplier == 0:
                    if info.get("lifecycle_status") != LIFECYCLE_ACTIVE:
                        self._update_index_lifecycle(entity_id, entity_type, LIFECYCLE_ACTIVE)
                        card = self.get_entity_card(entity_id, entity_type)
                        if card and card.get("lifecycle_status") != LIFECYCLE_RESOLVED:
                            card["lifecycle_status"] = LIFECYCLE_ACTIVE
                            card["cooling_since"] = None
                            self._save_entity_card(card)
                    continue

                eff_cooling = max(1, int(cooling_window * multiplier))
                eff_cold = max(eff_cooling + 1, int(cold_window * multiplier))

                last = info.get("last_chapter", 0)
                gap = current_chapter - last

                if gap >= eff_cold:
                    new_status = LIFECYCLE_COLD
                elif gap >= eff_cooling:
                    new_status = LIFECYCLE_COOLING
                else:
                    new_status = LIFECYCLE_ACTIVE

                if info.get("lifecycle_status") != new_status:
                    self._update_index_lifecycle(entity_id, entity_type, new_status)
                    card = self.get_entity_card(entity_id, entity_type)
                    if card and card.get("lifecycle_status") != LIFECYCLE_RESOLVED:
                        card["lifecycle_status"] = new_status
                        if new_status == LIFECYCLE_COOLING and card.get("cooling_since") is None:
                            card["cooling_since"] = current_chapter
                        elif new_status == LIFECYCLE_ACTIVE:
                            card["cooling_since"] = None
                        self._save_entity_card(card)

    def get_entities_by_lifecycle(self, status: str) -> Dict[str, List[str]]:
        """
        按生命周期状态查询实体

        Returns:
            按类型分组的实体ID列表
        """
        index = self.load_entity_index()
        result = {"characters": [], "locations": [], "items": [], "factions": [], "lore": []}
        for entity_type in result:
            for entity_id, info in index.get(entity_type, {}).items():
                if info.get("lifecycle_status", LIFECYCLE_ACTIVE) == status:
                    result[entity_type].append(entity_id)
        return result

    def get_cooling_summary(self, entity_id: str) -> Optional[str]:
        """
        返回冷却中实体的一句话摘要卡（供注入 Markdown；不含英文类型括号）。

        Returns:
            格式：「{名称}：上次出现于第{N}章，自第{M}章起冷却，当前状态：…，位置：…」
        """
        card = self.get_entity_card(entity_id)
        if card is None:
            return None
        name = card.get("name", entity_id)
        last = card.get("last_appearance", "?")
        cs = card.get("current_state", {}) or {}
        if not isinstance(cs, dict):
            cs = {}
        status = str(cs.get("status", "") or "").strip() or "未知"
        location = str(cs.get("location", "") or "").strip()
        loc_seg = f"位置：{location}" if location else "位置：（未记录）"
        cooling_since = card.get("cooling_since")
        cooling_note = f"，自第{cooling_since}章起冷却" if cooling_since else ""
        return f"{name}：上次出现于第{last}章{cooling_note}，当前状态：{status}，{loc_seg}"

    def get_active_entities(self, current_chapter: int, window: int = 20) -> Dict[str, List[str]]:
        """获取活跃实体（优先按 lifecycle_status，兼容旧数据按章节窗口）"""
        index = self.load_entity_index()
        active = {"characters": [], "locations": [], "items": [], "factions": []}
        threshold = max(1, current_chapter - window)

        for entity_type in active:
            for entity_id, info in index.get(entity_type, {}).items():
                ls = info.get("lifecycle_status", None)
                if ls == LIFECYCLE_ACTIVE:
                    active[entity_type].append(entity_id)
                elif ls is None and info.get("last_chapter", 0) >= threshold:
                    # 兼容旧数据（无 lifecycle_status 字段）
                    active[entity_type].append(entity_id)
        return active

    def archive_inactive_entities(self, current_chapter: int, inactive_window: int = 100):
        """将 cold/resolved 实体移入归档目录（不再注入上下文）"""
        index = self.load_entity_index()
        archived_count = 0

        for entity_type in ["characters", "locations", "items", "factions"]:
            for entity_id, info in list(index.get(entity_type, {}).items()):
                ls = info.get("lifecycle_status", None)
                should_archive = (
                    ls in (LIFECYCLE_COLD, LIFECYCLE_RESOLVED) or
                    (ls is None and info.get("last_chapter", 0) < current_chapter - inactive_window)
                )
                if not should_archive:
                    continue

                src_path = os.path.join(self.entity_cards_dir, entity_type, f"{entity_id}.json")
                if os.path.exists(src_path):
                    archived_type_dir = os.path.join(self.archived_dir, entity_type)
                    os.makedirs(archived_type_dir, exist_ok=True)
                    dst_path = os.path.join(archived_type_dir, f"{entity_id}.json")
                    import shutil
                    shutil.move(src_path, dst_path)
                    archived_count += 1
                    self.logger.info(f"归档实体: {entity_type}/{entity_id} - {info['name']}")

        if archived_count > 0:
            self.logger.info(f"共归档 {archived_count} 个实体")

    def get_resolved_entities_summary(self) -> List[Dict[str, Any]]:
        """
        获取所有已终结实体的摘要列表（用于快照和防止"死而复生"）
        """
        index = self.load_entity_index()
        result = []
        for entity_type in ["characters", "locations", "items", "factions"]:
            for entity_id, info in index.get(entity_type, {}).items():
                if info.get("lifecycle_status") == LIFECYCLE_RESOLVED:
                    card = self.get_entity_card(entity_id, entity_type)
                    resolved_event = card.get("resolved_event") if card else None
                    result.append({
                        "entity_id": entity_id,
                        "entity_type": entity_type,
                        "name": info["name"],
                        "resolved_event": resolved_event
                    })
        return result

    def batch_update_entities(self, chapter: int, entity_updates: Dict[str, Dict[str, Any]]):
        for entity_id, update_info in entity_updates.items():
            for event in update_info.get("events", []):
                self.update_entity_timeline(entity_id, chapter, event,
                                            update_info.get("state_changes", {}))

    def get_entity_summary(self, entity_id: str, max_timeline_entries: int = 5) -> Optional[Dict[str, Any]]:
        card = self.get_entity_card(entity_id)
        if card is None:
            return None
        timeline = card.get("timeline", [])
        recent_timeline = timeline[-max_timeline_entries:]
        return {
            "entity_id": card["entity_id"],
            "entity_type": card["entity_type"],
            "name": card["name"],
            "lifecycle_status": card.get("lifecycle_status", LIFECYCLE_ACTIVE),
            "current_state": card.get("current_state", {}),
            "key_attributes": card.get("key_attributes", {}),
            "summary": card.get("summary", ""),
            "recent_timeline": recent_timeline,
            "last_appearance": card.get("last_appearance")
        }

    def search_entities_by_name(self, name: str, entity_type: str = None) -> List[Dict[str, Any]]:
        index = self.load_entity_index()
        results = []
        types_to_search = [entity_type] if entity_type else ["characters", "locations", "items", "factions"]
        for etype in types_to_search:
            for entity_id, info in index.get(etype, {}).items():
                if name.lower() in info["name"].lower():
                    results.append({
                        "entity_id": entity_id,
                        "entity_type": etype,
                        "name": info["name"],
                        "first_chapter": info["first_chapter"],
                        "last_chapter": info["last_chapter"],
                        "lifecycle_status": info.get("lifecycle_status", LIFECYCLE_ACTIVE)
                    })
        return results

    def get_entities_by_ids(self, entity_ids: List[str]) -> Dict[str, Dict[str, Any]]:
        entities = {}
        for entity_id in entity_ids:
            card = self.get_entity_card(entity_id)
            if card:
                entities[entity_id] = card
        return entities

    def patch_entity_fields(self, entity_id: str, patch: Dict[str, Any]) -> bool:
        """
        手动修改实体卡片字段（供前端内联编辑使用）。
        patch 结构示例：
          { "name": "新名字" }
          { "summary": "新摘要" }
          { "key_attributes": { "personality": "...", "motivation": "..." } }
          { "current_state": { "location": "...", "status": "..." } }
        key_attributes / current_state 做浅合并（不覆盖整个对象）。
        受保护字段（entity_id, entity_type, timeline, created_at,
        first_appearance, last_appearance）不会被修改。
        """
        # 不可修改的受保护字段
        PROTECTED = {"entity_id", "entity_type", "timeline", "created_at",
                     "first_appearance", "last_appearance"}
        card = self.get_entity_card(entity_id)
        if card is None:
            return False
        for key, val in patch.items():
            if key in PROTECTED:
                continue
            if key in ("key_attributes", "current_state") and isinstance(val, dict):
                card.setdefault(key, {}).update(val)
            else:
                card[key] = val
        card["updated_at"] = datetime.now().isoformat()
        self._save_entity_card(card)
        return True

    # ========== 私有方法 ==========

    def _save_entity_card(self, entity_card: Dict[str, Any]):
        entity_type = entity_card["entity_type"]
        entity_id = entity_card["entity_id"]
        card_path = os.path.join(self.entity_cards_dir, entity_type, f"{entity_id}.json")
        # 如果已归档，写回归档目录
        if not os.path.exists(os.path.dirname(card_path)):
            os.makedirs(os.path.dirname(card_path), exist_ok=True)
        archived_path = os.path.join(self.archived_dir, entity_type, f"{entity_id}.json")
        if os.path.exists(archived_path):
            card_path = archived_path
        payload = entity_card
        if entity_type == "characters":
            payload = dict(entity_card)
            payload["current_state"] = self._compact_character_state_for_storage(entity_card.get("current_state", {}))
        # 单卡数量可能达到数万；os.replace 已防半写，避免为每张卡再复制一份。
        atomic_write_json(card_path, payload, keep_last_good=False)

    def _add_to_index(self, entity_id: str, entity_type: str, name: str, chapter: int,
                      importance: str = IMPORTANCE_MINOR):
        index = self.load_entity_index()
        index.setdefault(entity_type, {})[entity_id] = {
            "name": name,
            "type": entity_type,
            "importance": importance,
            "first_chapter": chapter,
            "last_chapter": chapter,
            "lifecycle_status": LIFECYCLE_ACTIVE
        }
        self.save_entity_index(index)

    def _update_index_last_chapter(self, entity_id: str, entity_type: str, chapter: int):
        index = self.load_entity_index()
        if entity_type in index and entity_id in index[entity_type]:
            index[entity_type][entity_id]["last_chapter"] = chapter
            # 出现即恢复 active（除非 resolved）
            if index[entity_type][entity_id].get("lifecycle_status") != LIFECYCLE_RESOLVED:
                index[entity_type][entity_id]["lifecycle_status"] = LIFECYCLE_ACTIVE
                index[entity_type][entity_id].pop("lifecycle_manual", None)
            self.save_entity_index(index)

    def _update_index_lifecycle(self, entity_id: str, entity_type: str, status: str):
        index = self.load_entity_index()
        if entity_type in index and entity_id in index[entity_type]:
            index[entity_type][entity_id]["lifecycle_status"] = status
            self.save_entity_index(index)

    def _find_entity_type(self, entity_id: str) -> Optional[str]:
        index = self.load_entity_index()
        for entity_type in ["characters", "locations", "items", "factions", "lore"]:
            if entity_id in index.get(entity_type, {}):
                return entity_type
        return None

    # Character state allowed fields for the new flat schema
    _CHARACTER_STATE_FIELDS = {
        "location", "status", "emotional_state", "current_goal", "current_action",
        "power_level", "abilities", "holdings", "resources", "body_state", "relationships"
    }

    def _prune_state_changes_for_timeline(self, current_state: Dict[str, Any], state_changes: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(state_changes, dict):
            return {}
        pruned = {}
        for key, val in state_changes.items():
            if key == "relationships" and isinstance(val, dict):
                prev = current_state.get("relationships", {})
                if not isinstance(prev, dict):
                    prev = {}
                delta = {k: v for k, v in val.items() if prev.get(k) != v}
                if delta:
                    pruned[key] = delta
            else:
                prev = current_state.get(key)
                if val != prev:
                    pruned[key] = val
        return pruned

    def _normalize_character_state(self, state: Dict[str, Any]) -> Dict[str, Any]:
        """Normalize character current_state to the flat field schema."""
        current_state = dict(state or {})
        current_state.setdefault("location", "")
        current_state.setdefault("status", "")
        current_state.setdefault("emotional_state", "")
        current_state.setdefault("current_goal", "")
        current_state.setdefault("current_action", "")
        current_state.setdefault("power_level", "")
        current_state.setdefault("abilities", "")
        current_state.setdefault("holdings", "")
        current_state.setdefault("resources", "")
        current_state.setdefault("body_state", "")
        current_state.setdefault("relationships", {})

        # --- 兼容旧数据：从旧结构化字段迁移到新扁平字段 ---
        self._migrate_legacy_fields(current_state)

        return current_state

    @staticmethod
    def _migrate_legacy_fields(current_state: Dict[str, Any]):
        """One-time migration from old nested fields to new flat fields."""
        cs = current_state
        rel = cs.get("relationships")
        if isinstance(rel, str) and rel.strip():
            import json
            import re
            s = rel.strip().strip("`")
            m = re.search(r"\{[\s\S]*\}", s)
            if m:
                try:
                    parsed = json.loads(m.group(0))
                    if isinstance(parsed, dict):
                        cs["relationships"] = parsed
                except (json.JSONDecodeError, TypeError):
                    pass

        cult_sys = cs.pop("cultivation_system", None)
        if isinstance(cult_sys, dict):
            if not cs.get("power_level") and cult_sys.get("realm"):
                cs["power_level"] = str(cult_sys["realm"])
            if not cs.get("abilities") and cult_sys.get("methods"):
                cs["abilities"] = str(cult_sys["methods"])
            if not cs.get("resources") and cult_sys.get("resources"):
                cs["resources"] = str(cult_sys["resources"])
            if not cs.get("holdings") and cult_sys.get("assets"):
                cs["holdings"] = str(cult_sys["assets"])

        cultivation = cs.pop("cultivation", None)
        if isinstance(cultivation, dict):
            if not cs.get("power_level") and cultivation.get("realm"):
                cs["power_level"] = str(cultivation["realm"])

        body_cond = cs.pop("body_condition", None)
        if isinstance(body_cond, dict):
            if not cs.get("body_state"):
                parts = [body_cond.get("injuries", ""), body_cond.get("fatigue", "")]
                cs["body_state"] = "，".join(p for p in parts if p)

        cs.pop("combat_profile", None)
        cs.pop("resource_state", None)

        legacy_realm = cs.pop("修为", None) or cs.pop("境界", None)
        if legacy_realm and not cs.get("power_level"):
            cs["power_level"] = str(legacy_realm)

        old_equip = cs.pop("equipment", None)
        if isinstance(old_equip, dict) and not cs.get("holdings"):
            names = [k for k in old_equip if k and k != "_truncated"]
            if names:
                cs["holdings"] = ", ".join(names[:8])

        old_abilities = cs.pop("abilities", None) if isinstance(cs.get("abilities"), dict) else None
        if isinstance(old_abilities, dict) and not cs.get("abilities"):
            names = [k for k in old_abilities if k and k != "_truncated"]
            if names:
                cs["abilities"] = ", ".join(names[:8])

        for obsolete in ("action_phase", "busy_until", "with_whom", "follow_target",
                         "default_station", "can_independent_move",
                         "location_transition_verified", "transition_note", "处境"):
            cs.pop(obsolete, None)

    # _normalize_cultivation_system and _summarize_named_entries removed in new schema

    def _compact_character_state_for_storage(self, state: Dict[str, Any]) -> Dict[str, Any]:
        """Remove empty fields before writing to disk."""
        normalized = self._normalize_character_state(state)
        compacted = {}
        for key, val in normalized.items():
            if val in ("", None, [], {}):
                continue
            if key == "relationships" and isinstance(val, dict):
                compact_map = {k: v for k, v in val.items() if k and v not in ("", None)}
                if compact_map:
                    compacted[key] = compact_map
                continue
            compacted[key] = val
        return compacted
