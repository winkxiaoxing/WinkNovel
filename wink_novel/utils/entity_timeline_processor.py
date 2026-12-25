"""
实体时间线处理器 - 将 StateUpdateAgent 的输出应用到实体卡片系统
"""

from typing import Dict, Any, Optional
from utils.entity_manager import EntityManager, LIFECYCLE_COOLING
from utils.logger import setup_logger


class EntityTimelineProcessor:

    def __init__(self, entity_manager: EntityManager, foreshadow_ledger=None,
                 max_timeline: int = 50, compress_keep: int = 10):
        self.entity_manager = entity_manager
        self.foreshadow_ledger = foreshadow_ledger
        self.max_timeline = max_timeline
        self.compress_keep = compress_keep
        self.logger = setup_logger()

        # 按重要程度差异化时间线压缩参数
        # core: 保留更多历史；minor: 更激进压缩
        self._importance_max_timeline = {
            "core": max_timeline * 2,   # 核心角色保留更多
            "major": max_timeline,
            "minor": max(10, max_timeline // 3)  # 次要角色激进压缩
        }
        self._importance_compress_keep = {
            "core": compress_keep * 2,
            "major": compress_keep,
            "minor": max(3, compress_keep // 2)
        }

    def process_timeline_updates(self, chapter_number: int, timeline_updates: Dict[str, Any]):
        if not isinstance(timeline_updates, dict):
            self.logger.warning(f"timeline_updates 不是 dict（实际: {type(timeline_updates).__name__}），跳过全部处理")
            return

        # 维护原则：先登记、再更新、最后终结——宁可多登记，不可漏登记。
        new_chars = timeline_updates.get("新增角色", [])
        if not isinstance(new_chars, list):
            new_chars = []
        if new_chars:
            self._process_new_characters(chapter_number, new_chars)

        new_entities = timeline_updates.get("新增实体", {})
        if not isinstance(new_entities, dict):
            new_entities = {}
        if new_entities:
            self._process_new_entities(chapter_number, new_entities)

        char_updates = timeline_updates.get("角色状态更新", {})
        if not isinstance(char_updates, dict):
            char_updates = {}
        if char_updates:
            self._process_character_state_updates(chapter_number, char_updates)

        legacy = timeline_updates.get("实体时间线更新", {})
        if legacy and isinstance(legacy, dict):
            self._process_legacy_events(chapter_number, legacy.get("角色事件", {}), "characters")
            self._process_legacy_events(chapter_number, legacy.get("地点事件", {}), "locations")
            self._process_legacy_events(chapter_number, legacy.get("物品事件", {}), "items")
            self._process_legacy_events(chapter_number, legacy.get("阵营事件", {}), "factions")

        for key, etype in [("地点状态更新", "locations"), ("物品状态更新", "items"), ("阵营状态更新", "factions"), ("秘闻状态更新", "lore")]:
            updates = timeline_updates.get(key, {})
            if not isinstance(updates, dict):
                updates = {}
            if updates:
                self._process_generic_state_updates(chapter_number, updates, etype)

        lifecycle_changes = timeline_updates.get("生命周期变更", {})
        if not isinstance(lifecycle_changes, dict):
            lifecycle_changes = {}
        if lifecycle_changes:
            self._process_lifecycle_changes(chapter_number, lifecycle_changes)

        if self.foreshadow_ledger:
            foreshadow_changes = timeline_updates.get("伏笔变更", {})
            if isinstance(foreshadow_changes, dict) and foreshadow_changes:
                self._process_foreshadow_changes(chapter_number, foreshadow_changes)
            foreshadow_ops = timeline_updates.get("本章伏笔操作", [])
            if isinstance(foreshadow_ops, list) and foreshadow_ops:
                self._process_foreshadow_operations(chapter_number, foreshadow_ops)

    def _update(self, entity_id: str, chapter: int, event: str, state_changes: dict,
                importance: str = "minor"):
        """统一调用 update_entity_timeline，按重要程度传入差异化压缩参数"""
        max_tl = self._importance_max_timeline.get(importance, self.max_timeline)
        keep = self._importance_compress_keep.get(importance, self.compress_keep)
        self.entity_manager.update_entity_timeline(
            entity_id, chapter, event, state_changes,
            max_timeline=max_tl, compress_keep=keep)

    # 标准关系词表（用于规范化 agent 自由发挥的关系描述）
    _REL_NORMALIZE = {
        # 敌对类
        "敌视": "敌对", "仇视": "敌对", "仇敌": "敌对", "对立": "敌对",
        "欺凌": "敌对", "欺压": "敌对", "追杀": "敌对", "被敌视": "敌对",
        "被欺凌": "敌对", "被欺压": "敌对",
        # 竞争类
        "竞争": "竞争", "对手": "竞争", "劲敌": "竞争", "暗中较劲": "竞争",
        # 陌生/普通类
        "陌生": "陌生人", "普通": "陌生人", "无特殊关系": "陌生人",
        "未特殊关注": "陌生人", "客气": "普通",
        # 友好类
        "友好": "友好", "友善": "友好", "好感": "友好",
        # 盟友类
        "盟友": "盟友", "合作": "盟友", "同盟": "盟友",
        # 信任类
        "信任": "信任", "依赖": "信任", "倚重": "信任",
        # 师徒类
        "师父": "师徒", "徒弟": "师徒", "师傅": "师徒",
        # 上下级类
        "上级": "上下级", "下级": "上下级", "属下": "上下级", "部下": "上下级",
        # 家人类
        "家人": "家人", "亲人": "家人", "兄弟": "家人", "姐妹": "家人",
        # 感情类
        "喜欢": "好感", "爱慕": "好感", "暗恋": "好感",
        "恋人": "恋人", "情侣": "恋人",
    }

    @staticmethod
    def _cn_tier_to_importance(tier: Any) -> str:
        """与角色一致：中文层级 → core/major/minor"""
        if tier is None or tier == "":
            return "minor"
        t = str(tier).strip()
        if "核心" in t:
            return "core"
        if "重要" in t:
            return "major"
        return "minor"

    @classmethod
    def _normalize_relation(cls, rel: str) -> str:
        """将自由描述的关系词规范化为标准词"""
        if not rel:
            return rel
        rel = str(rel).strip()
        # 精确匹配
        if rel in cls._REL_NORMALIZE:
            return cls._REL_NORMALIZE[rel]
        # 模糊匹配：包含关键词
        for keyword, standard in cls._REL_NORMALIZE.items():
            if keyword in rel:
                return standard
        # 未命中词表时保留原文，避免关系描述被截断
        return rel

    @staticmethod
    def _has_location_transition_evidence(event_text: str) -> bool:
        if not event_text:
            return False
        text = str(event_text)
        keywords = [
            "赶到", "抵达", "返回", "回到", "离开", "出发", "启程", "转移", "撤离",
            "潜入", "护送", "前往", "来到", "奔赴", "穿过", "传送", "乘车", "上船",
            "进城", "出城", "进山", "下山", "回营", "驻守", "转场"
        ]
        return any(k in text for k in keywords)

    # Fixed mapping from Chinese prompt output keys to storage keys
    _CN_TO_EN_MAP = {
        "位置": "location",
        "状态": "status",
        "情绪": "emotional_state",
        "短期目标": "current_goal",
        "行动": "current_action",
        "等级": "power_level",
        "能力": "abilities",
        "持有物": "holdings",
        "资源": "resources",
        "身体": "body_state",
        "性格": "personality",
        "动机": "motivation",
    }

    def _find_entity_id_by_exact_name(self, name: str, entity_type: Optional[str]) -> Optional[str]:
        """精确匹配实体名，避免子串误命中。"""
        name = str(name or "").strip()
        if not name:
            return None
        for hit in self.entity_manager.search_entities_by_name(name, entity_type):
            if hit.get("name") == name:
                return hit.get("entity_id")
        return None

    def _ensure_character_entity(self, char_name: str, chapter_number: int,
                                 update: Optional[Dict[str, Any]] = None) -> str:
        """未登记角色时自动建卡（宁可多不可少）。"""
        entity_id = self._find_entity_id_by_exact_name(char_name, "characters")
        if entity_id:
            return entity_id
        update = update if isinstance(update, dict) else {}
        tier = update.get("层级", "次要")
        importance = self._cn_tier_to_importance(tier)
        fixed_attrs = update.get("固有", {}) if isinstance(update.get("固有"), dict) else {}
        key_attributes = {
            "role": tier,
            "description": str(update.get("事件摘要", "") or ""),
        }
        for cn_k, en_k in (("性格", "personality"), ("动机", "motivation")):
            if fixed_attrs.get(cn_k):
                key_attributes[en_k] = fixed_attrs[cn_k]
        entity_id = self._generate_entity_id("characters")
        self.entity_manager.create_entity_card(entity_id, "characters", char_name, chapter_number, {
            "importance": importance,
            "current_state": {},
            "key_attributes": key_attributes,
            "summary": str(update.get("事件摘要", "") or "")[:80],
            "first_event": str(update.get("事件摘要", "") or f"{char_name}首次出现")[:80],
        })
        self.logger.info(f"[自动建卡] 角色状态更新补登记: {char_name} ({entity_id})")
        return entity_id

    def _process_character_state_updates(self, chapter_number: int, char_updates: Dict[str, Any]):
        for char_name, update in char_updates.items():
            if not isinstance(update, dict):
                self.logger.warning(f"角色 {char_name} 的更新数据不是 dict（实际: {type(update).__name__}），跳过")
                continue
            entity_id = self._ensure_character_entity(char_name, chapter_number, update)

            tier = update.get("层级", "")
            if tier:
                importance = self._cn_tier_to_importance(tier)
                card = self.entity_manager.get_entity_card(entity_id)
                if card and card.get("importance") != importance:
                    self.entity_manager.set_importance(entity_id, importance)
            else:
                card = self.entity_manager.get_entity_card(entity_id)
                importance = card.get("importance", "minor") if card else "minor"

            event = update.get("事件摘要", "")

            # Build state_changes from the new fixed-field groups
            state_changes = {}
            for cn_key, en_key in self._CN_TO_EN_MAP.items():
                val = None
                for group_key in ("处境", "驱动", "实力"):
                    group = update.get(group_key, {})
                    if isinstance(group, dict) and cn_key in group:
                        val = group[cn_key]
                        break
                if val is not None and val != "":
                    state_changes[en_key] = val

            body = update.get("身体", "")
            if body:
                state_changes["body_state"] = body

            relationship_changes = update.get("关系变化", {})
            if relationship_changes and isinstance(relationship_changes, dict):
                normalized_rels = {k: self._normalize_relation(v) for k, v in relationship_changes.items()}

                # 兜底：如果 Agent 只给了关系变化、却没在“新增角色”里注册目标角色，
                # 仍然把目标角色写入实体系统，避免 UI/注入缺失。
                for target_name in normalized_rels.keys():
                    if not self._find_entity_id_by_exact_name(target_name, "characters"):
                        new_id = self._generate_entity_id("characters")
                        self.entity_manager.create_entity_card(
                            new_id,
                            "characters",
                            target_name,
                            chapter_number,
                            {
                                "importance": "minor",
                                "current_state": {},
                                "key_attributes": {},
                                "summary": f"{target_name}首次出现",
                                "first_event": f"{target_name}首次出现",
                            },
                        )
                        self.logger.info(f"[兜底] 从关系变化自动创建角色实体: {target_name} ({new_id})")

                state_changes["relationships"] = normalized_rels
                self._sync_mutual_relationships(chapter_number, char_name, normalized_rels)

            card_before = self.entity_manager.get_entity_card(entity_id) or {}
            prev_location = (card_before.get("current_state", {}) or {}).get("location", "")
            new_location = state_changes.get("location", "")
            if prev_location and new_location and new_location != prev_location:
                if not self._has_location_transition_evidence(event):
                    self.logger.warning(
                        f"[位置连续性告警] {char_name}: 从\"{prev_location}\"到\"{new_location}\"缺少过渡事件")

            state_changes = {k: v for k, v in state_changes.items()
                             if k in self.entity_manager._CHARACTER_STATE_FIELDS}

            fixed_attrs = update.get("固有", {})
            if not isinstance(fixed_attrs, dict):
                fixed_attrs = {}
            if fixed_attrs:
                card = self.entity_manager.get_entity_card(entity_id)
                if card:
                    ka = card.setdefault("key_attributes", {})
                    for k, v in fixed_attrs.items():
                        en_k = self._CN_TO_EN_MAP.get(k, k)
                        if v:
                            ka[en_k] = v
                    card["updated_at"] = __import__("datetime").datetime.now().isoformat()
                    self.entity_manager._save_entity_card(card)

            self._update(entity_id, chapter_number, event, state_changes, importance)

            if event:
                card = self.entity_manager.get_entity_card(entity_id)
                if card:
                    if state_changes.get("location") or state_changes.get("status"):
                        if card.get("summary") != event:
                            card["summary"] = event
                            card["updated_at"] = __import__("datetime").datetime.now().isoformat()
                            self.entity_manager._save_entity_card(card)

    def _process_generic_state_updates(self, chapter_number: int, updates: Dict[str, Any], entity_type: str):
        for name, update in updates.items():
            if not isinstance(update, dict):
                self.logger.warning(f"实体 {name}({entity_type}) 的更新数据不是 dict，跳过")
                continue
            entity_id = self._find_entity_id_by_exact_name(name, entity_type)
            if not entity_id:
                entity_id = self._generate_entity_id(entity_type)
                create_attrs: Dict[str, Any] = {"first_event": f"{name}首次出现"}
                if entity_type == "items":
                    tier = update.get("层级", "次要")
                    create_attrs["importance"] = self._cn_tier_to_importance(tier)
                self.entity_manager.create_entity_card(
                    entity_id, entity_type, name, chapter_number, create_attrs)
                self.logger.info(f"自动创建{entity_type}实体: {name} ({entity_id})")
            importance = "minor"
            if entity_type == "items":
                tier = update.get("层级", "")
                if tier:
                    importance = self._cn_tier_to_importance(tier)
                    card = self.entity_manager.get_entity_card(entity_id)
                    if card and card.get("importance") != importance:
                        self.entity_manager.set_importance(entity_id, importance)
                else:
                    card = self.entity_manager.get_entity_card(entity_id)
                    importance = card.get("importance", "minor") if card else "minor"
            state_changes = {}
            if isinstance(update, dict):
                if entity_type == "lore":
                    if "内容" in update:
                        state_changes["content"] = update["内容"]
                    if "状态" in update:
                        state_changes["status"] = update["状态"]
                else:
                    alias_map = {"持有者": "owner", "归属": "owner", "状态": "status"}
                    for cn_k, en_k in alias_map.items():
                        if cn_k in update and update[cn_k] not in ("", None):
                            state_changes[en_k] = update[cn_k]
            self._update(entity_id, chapter_number, "", state_changes, importance)

    def _process_legacy_events(self, chapter_number: int, events_map: Dict[str, list], entity_type: str):
        for name, events in events_map.items():
            entity_id = self._find_entity_id_by_name(name, entity_type)
            if not entity_id:
                continue
            for ev in events:
                if not isinstance(ev, dict):
                    continue
                sc = ev.get("状态变化", {})
                rc = ev.get("关系变化", {})
                if rc:
                    sc.setdefault("relationships", {}).update(rc)
                self._update(entity_id, chapter_number, ev.get("事件", ""), sc)

    def _process_new_characters(self, chapter_number: int, new_chars: list):
        for char_data in new_chars:
            if not isinstance(char_data, dict):
                self.logger.warning(f"新增角色数据不是 dict（实际: {type(char_data).__name__}），跳过")
                continue
            # 兼容字段：StateUpdate 常用“姓名”，旧格式可能是“名称”
            name = char_data.get("姓名") or char_data.get("名称")
            if not name:
                continue
            if self._find_entity_id_by_exact_name(name, "characters"):
                continue
            entity_id = self._generate_entity_id("characters")
            tier = char_data.get("层级", "次要")
            importance = self._cn_tier_to_importance(tier)
            # 从固有属性中提取 personality/motivation/speaking_style/combat_style
            fixed_attrs = char_data.get("固有属性", {})
            key_attributes = {
                "role": tier,
                "description": char_data.get("描述", "") or char_data.get("身份", ""),
                "first_scene": char_data.get("首次场景", "")
            }
            if char_data.get("阵营"):
                key_attributes["faction"] = char_data.get("阵营", "")
            if fixed_attrs.get("personality"):
                key_attributes["personality"] = fixed_attrs["personality"]
            if fixed_attrs.get("motivation"):
                key_attributes["motivation"] = fixed_attrs["motivation"]
            if fixed_attrs.get("speaking_style"):
                key_attributes["speaking_style"] = fixed_attrs["speaking_style"]
            if fixed_attrs.get("combat_style"):
                key_attributes["combat_style"] = fixed_attrs["combat_style"]

            self.entity_manager.create_entity_card(entity_id, "characters", name, chapter_number, {
                "importance": importance,
                "current_state": {},
                "key_attributes": key_attributes,
                "summary": char_data.get("描述", ""),
                "first_event": f"{name}首次出现"
            })
            self.logger.info(f"创建新角色实体: {name} ({entity_id}) importance={importance}")

    def _process_new_entities(self, chapter_number: int, new_entities: Dict[str, list]):
        for entity_data in new_entities.get("物品", []):
            if not isinstance(entity_data, dict):
                continue
            name = entity_data.get("名称")
            if not name:
                continue
            if self._find_entity_id_by_exact_name(name, "items"):
                continue
            entity_id = self._generate_entity_id("items")
            tier = entity_data.get("层级", "次要")
            importance = self._cn_tier_to_importance(tier)
            owner = entity_data.get("持有者") or entity_data.get("归属", "")
            status = entity_data.get("状态", "") if isinstance(entity_data.get("状态"), str) else ""
            description = entity_data.get("描述", "") or status
            category = entity_data.get("类别") or entity_data.get("类型", "")
            self.entity_manager.create_entity_card(entity_id, "items", name, chapter_number, {
                "importance": importance,
                "current_state": {
                    "owner": owner,
                    "status": status,
                },
                "key_attributes": {
                    "role": tier,
                    "description": description,
                    "category": category,
                    "effect": entity_data.get("效果", ""),
                },
                "summary": description or status or f"{name}首次出现",
                "first_event": f"{name}首次出现"
            })
            self.logger.info(f"创建新物品实体: {name} ({entity_id}) importance={importance}")

            # 兜底：如果物品是“系统/穿梭系统”等机制型关键组件，
            # 同步生成一条“秘闻”实体，保证前端“已解锁世界秘闻”不为空。
            item_desc = str(entity_data.get("描述", "") or "").strip()
            item_eff = str(entity_data.get("效果", "") or "").strip()
            item_cat = str(entity_data.get("类别", "") or "").strip()
            system_like = ("系统" in name) or ("穿梭" in name) or ("系统" in item_cat)
            if system_like:
                content_parts = [p for p in (item_desc, item_eff) if p]
                if content_parts and not self._find_entity_id_by_exact_name(name, "lore"):
                    lore_id = self._generate_entity_id("lore")
                    content = "；".join(content_parts)
                    self.entity_manager.create_entity_card(
                        lore_id,
                        "lore",
                        name,
                        chapter_number,
                        {
                            "current_state": {"content": content},
                            "summary": content[:30],
                            "first_event": f"秘闻【{name}】解锁",
                            "importance": "minor",
                            "key_attributes": {},
                        },
                    )
                    self.logger.info(f"[兜底] 从系统物品自动创建秘闻实体: {name} ({lore_id})")

        for entity_data in new_entities.get("地点", []):
            if not isinstance(entity_data, dict):
                continue
            name = entity_data.get("名称")
            if not name:
                continue
            if self._find_entity_id_by_exact_name(name, "locations"):
                continue
            entity_id = self._generate_entity_id("locations")
            self.entity_manager.create_entity_card(entity_id, "locations", name, chapter_number, {
                "key_attributes": {
                    "description": entity_data.get("描述", ""),
                    "hazard": entity_data.get("危险因素", ""),
                },
                "summary": entity_data.get("描述", ""),
                "first_event": f"{name}首次出现"
            })
            self.logger.info(f"创建新地点实体: {name} ({entity_id})")

        for entity_data in new_entities.get("阵营", []):
            if not isinstance(entity_data, dict):
                continue
            name = entity_data.get("名称")
            if not name:
                continue
            if self._find_entity_id_by_exact_name(name, "factions"):
                continue
            entity_id = self._generate_entity_id("factions")
            self.entity_manager.create_entity_card(entity_id, "factions", name, chapter_number, {
                "key_attributes": {
                    "stance": entity_data.get("立场", ""),
                    "goal": entity_data.get("目标", ""),
                    "conflict_with": entity_data.get("对立方", ""),
                },
                "summary": entity_data.get("立场", ""),
                "first_event": f"{name}首次出现"
            })
            self.logger.info(f"创建新阵营实体: {name} ({entity_id})")

        for entity_data in new_entities.get("秘闻", []):
            if not isinstance(entity_data, dict):
                continue
            name = entity_data.get("名称")
            if not name:
                continue
            if self._find_entity_id_by_exact_name(name, "lore"):
                continue
            entity_id = self._generate_entity_id("lore")
            self.entity_manager.create_entity_card(entity_id, "lore", name, chapter_number, {
                "current_state": {"content": entity_data.get("内容", "")},
                "summary": entity_data.get("内容", "")[:30],
                "first_event": f"秘闻【{name}】解锁"
            })
            self.logger.info(f"创建新秘闻实体: {name} ({entity_id})")

    def _process_lifecycle_changes(self, chapter_number: int, lifecycle_changes: Dict[str, Any]):
        for item in lifecycle_changes.get("转为resolved", []):
            if not isinstance(item, dict):
                continue
            name = item.get("实体名", "")
            etype = item.get("类型", "")
            event = item.get("终结事件", "")
            if not name:
                continue
            entity_id = self._find_entity_id_by_exact_name(name, etype or None)
            if entity_id:
                self.entity_manager.resolve_entity(entity_id, chapter_number, event)
            else:
                entity_id = self._ensure_entity_for_lifecycle(name, etype or "characters", chapter_number, event)
                if entity_id:
                    self.entity_manager.resolve_entity(entity_id, chapter_number, event)
                    self.logger.info(f"[自动建卡] 生命周期终结补登记: {name} ({entity_id})")
                else:
                    self.logger.warning(f"未找到实体 {name}，无法标记为 resolved")

        for item in lifecycle_changes.get("转为cooling", []):
            if not isinstance(item, dict):
                continue
            name = item.get("实体名", "")
            etype = item.get("类型", "")
            if not name:
                continue
            entity_id = self._find_entity_id_by_exact_name(name, etype or None)
            if entity_id:
                card = self.entity_manager.get_entity_card(entity_id)
                if card and card.get("lifecycle_status") != "resolved":
                    card["lifecycle_status"] = LIFECYCLE_COOLING
                    card["cooling_since"] = chapter_number
                    self.entity_manager._save_entity_card(card)
                    self.entity_manager._update_index_lifecycle(entity_id, card["entity_type"], LIFECYCLE_COOLING)

    def _process_foreshadow_changes(self, chapter_number: int, foreshadow_changes: Dict[str, Any]):
        ledger = self.foreshadow_ledger
        for item in foreshadow_changes.get("新增", []):
            if isinstance(item, str):
                if item.strip():
                    ledger.add_foreshadow(item.strip(), chapter_number)
                continue
            if not isinstance(item, dict):
                continue
            content = item.get("内容", "")
            if content:
                ledger.add_foreshadow(content, chapter_number)
        for item in foreshadow_changes.get("激活", []):
            if isinstance(item, str):
                self.logger.warning(f"伏笔激活条目为纯字符串「{item[:20]}」，缺少 id，跳过")
                continue
            if not isinstance(item, dict):
                continue
            fid = item.get("id", "")
            content = item.get("内容", "")
            desc = item.get("描述", "")
            ok = ledger.activate_by_ref(chapter=chapter_number, fid=fid, content=content, description=desc)
            if not ok:
                self.logger.warning(f"伏笔激活失败：id={fid or '无'} content={str(content)[:20]}")
        for item in foreshadow_changes.get("回收", []):
            if isinstance(item, str):
                self.logger.warning(f"伏笔回收条目为纯字符串「{item[:20]}」，缺少 id，跳过")
                continue
            if not isinstance(item, dict):
                continue
            fid = item.get("id", "")
            content = item.get("内容", "")
            desc = item.get("回收描述", "") or item.get("描述", "")
            ok = ledger.resolve_by_ref(chapter=chapter_number, fid=fid, content=content, description=desc)
            if not ok:
                self.logger.warning(f"伏笔回收失败：id={fid or '无'} content={str(content)[:20]}")

    def _process_foreshadow_operations(self, chapter_number: int, operations: list):
        """处理细纲 Agent 输出的本章伏笔操作"""
        ledger = self.foreshadow_ledger
        for item in operations:
            if not isinstance(item, dict):
                continue
            op = str(item.get("操作", "") or "").strip()
            content = str(item.get("伏笔", "") or item.get("内容", "") or "").strip()
            fid = str(item.get("id", "") or "").strip()
            desc = str(item.get("描述", "") or item.get("回收描述", "") or "").strip()
            if not op:
                continue

            if "埋" in op:
                if content:
                    ledger.add_foreshadow(content, chapter_number)
                continue

            if "激活" in op:
                ok = ledger.activate_by_ref(chapter=chapter_number, fid=fid, content=content, description=desc)
                if not ok:
                    self.logger.warning(f"[本章伏笔操作] 激活失败：id={fid or '无'} content={content[:20]}")
                continue

            if "回收" in op:
                resolve_desc = desc or f"第{chapter_number}章回收"
                ok = ledger.resolve_by_ref(chapter=chapter_number, fid=fid, content=content, description=resolve_desc)
                if not ok:
                    self.logger.warning(f"[本章伏笔操作] 回收失败：id={fid or '无'} content={content[:20]}")

    def _ensure_entity_for_lifecycle(self, name: str, etype: str, chapter_number: int,
                                    event: str) -> Optional[str]:
        """终结事件中的实体若未登记，先建卡再 resolved（龙套亦保留记录）。"""
        name = str(name or "").strip()
        if not name:
            return None
        etype = etype or "characters"
        existing = self._find_entity_id_by_exact_name(name, etype)
        if existing:
            return existing
        if etype == "characters":
            entity_id = self._generate_entity_id("characters")
            self.entity_manager.create_entity_card(entity_id, "characters", name, chapter_number, {
                "importance": "minor",
                "current_state": {},
                "key_attributes": {"role": "次要"},
                "summary": (event or "")[:80],
                "first_event": (event or f"{name}登场")[:80],
            })
            return entity_id
        if etype in ("items", "locations", "factions", "lore"):
            entity_id = self._generate_entity_id(etype)
            attrs: Dict[str, Any] = {"first_event": (event or f"{name}首次出现")[:80]}
            if etype == "lore":
                attrs["current_state"] = {"content": event or ""}
                attrs["summary"] = (event or name)[:30]
            self.entity_manager.create_entity_card(entity_id, etype, name, chapter_number, attrs)
            return entity_id
        return None

    def _find_entity_id_by_name(self, name: str, entity_type: Optional[str]) -> Optional[str]:
        exact = self._find_entity_id_by_exact_name(name, entity_type)
        if exact:
            return exact
        results = self.entity_manager.search_entities_by_name(name, entity_type)
        if not results:
            return None
        if len(results) > 1:
            self.logger.warning(f"找到多个匹配 {name} 的实体，使用第一个")
        return results[0]["entity_id"]

    def _generate_entity_id(self, entity_type: str) -> str:
        existing_ids = self.entity_manager.load_entity_index().get(entity_type, {}).keys()
        prefix = entity_type[:4]
        max_num = max(
            (int(eid.split('_')[1]) for eid in existing_ids
             if eid.startswith(prefix) and len(eid.split('_')) > 1 and eid.split('_')[1].isdigit()),
            default=0
        )
        return f"{prefix}_{max_num + 1:03d}"

    def _sync_mutual_relationships(self, chapter: int, source_name: str, relations: Dict[str, str]):
        """同步更新对方的角色关系记录，确保双向一致性"""
        for target_name, relation in relations.items():
            # 如果目标是当前正在处理的角色，跳过（避免死循环，虽然这里没循环）
            if target_name == source_name:
                continue
            
            target_id = self._find_entity_id_by_name(target_name, "characters")
            if not target_id:
                continue
            
            # 镜像关系：通常是对称的，但某些特定关系（如师徒/上下级）需要特殊映射
            # 如果这里不做复杂映射，直接沿用原词（如 A 把 B 当“师父”，B 通常也把 A 当“徒弟”，Agent 会处理细节）
            # 我们这里主要确保 B 的卡片里也有关于 A 的记录
            mirror_sc = {
                "relationships": {
                    source_name: relation
                }
            }
            # 悄悄更新对方的时间线，不增加显式事件，只更新 current_state
            self.entity_manager.update_entity_timeline(
                target_id, chapter, event="", state_changes=mirror_sc)
