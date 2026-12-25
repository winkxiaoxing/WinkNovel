"""
伏笔账本管理器 - 独立管理伏笔的生命周期

三态与章节规划/状态更新中的「操作」对应关系：
- planted（埋下）：仅在待注入列表中提示，尚未成为当前主线矛盾。
- activated（激活）：悬念已上台、仍在展开，谜底未揭；注入列表不再重复提示该条。
- resolved（回收）：因果已兑现，从待办移除并归档。

「激活」≠「回收」：前者是矛盾正在被啃，后者是本线已结案。
"""

import json
import os
from datetime import datetime
from typing import Dict, Any, List, Optional
from utils.logger import setup_logger
from utils.atomic_io import atomic_write_json, read_json_with_recovery

# 伏笔状态常量
FS_PLANTED = "planted"       # 已埋下
FS_DORMANT = "dormant"       # 休眠（长期未激活）
FS_ACTIVATED = "activated"   # 激活中（正在展开）
FS_RESOLVED = "resolved"     # 已回收


class ForeshadowLedger:
    """伏笔账本 - 管理 _novelState/foreshadow_ledger.json"""

    def __init__(self, novel_state_dir: str):
        if not novel_state_dir:
            raise ValueError("ForeshadowLedger 需要明确的 novel_state_dir")
        self.ledger_path = os.path.join(novel_state_dir, "foreshadow_ledger.json")
        self.logger = setup_logger()
        self._ensure_ledger()

    def _ensure_ledger(self):
        if not os.path.exists(self.ledger_path):
            self._save({"foreshadows": [], "next_id": 1})

    def _load(self) -> Dict[str, Any]:
        return read_json_with_recovery(
            self.ledger_path,
            {"foreshadows": [], "next_id": 1},
            expected_type=dict,
        )

    def _save(self, data: Dict[str, Any]):
        atomic_write_json(self.ledger_path, data)

    def add_foreshadow(self, content: str, planted_chapter: int) -> Dict[str, Any]:
        """
        新增伏笔

        Args:
            content: 伏笔内容描述
            planted_chapter: 埋下的章节号

        Returns:
            新增的伏笔条目
        """
        data = self._load()
        fid = f"fs_{data['next_id']:03d}"
        entry = {
            "id": fid,
            "content": content,
            "planted_chapter": planted_chapter,
            "status": FS_PLANTED,
            "activated_chapter": None,
            "resolved_chapter": None,
            "resolved_description": None,
            "created_at": datetime.now().isoformat()
        }
        data["foreshadows"].append(entry)
        data["next_id"] += 1
        self._save(data)
        self.logger.info(f"新增伏笔 {fid}: {content[:30]}")
        return entry

    def activate_foreshadow(self, fid: str, chapter: int, description: str = "") -> bool:
        """激活伏笔（开始展开）"""
        data = self._load()
        for fs in data["foreshadows"]:
            if fs["id"] == fid:
                fs["status"] = FS_ACTIVATED
                fs["activated_chapter"] = chapter
                if description:
                    fs["activated_description"] = description
                self._save(data)
                self.logger.info(f"激活伏笔 {fid} 于第{chapter}章")
                return True
        return False

    def resolve_foreshadow(self, fid: str, chapter: int, description: str) -> bool:
        """回收伏笔"""
        data = self._load()
        for fs in data["foreshadows"]:
            if fs["id"] == fid:
                fs["status"] = FS_RESOLVED
                fs["resolved_chapter"] = chapter
                fs["resolved_description"] = description
                self._save(data)
                self.logger.info(f"回收伏笔 {fid} 于第{chapter}章: {description[:30]}")
                return True
        return False

    def set_dormant(self, fid: str) -> bool:
        """将伏笔标记为休眠"""
        data = self._load()
        for fs in data["foreshadows"]:
            if fs["id"] == fid and fs["status"] == FS_PLANTED:
                fs["status"] = FS_DORMANT
                self._save(data)
                return True
        return False

    def get_pending_foreshadows(self) -> List[Dict[str, Any]]:
        """获取所有未回收伏笔（planted + dormant + activated），用于注入当前流程上下文"""
        data = self._load()
        return [fs for fs in data["foreshadows"]
                if fs["status"] in (FS_PLANTED, FS_DORMANT, FS_ACTIVATED)]

    def get_all_foreshadows(self) -> List[Dict[str, Any]]:
        """获取所有伏笔"""
        return self._load()["foreshadows"]

    def get_foreshadow_by_id(self, fid: str) -> Optional[Dict[str, Any]]:
        data = self._load()
        for fs in data["foreshadows"]:
            if fs["id"] == fid:
                return fs
        return None

    @staticmethod
    def _normalize_text(text: str) -> str:
        return "".join(str(text or "").strip().split())

    def find_pending_by_content(self, content: str) -> Optional[Dict[str, Any]]:
        """按内容匹配未回收伏笔（优先 activated/planted，按埋下章倒序）"""
        target = self._normalize_text(content)
        if not target:
            return None
        pending = self.get_pending_foreshadows()
        if not pending:
            return None
        priority = {FS_ACTIVATED: 2, FS_PLANTED: 1, FS_DORMANT: 0}
        pending.sort(key=lambda x: (priority.get(x.get("status", ""), -1), x.get("planted_chapter", 0)), reverse=True)
        for fs in pending:
            if target in self._normalize_text(fs.get("content", "")):
                return fs
        return None

    def activate_by_ref(self, chapter: int, fid: str = "", content: str = "", description: str = "") -> bool:
        """按 id 或内容激活伏笔"""
        if fid:
            return self.activate_foreshadow(fid, chapter, description)
        matched = self.find_pending_by_content(content)
        if not matched:
            return False
        return self.activate_foreshadow(matched["id"], chapter, description)

    def resolve_by_ref(self, chapter: int, description: str, fid: str = "", content: str = "") -> bool:
        """按 id 或内容回收伏笔"""
        if fid:
            return self.resolve_foreshadow(fid, chapter, description)
        matched = self.find_pending_by_content(content)
        if not matched:
            return False
        return self.resolve_foreshadow(matched["id"], chapter, description)

    def format_pending_for_context(self, current_chapter: int = 0,
                                   dormant_window: int = 30,
                                   max_count: int = 10) -> str:
        """
        将未回收伏笔格式化为上下文字符串（注入当前流程上下文）。
        - planted 状态超过 dormant_window 章未激活，自动转为 dormant（不注入）
        - 注入数量上限 max_count（含 planted + activated，总计不超过上限）
        - 注入优先级：activated > planted（按最近活跃时间/埋下章节倒序）
        """
        data = self._load()
        changed = False

        # 自动将长期未激活的 planted 转为 dormant
        if current_chapter > 0:
            for fs in data["foreshadows"]:
                if fs["status"] == FS_PLANTED:
                    age = current_chapter - fs["planted_chapter"]
                    if age >= dormant_window:
                        fs["status"] = FS_DORMANT
                        changed = True
                        self.logger.info(f"伏笔 {fs['id']} 自动转为休眠（埋下{age}章未激活）")

        if changed:
            self._save(data)

        # 分层注入：activated（已展开未回收）+ planted（待展开），dormant 不注入
        activated_fs = [fs for fs in data["foreshadows"] if fs["status"] == FS_ACTIVATED]
        planted_fs = [fs for fs in data["foreshadows"] if fs["status"] == FS_PLANTED]

        # activated：优先按激活章节倒序，其次按埋下章节倒序
        activated_fs.sort(key=lambda f: (-(f.get("activated_chapter") or 0), -f.get("planted_chapter", 0)))
        # planted：按埋下章节倒序
        planted_fs.sort(key=lambda f: -f.get("planted_chapter", 0))

        # 总量上限：先保留 activated，再补 planted
        if max_count < 0:
            max_count = 0
        keep_activated = activated_fs[:max_count]
        remain = max(0, max_count - len(keep_activated))
        keep_planted = planted_fs[:remain]

        dropped = (len(activated_fs) - len(keep_activated)) + (len(planted_fs) - len(keep_planted))
        if dropped > 0:
            self.logger.info(
                f"伏笔上下文截断：总上限{max_count}条，保留已展开{len(keep_activated)}条 + 待展开{len(keep_planted)}条，丢弃{dropped}条低优先级伏笔")

        if not keep_activated and not keep_planted:
            return ""

        lines = [f"【未回收伏笔列表】（注入总上限{max_count}条：已展开优先，休眠不注入）"]
        if keep_activated:
            lines.append(f"【已展开未回收】（{len(keep_activated)}条）")
            for fs in keep_activated:
                act_ch = fs.get("activated_chapter") or "?"
                lines.append(f"- [{fs['id']}][已展开] 第{fs['planted_chapter']}章埋下，第{act_ch}章激活：{fs['content']}")
        if keep_planted:
            lines.append(f"【待展开】（{len(keep_planted)}条）")
            for fs in keep_planted:
                lines.append(f"- [{fs['id']}][待展开] 第{fs['planted_chapter']}章埋下：{fs['content']}")
        return "\n".join(lines)
