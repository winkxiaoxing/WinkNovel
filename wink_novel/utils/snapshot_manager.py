"""
快照管理器 - 创建和管理里程碑快照
"""

import json
import os
from datetime import datetime
from typing import Dict, Any, List, Optional
from utils.logger import setup_logger
from utils.atomic_io import atomic_write_json


class SnapshotManager:
    """快照管理器 - 负责创建和读取里程碑快照"""
    
    def __init__(self, novel_state_dir: str):
        """
        初始化快照管理器

        Args:
            novel_state_dir: 小说状态目录路径（_novelState），必须传入，不能为空
        """
        if not novel_state_dir:
            raise ValueError("SnapshotManager 需要明确的 novel_state_dir，不能为空")
        
        self.novel_state_dir = novel_state_dir
        self.snapshots_dir = os.path.join(novel_state_dir, "snapshots")
        self.logger = setup_logger()
        
        os.makedirs(self.snapshots_dir, exist_ok=True)
    
    def should_create_snapshot(self, chapter_number: int, snapshot_interval: int = 50) -> bool:
        """
        判断是否应该创建快照
        
        Args:
            chapter_number: 当前章节号
            snapshot_interval: 快照间隔（默认每50章）
        
        Returns:
            是否应该创建快照
        """
        return chapter_number % snapshot_interval == 0
    
    def create_milestone_snapshot(self,
                                  chapter_number: int,
                                  state_manager,
                                  file_manager,
                                  entity_manager,
                                  volume: int = None) -> Dict[str, Any]:
        """
        创建里程碑快照
        
        Args:
            chapter_number: 快照章节号
            state_manager: 状态管理器实例
            file_manager: 文件管理器实例
            entity_manager: 实体管理器实例
            volume: 卷号（可选）
        
        Returns:
            创建的快照
        """
        self.logger.info(f"开始创建第{chapter_number}章的里程碑快照...")
        
        world_state = state_manager.load_world_state()
        
        # 1. 生成主线进度摘要
        main_plot_summary = self._summarize_main_plot(
            chapter_number, state_manager, file_manager
        )
        
        # 2. 提取活跃剧情线
        active_plotlines = self._extract_active_plotlines(world_state)
        
        # 3. 压缩伏笔状态
        foreshadowing_status = self._compress_foreshadowing(world_state)
        
        # 4. 提取关键关系
        key_relationships = self._extract_key_relationships(world_state)
        
        # 5. 记录世界状态变化
        world_state_changes = self._extract_world_changes(world_state)
        
        # 6. 获取活跃实体列表
        active_entities = entity_manager.get_active_entities(chapter_number, window=50)

        # 7. 记录 cold/resolved 实体索引（防止遗忘）
        cold_entity_index = self._build_cold_entity_index(entity_manager)

        snapshot = {
            "milestone_chapter": chapter_number,
            "created_at": datetime.now().isoformat(),
            "volume": volume,
            "main_plot_summary": main_plot_summary,
            "active_plotlines": active_plotlines,
            "foreshadowing_status": foreshadowing_status,
            "key_relationships": key_relationships,
            "world_state_changes": world_state_changes,
            "active_entities": active_entities,
            "cold_entity_index": cold_entity_index
        }
        
        # 保存快照
        snapshot_path = os.path.join(self.snapshots_dir, f"milestone_{chapter_number}.json")
        atomic_write_json(snapshot_path, snapshot, keep_last_good=False)
        
        self.logger.info(f"里程碑快照已保存: {snapshot_path}")
        return snapshot
    
    def get_latest_snapshot(self, current_chapter: int) -> Optional[Dict[str, Any]]:
        """
        获取最近的快照
        
        Args:
            current_chapter: 当前章节号
        
        Returns:
            最近的快照，如果不存在返回 None
        """
        # 查找所有快照文件
        snapshot_files = []
        if os.path.exists(self.snapshots_dir):
            for filename in os.listdir(self.snapshots_dir):
                if filename.startswith("milestone_") and filename.endswith(".json"):
                    try:
                        chapter_num = int(filename.replace("milestone_", "").replace(".json", ""))
                        if chapter_num < current_chapter:
                            snapshot_files.append((chapter_num, filename))
                    except ValueError:
                        continue
        
        if not snapshot_files:
            return None
        
        # 找到最近的快照
        snapshot_files.sort(reverse=True)
        latest_chapter, latest_file = snapshot_files[0]
        
        snapshot_path = os.path.join(self.snapshots_dir, latest_file)
        with open(snapshot_path, 'r', encoding='utf-8') as f:
            snapshot = json.load(f)
        
        self.logger.info(f"加载快照: 第{latest_chapter}章")
        return snapshot
    
    def get_snapshot_summary(self, snapshot: Dict[str, Any]) -> str:
        """
        获取快照的文本摘要（用于注入上下文）
        
        Args:
            snapshot: 快照数据
        
        Returns:
            快照摘要文本
        """
        if snapshot is None:
            return ""
        
        summary_parts = []
        
        # 主线进度
        summary_parts.append(f"【主线进度】（截至第{snapshot['milestone_chapter']}章）")
        summary_parts.append(snapshot.get("main_plot_summary", ""))
        summary_parts.append("")
        
        # 活跃剧情线
        if snapshot.get("active_plotlines"):
            summary_parts.append("【当前剧情线】")
            for plotline in snapshot["active_plotlines"]:
                summary_parts.append(f"- {plotline['name']}: {plotline['progress']}")
            summary_parts.append("")
        
        # 伏笔状态
        foreshadowing = snapshot.get("foreshadowing_status", {})
        if foreshadowing.get("未回收"):
            summary_parts.append("【未回收伏笔】")
            for fh in foreshadowing["未回收"]:
                if isinstance(fh, str):
                    summary_parts.append(f"- {fh}")
                else:
                    content = fh.get("content") or fh.get("description", "")
                    planted = fh.get("planted_chapter") or fh.get("chapter", "?")
                    summary_parts.append(f"- {content}（第{planted}章埋下）")
            summary_parts.append("")
        
        # 关键关系
        if snapshot.get("key_relationships"):
            summary_parts.append("【关键关系】")
            for rel_key, rel_desc in snapshot["key_relationships"].items():
                summary_parts.append(f"- {rel_desc}")
            summary_parts.append("")
        
        return "\n".join(summary_parts)
    
    # ========== 私有方法 ==========
    
    def _summarize_main_plot(self, 
                            chapter_number: int,
                            state_manager,
                            file_manager,
                            window: int = 50) -> str:
        """
        生成主线进度摘要
        
        Args:
            chapter_number: 当前章节
            state_manager: 状态管理器
            file_manager: 文件管理器
            window: 摘要窗口（章节数）
        
        Returns:
            主线摘要文本
        """
        # 获取最近N章的故事走向
        world_state = state_manager.load_world_state()
        current_plot = world_state.get("当前剧情", {})
        story_direction = current_plot.get("故事走向", "")
        
        # 简单实现：直接使用当前的故事走向
        # TODO: 未来可以调用 LLM 生成更精炼的摘要
        return story_direction
    
    def _extract_active_plotlines(self, world_state: Dict[str, Any]) -> List[Dict[str, Any]]:
        """
        提取活跃剧情线
        
        Args:
            world_state: 世界状态
        
        Returns:
            活跃剧情线列表
        """
        # 从当前剧情中提取
        current_plot = world_state.get("当前剧情", {})
        story_direction = current_plot.get("故事走向", "")
        
        # 简单实现：将故事走向作为主剧情线
        # TODO: 未来可以维护多条剧情线
        if story_direction:
            return [
                {
                    "id": "main_plot",
                    "name": "主线剧情",
                    "status": "进行中",
                    "progress": story_direction
                }
            ]
        return []
    
    def _compress_foreshadowing(self, world_state: Dict[str, Any]) -> Dict[str, List]:
        """
        压缩伏笔状态
        
        Args:
            world_state: 世界状态
        
        Returns:
            压缩后的伏笔状态
        """
        current_plot = world_state.get("当前剧情", {})
        foreshadowing = current_plot.get("伏笔系统", {})
        
        return {
            "未回收": foreshadowing.get("未回收", []),
            "已回收": foreshadowing.get("已回收", [])
        }
    
    def _extract_key_relationships(self, world_state: Dict[str, Any]) -> Dict[str, str]:
        """
        提取关键关系
        
        Args:
            world_state: 世界状态
        
        Returns:
            关键关系映射
        """
        relationships = {}
        current_plot = world_state.get("当前剧情", {})
        character_system = current_plot.get("角色系统", {})
        
        # 从核心角色中提取关系
        for role_type in ["核心角色", "重要角色"]:
            characters = character_system.get(role_type, {})
            for char_name, char_info in characters.items():
                if isinstance(char_info, dict) and "关系" in char_info:
                    for rel_target, rel_type in char_info["关系"].items():
                        key = f"{char_name}_{rel_target}"
                        relationships[key] = f"{char_name}与{rel_target}: {rel_type}"
        
        return relationships
    
    def _extract_world_changes(self, world_state: Dict[str, Any]) -> List[str]:
        """
        提取世界状态变化
        
        Args:
            world_state: 世界状态
        
        Returns:
            世界变化列表
        """
        changes = []
        current_plot = world_state.get("当前剧情", {})
        
        # 地点系统变化
        location_system = current_plot.get("地点系统", {})
        for loc_name, loc_info in location_system.items():
            if isinstance(loc_info, dict) and "状态" in loc_info:
                changes.append(f"{loc_name}: {loc_info['状态']}")
        
        # 阵营状态变化
        faction_status = current_plot.get("阵营状态", {})
        for faction_name, faction_info in faction_status.items():
            if isinstance(faction_info, dict) and "状态" in faction_info:
                changes.append(f"{faction_name}: {faction_info['状态']}")
        
        return changes
    
    def _build_cold_entity_index(self, entity_manager) -> List[Dict[str, Any]]:
        """
        构建 cold/resolved 实体索引，记录截至本快照所有已下线实体的摘要
        """
        from utils.entity_manager import LIFECYCLE_COLD, LIFECYCLE_RESOLVED
        index = entity_manager.load_entity_index()
        result = []
        for entity_type in ["characters", "locations", "items", "factions"]:
            for entity_id, info in index.get(entity_type, {}).items():
                ls = info.get("lifecycle_status")
                if ls in (LIFECYCLE_COLD, LIFECYCLE_RESOLVED):
                    card = entity_manager.get_entity_card(entity_id, entity_type)
                    entry = {
                        "entity_id": entity_id,
                        "entity_type": entity_type,
                        "name": info["name"],
                        "lifecycle_status": ls,
                        "last_appearance": info.get("last_chapter"),
                    }
                    if ls == LIFECYCLE_RESOLVED and card:
                        entry["resolved_event"] = card.get("resolved_event")
                    result.append(entry)
        return result

    def list_all_snapshots(self) -> List[Dict[str, Any]]:
        """
        列出所有快照
        
        Returns:
            快照信息列表
        """
        snapshots = []
        
        if os.path.exists(self.snapshots_dir):
            for filename in os.listdir(self.snapshots_dir):
                if filename.startswith("milestone_") and filename.endswith(".json"):
                    try:
                        chapter_num = int(filename.replace("milestone_", "").replace(".json", ""))
                        snapshot_path = os.path.join(self.snapshots_dir, filename)
                        
                        with open(snapshot_path, 'r', encoding='utf-8') as f:
                            snapshot = json.load(f)
                        
                        snapshots.append({
                            "chapter": chapter_num,
                            "created_at": snapshot.get("created_at"),
                            "volume": snapshot.get("volume"),
                            "file": filename
                        })
                    except (ValueError, json.JSONDecodeError):
                        continue
        
        snapshots.sort(key=lambda x: x["chapter"])
        return snapshots
