"""
文件管理器
"""

import os
import json
import shutil
from datetime import datetime
from typing import Any, Dict, List, Optional

from utils.atomic_io import atomic_write_json, atomic_write_text, read_json_with_recovery

class FileManager:
    """文件管理器"""
    
    def __init__(self, base_dir: str = None):
        if base_dir is None:
            from utils.paths import get_data_root
            base_dir = get_data_root()
        
        self.base_dir = base_dir
        self.drafts_dir = os.path.join(base_dir, "chapters", "drafts")    # 遗留目录，仅迁移用
        self.finals_dir = os.path.join(base_dir, "chapters", "finals")    # 正文唯一存储
        self.refine_dir = os.path.join(base_dir, "chapters", "refine")    # 润色稿
        self.backups_dir = os.path.join(base_dir, "backups")
        self.logs_dir = os.path.join(base_dir, "logs")
        self.ensure_directories()
    
    def save_chapter_file(self, chapter_number: int, content: str, version: str = "final"):
        """保存章节正文（统一写入 finals；version 参数保留兼容旧调用）。"""
        filepath = os.path.join(self.finals_dir, f"第{chapter_number}章.txt")
        atomic_write_text(filepath, content, keep_last_good=True)
        return filepath
    
    def load_draft_chapter(self, chapter_number: int) -> str:
        """兼容旧 API：与 load_final_chapter 相同。"""
        return self.load_final_chapter(chapter_number)
    
    def load_final_chapter(self, chapter_number: int) -> str:
        """加载正文"""
        filepath = os.path.join(self.finals_dir, f"第{chapter_number}章.txt")
        
        try:
            with open(filepath, 'r', encoding='utf-8') as f:
                return f.read()
        except FileNotFoundError:
            return ""

    def load_chapter_content(self, chapter_number: int) -> str:
        """供前文注入等使用：读取唯一正文文件。"""
        return self.load_final_chapter(chapter_number)

    def legacy_draft_path(self, chapter_number: int) -> str:
        return os.path.join(self.drafts_dir, f"chapter_{chapter_number:03d}.txt")

    def migrate_legacy_drafts(self) -> int:
        """
        将 chapters/drafts 遗留文件合并到 finals 并删除 draft。
        若终稿为空或 draft 更新且更长，则以 draft 为准。
        返回迁移的章节数。
        """
        if not os.path.isdir(self.drafts_dir):
            return 0
        migrated = 0
        for fname in sorted(os.listdir(self.drafts_dir)):
            if not (fname.startswith("chapter_") and fname.endswith(".txt")):
                continue
            try:
                num = int(fname.replace("chapter_", "").replace(".txt", ""))
            except ValueError:
                continue
            draft_path = os.path.join(self.drafts_dir, fname)
            final_path = os.path.join(self.finals_dir, f"第{num}章.txt")
            try:
                with open(draft_path, "r", encoding="utf-8") as f:
                    draft_text = f.read()
            except OSError:
                continue
            final_text = ""
            final_exists = os.path.isfile(final_path)
            if final_exists:
                try:
                    with open(final_path, "r", encoding="utf-8") as f:
                        final_text = f.read()
                except OSError:
                    final_text = ""
            use_draft = (
                not final_exists
                or (not str(final_text).strip() and str(draft_text).strip())
                or (
                    os.path.getmtime(draft_path) > os.path.getmtime(final_path)
                    and len(draft_text) > len(final_text)
                )
            )
            if use_draft or not final_exists:
                os.makedirs(self.finals_dir, exist_ok=True)
                atomic_write_text(final_path, draft_text, keep_last_good=True)
            try:
                os.remove(draft_path)
            except OSError:
                pass
            migrated += 1
        return migrated

    def save_refine_chapter(self, chapter_number: int, content: str) -> str:
        """保存润色稿至 chapters/refine/第N章.txt"""
        filepath = os.path.join(self.refine_dir, f"第{chapter_number}章.txt")
        atomic_write_text(filepath, content, keep_last_good=True)
        return filepath

    def load_refine_chapter(self, chapter_number: int) -> str:
        """加载润色稿"""
        filepath = os.path.join(self.refine_dir, f"第{chapter_number}章.txt")
        try:
            with open(filepath, "r", encoding="utf-8") as f:
                return f.read()
        except FileNotFoundError:
            return ""

    def delete_refine_chapter(self, chapter_number: int) -> bool:
        """删除润色稿文件"""
        filepath = os.path.join(self.refine_dir, f"第{chapter_number}章.txt")
        existed = os.path.isfile(filepath)
        for target in (filepath, f"{filepath}.lastgood"):
            if os.path.isfile(target):
                os.remove(target)
        return existed
    
    def get_recent_final_chapters(
        self,
        current_chapter: int,
        count: int = 2,
        state_manager: Optional[Any] = None,
    ) -> List[Dict[str, Any]]:
        """获取最近几章定稿正文（不含当前章，按章节号从小到大排列）。"""
        recent_chapters: List[Dict[str, Any]] = []
        start_chapter = max(1, current_chapter - count)

        for i in range(start_chapter, current_chapter):
            content = self.load_chapter_content(i)
            if content:
                row: Dict[str, Any] = {"章节号": f"第{i}章", "内容": content}
                if state_manager is not None and hasattr(
                    state_manager, "get_chapter_outline"
                ):
                    ol = state_manager.get_chapter_outline(i) or {}
                    cname = str(ol.get("章节名称", "") or "").strip()
                    if cname:
                        row["章节名称"] = cname
                recent_chapters.append(row)

        return recent_chapters

    def chapter_metadata_path(self, chapter_number: int) -> str:
        return os.path.join(self.finals_dir, f"第{chapter_number}章_metadata.json")

    def load_chapter_metadata(self, chapter_number: int) -> Optional[Dict[str, Any]]:
        """读取章节元数据；文件不存在时返回 None。"""
        filepath = self.chapter_metadata_path(chapter_number)
        if not os.path.isfile(filepath):
            return None
        try:
            return read_json_with_recovery(filepath, {}, expected_type=dict) or None
        except Exception:
            return None

    def save_chapter_metadata(self, chapter_number: int, metadata: Dict[str, Any]):
        """保存章节元数据"""
        filepath = self.chapter_metadata_path(chapter_number)
        os.makedirs(os.path.dirname(filepath), exist_ok=True)
        atomic_write_json(filepath, metadata)
    
    def create_backup(self, source_file: str, backup_type: str = "auto"):
        """创建文件备份"""
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        filename = os.path.basename(source_file)
        name, ext = os.path.splitext(filename)
        backup_path = os.path.join(self.backups_dir, f"{name}_{backup_type}_{timestamp}{ext}")
        shutil.copy2(source_file, backup_path)
        return backup_path
    
    def cleanup_old_backups(self, keep_days: int = 7):
        """清理旧备份文件"""
        cutoff_time = datetime.now().timestamp() - (keep_days * 24 * 3600)
        for filename in os.listdir(self.backups_dir):
            filepath = os.path.join(self.backups_dir, filename)
            if os.path.getmtime(filepath) < cutoff_time:
                os.remove(filepath)
    
    def ensure_directories(self):
        """确保目录存在"""
        for directory in [self.finals_dir, self.refine_dir, self.backups_dir, self.logs_dir]:
            os.makedirs(directory, exist_ok=True)
    
    def get_previous_chapters(self, chapter_number: int, count: int = 2) -> List[str]:
        """获取前几章正文内容摘要"""
        previous_chapters = []
        for i in range(max(1, chapter_number - count), chapter_number):
            content = self.load_chapter_content(i)
            if content:
                previous_chapters.append(f"第{i}章内容摘要：{content[:200]}...")
        return previous_chapters
