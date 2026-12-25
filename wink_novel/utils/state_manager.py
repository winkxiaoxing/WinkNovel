"""
世界状态管理器
"""

import json
import os
import re
from datetime import datetime
from typing import Dict, Any, Optional, Tuple, List

from utils.validator import normalize_outline
from utils.atomic_io import atomic_write_json, atomic_write_text, read_json_with_recovery


class StateManager:
    """世界状态管理器 - 拆分为三个独立文件"""
    
    def __init__(self, state_file: str = None):
        if state_file is None:
            from utils.paths import get_writable_config
            state_dir = os.path.dirname(get_writable_config("config/word_state.json"))
        else:
            # state_file 可能是旧的 world_state.json 路径，也可能是 _novelState 目录
            # 统一处理：如果是文件路径，取其目录；如果是目录，直接用
            if os.path.isfile(state_file):
                state_dir = os.path.dirname(state_file)
            else:
                state_dir = state_file
        
        self.state_dir = state_dir
        self.outline_file = os.path.join(state_dir, "outline.json")
        self.chapter_outlines_file = os.path.join(state_dir, "chapter_outlines.json")
        self.current_plot_file = os.path.join(state_dir, "current_plot.json")
        self.state_trace_file = os.path.join(state_dir, "state_traces.json")
        self.logic_reviews_file = os.path.join(state_dir, "logic_reviews.json")
        
        # 兼容旧代码：保留 state_file 属性，指向 outline.json
        self.state_file = self.outline_file
        
        self.backup_dir = os.path.join(os.path.dirname(state_dir), "data", "backups")
        self.ensure_directories()
    
    def load_world_state(self) -> Dict[str, Any]:
        """加载完整世界状态（合并三个文件）"""
        outline = normalize_outline(self._load_json(self.outline_file, self._empty_outline()))
        chapter_outlines = self._load_json(self.chapter_outlines_file, [])
        current_plot = self._load_json(self.current_plot_file, self._empty_current_plot())
        block_file = os.path.join(self.state_dir, "block_outlines.json")
        block_outlines = self._load_json(block_file, {})

        return {
            "大纲": outline,
            "细纲": chapter_outlines,
            "当前剧情": current_plot,
            "块纲": block_outlines,
        }

    def load_state_traces(self) -> list:
        """加载状态追踪账本"""
        return self._load_json(self.state_trace_file, [])

    def append_state_trace(self, trace_entry: Dict[str, Any], keep: int = 300):
        """追加一条按章状态追踪记录"""
        traces = self._load_json(self.state_trace_file, [])
        traces = [t for t in traces if t.get("chapter") != trace_entry.get("chapter")]
        traces.append(trace_entry)
        traces.sort(key=lambda x: x.get("chapter", 0))
        if keep and len(traces) > keep:
            traces = traces[-keep:]
        self._save_json(self.state_trace_file, traces)

    def get_state_trace_by_chapter(self, chapter_number: int) -> Optional[Dict[str, Any]]:
        """获取指定章节的追踪记录。"""
        num = int(chapter_number)
        for t in self.load_state_traces():
            if not isinstance(t, dict):
                continue
            try:
                if int(t.get("chapter") or 0) == num:
                    return t
            except (TypeError, ValueError):
                continue
        return None

    def patch_state_trace(
        self,
        chapter_number: int,
        suggestions: List[Dict[str, Any]],
        *,
        keep: int = 300,
    ) -> Dict[str, Any]:
        """将 trace_suggestions 合并进指定章追踪记录（局部补录，不重跑 state_update）。"""
        from utils.trace_patch_helpers import apply_trace_suggestions

        num = int(chapter_number)
        if num < 1:
            raise ValueError("chapter_number 无效")
        traces = self._load_json(self.state_trace_file, [])
        idx = None
        existing = None
        for i, t in enumerate(traces):
            if not isinstance(t, dict):
                continue
            try:
                if int(t.get("chapter") or 0) == num:
                    idx = i
                    existing = t
                    break
            except (TypeError, ValueError):
                continue
        if existing is None:
            raise ValueError(f"第{num}章暂无状态追踪记录，无法补录")
        patched, errors = apply_trace_suggestions(existing, suggestions or [])
        if errors and not suggestions:
            raise ValueError("trace_suggestions 为空")
        if idx is not None:
            traces[idx] = patched
        traces.sort(key=lambda x: x.get("chapter", 0))
        if keep and len(traces) > keep:
            traces = traces[-keep:]
        self._save_json(self.state_trace_file, traces)
        return {"trace": patched, "errors": errors, "applied_count": len(suggestions or []) - len(errors)}

    def get_recent_state_traces(self, current_chapter: int, count: int = 3) -> list:
        """获取当前章节之前最近若干条状态追踪"""
        return self.get_state_traces_before_chapter(current_chapter, count=count)

    def get_state_traces_before_chapter(self, before_chapter: int, count: int = 3) -> list:
        """获取指定章节号之前最近若干条状态追踪（before_chapter 本身不含）。"""
        traces = self._load_json(self.state_trace_file, [])
        try:
            bound = int(before_chapter)
        except (TypeError, ValueError):
            bound = 0
        filtered = [
            t for t in traces
            if isinstance(t, dict) and int(t.get("chapter", 0) or 0) < bound
        ]
        cap = int(count) if count else 0
        return filtered[-cap:] if cap else filtered

    def get_slim_state_traces(self, current_chapter: int, count: int = 10) -> list:
        """
        获取精简版状态追踪，专为块纲生成设计。
        每章只保留最核心的信息，适合注入 10 章左右而不撑爆上下文。

        必须与 `agent_injection_io._render_recent_traces_slim` 契约一致：
        每条含 `chapter`、`chapter_title`、可选 `chapter_synopsis`、`trace_summary.遗留钩子`。
        """
        traces = self._load_json(self.state_trace_file, [])

        def _chap_num(t: Dict[str, Any]) -> int:
            c = t.get("chapter")
            try:
                return int(c) if c is not None else 0
            except (TypeError, ValueError):
                return 0

        filtered = [t for t in traces if isinstance(t, dict) and _chap_num(t) < int(current_chapter)]
        recent = filtered[-count:]

        slim: List[Dict[str, Any]] = []
        for t in recent:
            if not isinstance(t, dict):
                continue
            chap = t.get("chapter")
            try:
                chap_int = int(chap) if chap is not None else 0
            except (TypeError, ValueError):
                chap_int = 0
            if chap_int <= 0:
                continue
            title = str(t.get("chapter_title", "") or "").strip()
            if not title:
                title = f"第{chap_int}章"

            ts = t.get("trace_summary", {}) if isinstance(t.get("trace_summary"), dict) else {}
            cp = t.get("current_plot", {}) if isinstance(t.get("current_plot"), dict) else {}
            synopsis = str(
                t.get("chapter_synopsis", "")
                or ts.get("本章情节", "")
                or cp.get("本章情节", "")
                or ""
            ).strip()

            hooks = ts.get("遗留钩子", [])
            if not isinstance(hooks, list):
                hooks = []
            hooks = [str(h).strip() for h in hooks if str(h).strip()]
            if not hooks:
                opening_refs = t.get("opening_reference", []) or []
                if isinstance(opening_refs, list):
                    hooks = [str(x).strip() for x in opening_refs if str(x).strip()]

            slim_entry: Dict[str, Any] = {
                "chapter": chap_int,
                "chapter_title": title,
                "trace_summary": {
                    "遗留钩子": hooks,
                },
            }
            if synopsis:
                slim_entry["chapter_synopsis"] = synopsis
            slim.append(slim_entry)

        return slim
    
    def _load_json(self, filepath: str, default: Any) -> Any:
        """加载单个 JSON 文件"""
        return read_json_with_recovery(filepath, default)
    
    def _save_json(self, filepath: str, data: Any):
        """保存单个 JSON 文件"""
        atomic_write_json(filepath, data)
    
    def save_world_state(self, state: Dict[str, Any]) -> bool:
        """保存完整世界状态（拆分到三个文件）"""
        self.create_backup()

        self._save_json(
            self.outline_file,
            normalize_outline(state.get("大纲", self._empty_outline())),
        )
        self._save_json(self.chapter_outlines_file, state.get("细纲", []))
        self._save_json(self.current_plot_file, state.get("当前剧情", self._empty_current_plot()))

        return True
    
    def update_outline(self, outline_data: Dict[str, Any]):
        """更新大纲部分"""
        self._save_json(self.outline_file, normalize_outline(outline_data))
    
    def update_polish(self, polish_data: Dict[str, Any]):
        """更新润色需求（存到当前剧情中）"""
        current_plot = self._load_json(self.current_plot_file, self._empty_current_plot())
        current_plot["润色需求"] = polish_data
        self._save_json(self.current_plot_file, current_plot)
    
    def add_chapter_outline(self, chapter_number: int, outline: Dict[str, Any]):
        """添加或覆盖章节细纲（同章节号只保留最新一条，避免重生成时重复条目）"""
        chapter_outlines = self._load_json(self.chapter_outlines_file, [])
        key = f"第{chapter_number}章"
        chapter_outlines = [c for c in chapter_outlines if key not in c]
        chapter_outlines.append({key: outline})
        self._save_json(self.chapter_outlines_file, chapter_outlines)
    
    def get_chapter_outline(self, chapter_number: int) -> Optional[Dict[str, Any]]:
        """获取指定章节的细纲"""
        chapter_outlines = self._load_json(self.chapter_outlines_file, [])
        for chapter_data in chapter_outlines:
            if f"第{chapter_number}章" in chapter_data:
                return chapter_data[f"第{chapter_number}章"]
        return None

    def merge_chapter_title_from_writer(self, chapter_number: int, chapter_name: str) -> None:
        """
        将 WriterAgent 返回的「章节名称」写入 chapter_outlines（与既有该章细纲合并，不整章覆盖）。
        供前端 getWorldState().细纲 与状态追踪 chapter_title 使用。
        """
        name = (chapter_name or "").strip()
        if not name:
            return
        key = f"第{chapter_number}章"
        chapter_outlines = self._load_json(self.chapter_outlines_file, [])
        replaced = False
        new_list = []
        for c in chapter_outlines:
            if key in c:
                od = dict(c[key]) if isinstance(c[key], dict) else {}
                od["章节名称"] = name
                new_list.append({key: od})
                replaced = True
            else:
                new_list.append(c)
        if not replaced:
            new_list.append({key: {"章节名称": name}})
        self._save_json(self.chapter_outlines_file, new_list)
    
    def get_draft_chapter(self, chapter_number: int, file_manager) -> str:
        """获取指定章节正文（与 get_chapter 相同，保留兼容）。"""
        return file_manager.load_final_chapter(chapter_number)

    def get_chapter(self, chapter_number: int, file_manager) -> str:
        """获取指定章节正文内容"""
        # from utils.file_manager import FileManager
        return file_manager.load_final_chapter(chapter_number)
    
    def get_recent_chapters(self, current_chapter: int, count: int = 2) -> list:
        """获取最近几章正文内容"""
        from utils.file_manager import FileManager
        file_manager = FileManager()
        
        recent_chapters = []
        start_chapter = max(1, current_chapter - count + 1)
        
        for i in range(start_chapter, current_chapter + 1):
            content = file_manager.load_final_chapter(i)
            if content:
                recent_chapters.append({
                    "章节号": f"第{i}章",
                    "内容": content
                })
        
        return recent_chapters
    
    def get_recent_chapter_outlines(self, current_chapter: int, count: int = 3) -> list:
        """获取最近几章的细纲"""
        chapter_outlines = self._load_json(self.chapter_outlines_file, [])
        recent_outlines = []
        
        start_chapter = max(1, current_chapter - count + 1)
        for i in range(start_chapter, current_chapter + 1):
            for chapter_data in chapter_outlines:
                if f"第{i}章" in chapter_data:
                    recent_outlines.append(chapter_data)
                    break
        
        return recent_outlines
    
    def create_backup(self):
        """创建状态备份（备份三个文件）"""
        os.makedirs(self.backup_dir, exist_ok=True)
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        
        block_file = os.path.join(self.state_dir, "block_outlines.json")
        backup_pairs: List[tuple] = [
            (self.outline_file, "outline"),
            (self.chapter_outlines_file, "chapter_outlines"),
            (self.current_plot_file, "current_plot"),
            (self.state_trace_file, "state_traces"),
        ]
        if os.path.exists(block_file):
            backup_pairs.append((block_file, "block_outlines"))
        for src_file, name in backup_pairs:
            if os.path.exists(src_file):
                backup_file = os.path.join(self.backup_dir, f"{name}_backup_{timestamp}.json")
                with open(src_file, 'r', encoding='utf-8') as src:
                    atomic_write_text(backup_file, src.read())
    
    def _empty_outline(self) -> Dict[str, Any]:
        """空大纲结构（与前端 EMPTY_OUTLINE 对齐）"""
        return {
            "小说信息": {"书名": "", "类型": "", "主题": "", "总章节数": 0},
            "叙事骨架": {"结构模型": "", "读者欲望入口": [], "选型依据": ""},
            "全书故事": "",
            "完美结局画面": "",
            "世界背景": {
                "世界运行规则": "",
                "核心矛盾来源": "",
                "硬限制与代价": "",
                "认知层级": "",
            },
            "金手指设置": {
                "名称": "",
                "作用": "",
                "使用限制": "",
            },
            "力量体系": [],
            "核心人物": {"主角": {}, "核心配角": []},
            "感情线": {"类型": "无", "主要感情对象": []},
            "卷结构": {},
        }
    
    def _empty_current_plot(self) -> Dict[str, Any]:
        """空当前剧情结构（只保留轻量字段，实体状态由 entity_cards 维护）"""
        return {
            "当前章节": "",
            "当前地点": "",
            "活跃剧情弧": [],
            "故事走向": ""
        }

    def update_current_plot(self, plot_data: Dict[str, Any]): 
        """更新当前剧情（包含活跃剧情弧管理）"""
        current = self._load_json(self.current_plot_file, self._empty_current_plot())
        for key in ("当前章节", "当前地点", "活跃剧情弧", "故事走向"):
            if key in plot_data:
                current[key] = plot_data[key]
        self._save_json(self.current_plot_file, current)

    # ── 块纲存取（多版本：按卷名 + 段落区间存键，避免同卷后续块覆盖前序块） ──

    @staticmethod
    def _sanitize_vol_name(vol_name: str) -> str:
        s = (vol_name or "").strip() or "未命名卷"
        s = re.sub(r"[/\\|:：]+", "·", s)
        s = re.sub(r"\s+", " ", s).strip()
        return s[:100] if len(s) > 100 else s

    @staticmethod
    def parse_block_chapter_range(
            outline: Optional[Dict[str, Any]], storage_key: str
    ) -> Optional[Tuple[int, int]]:
        """
        解析块纲覆盖的章节闭区间。优先 outline['段落']，否则用存储键中的「第A-B章」。
        """
        if outline and isinstance(outline, dict):
            para = str(outline.get("段落") or "").strip()
            m = re.search(r"第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章", para)
            if m:
                a, b = int(m.group(1)), int(m.group(2))
                return (a, b) if b >= a else (a, a)
            m1 = re.search(r"第\s*(\d+)\s*章", para)
            if m1:
                n = int(m1.group(1))
                return n, n
        sk = str(storage_key or "")
        m2 = re.search(r"第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章", sk)
        if m2:
            a, b = int(m2.group(1)), int(m2.group(2))
            return (a, b) if b >= a else (a, a)
        return None

    def compute_block_storage_key(
            self,
            block_outline: Dict[str, Any],
            vol_name: str = "",
            legacy_hint_key: str = "",
            anchor_chapter: int = 0,
    ) -> str:
        """生成稳定存储键：「卷名|第起-迄章」。段落缺失时尝试 legacy_hint（多为卷对应章节）。"""
        safe_vol = self._sanitize_vol_name(vol_name)
        outline = block_outline or {}
        para = str(outline.get("段落") or "").strip()
        for text in (para, str(legacy_hint_key or "")):
            m = re.search(r"第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章", text)
            if m:
                return f"{safe_vol}|第{m.group(1)}-{m.group(2)}章"
        m1 = re.search(r"第\s*(\d+)\s*章", para)
        if m1:
            n = m1.group(1)
            return f"{safe_vol}|第{n}-{n}章"
        if anchor_chapter:
            return f"{safe_vol}|待标注段落·anchor第{anchor_chapter}章"
        return f"{safe_vol}|块纲"

    def save_block_outline(
            self,
            block_outline: Dict[str, Any],
            *,
            vol_name: str = "",
            legacy_hint_key: str = "",
            anchor_chapter: int = 0,
            storage_key_override: str = "",
    ):
        """
        保存一块落地块纲（新增或覆盖「同卷同段落」条目，不删除其它段落块）。
        legacy_hint_key：通常为卷结构「对应章节」，仅在模型未返回段落时兜底解析区间。
        storage_key_override：显式指定存储键（单章更新合并到整块时使用）。
        """
        block_file = os.path.join(self.state_dir, "block_outlines.json")
        data = self._load_json(block_file, {})
        key = str(storage_key_override or "").strip()
        if not key:
            key = self.compute_block_storage_key(
                block_outline, vol_name=vol_name, legacy_hint_key=legacy_hint_key,
                anchor_chapter=anchor_chapter,
            )
        data[key] = block_outline
        self._save_json(block_file, data)
        return key

    def get_block_outline(self, block_key: str) -> Optional[Dict[str, Any]]:
        """按精确存储键获取块纲"""
        block_file = os.path.join(self.state_dir, "block_outlines.json")
        data = self._load_json(block_file, {})
        return data.get(block_key)

    def get_block_outline_for_chapter(self, chapter_number: int) -> Optional[Dict[str, Any]]:
        """
        根据章节号选取当前应使用的块纲。
        在有多条候选时：优先覆盖区间最窄者（更具体），若仍并列则取起点更大者（更靠后的块）。
        """
        block_file = os.path.join(self.state_dir, "block_outlines.json")
        data = self._load_json(block_file, {})
        candidates: List[Tuple[int, int, int, Dict[str, Any]]] = []
        for key, outline in data.items():
            r = self.parse_block_chapter_range(
                outline if isinstance(outline, dict) else None, key
            )
            if not r:
                continue
            start, end = r
            if start <= chapter_number <= end:
                span = end - start
                candidates.append((span, start, -start, outline))
        if not candidates:
            return None
        candidates.sort(key=lambda x: (x[0], x[2]))
        return candidates[0][3]

    @staticmethod
    def _chapter_num_from_outline_card(chno: Any) -> Optional[int]:
        m = re.search(r"第\s*(\d+)\s*章", str(chno or ""))
        return int(m.group(1)) if m else None

    def get_block_outline_foreword_chapter_summaries(
            self, before_chapter: int, count: int = 10
    ) -> List[Dict[str, str]]:
        """
        从 block_outlines.json 各块「章节列表」中，取严格早于 before_chapter 的连续至多 count 章，
        每章仅保留：章节号、本章剧情、主角修为变化、章末钩子（用于块纲 Agent「前文列表」注入）。
        无对应条目的章号不会占位输出。
        """
        try:
            before = int(before_chapter)
        except (TypeError, ValueError):
            before = 1
        count = max(1, min(int(count), 200))
        if before <= 1:
            return []
        lo = max(1, before - count)
        block_file = os.path.join(self.state_dir, "block_outlines.json")
        data = self._load_json(block_file, {})
        by_n: Dict[int, Dict[str, str]] = {}
        for outline in data.values():
            if not isinstance(outline, dict):
                continue
            chs = outline.get("章节列表")
            if not isinstance(chs, list):
                continue
            for ch in chs:
                if not isinstance(ch, dict):
                    continue
                idx = self._chapter_num_from_outline_card(ch.get("章节号", ""))
                if idx is None:
                    continue
                if idx in by_n:
                    continue
                by_n[idx] = {
                    "章节号": str(ch.get("章节号", "") or "").strip() or f"第{idx}章",
                    "本章剧情": str(ch.get("本章剧情", "") or "").strip(),
                    "主角修为变化": str(ch.get("主角修为变化", "") or "").strip(),
                    "章末钩子": str(ch.get("章末钩子", "") or "").strip(),
                }
        out: List[Dict[str, str]] = []
        for n in range(lo, before):
            row = by_n.get(n)
            if row:
                out.append(dict(row))
        return out

    # ─────────────────────────────────────────────────────────────────────────

    def save_next_chapter_ref(self, ref_data: Dict[str, Any]):
        """保存本章开篇参考（StateUpdateAgent 输出，供下一章细纲生成使用）"""
        ref_file = os.path.join(self.state_dir, "next_chapter_ref.json")
        self._save_json(ref_file, ref_data or {})

    def load_next_chapter_ref(self) -> Dict[str, Any]:
        """加载本章开篇参考"""
        ref_file = os.path.join(self.state_dir, "next_chapter_ref.json")
        return self._load_json(ref_file, {})

    def _empty_logic_reviews(self) -> Dict[str, Any]:
        return {"by_chapter": {}}

    def save_chapter_logic_review(
            self, chapter_number: int, check_result: Dict[str, Any]) -> None:
        """持久化 LogicCheckAgent 最后一次输出（含问题列表），供前端侧栏展示。"""
        data = self._load_json(self.logic_reviews_file, self._empty_logic_reviews())
        by_ch = data.setdefault("by_chapter", {})
        key = str(int(chapter_number))
        issues = check_result.get("问题列表")
        if not isinstance(issues, list):
            issues = []
        user_status: Dict[str, str] = {
            str(i): "open" for i in range(len(issues))
        }
        entry = {
            "updated_at": datetime.now().isoformat(),
            "verdict": str(check_result.get("verdict", "") or ""),
            "修复策略": str(check_result.get("修复策略", "") or ""),
            "重写原因": str(check_result.get("重写原因", "") or ""),
            "量化指标": check_result.get("量化指标")
            if isinstance(check_result.get("量化指标"), dict) else {},
            "问题列表": issues,
            "issue_user_status": user_status,
        }
        by_ch[key] = entry
        self._save_json(self.logic_reviews_file, data)

    def get_chapter_logic_review(self, chapter_number: int) -> Optional[Dict[str, Any]]:
        data = self._load_json(self.logic_reviews_file, self._empty_logic_reviews())
        return (data.get("by_chapter") or {}).get(str(int(chapter_number)))

    def patch_logic_issue_user_status(
            self, chapter_number: int, issue_index: int, status: str) -> bool:
        allowed = {"open", "resolved", "false_positive"}
        if status not in allowed:
            return False
        data = self._load_json(self.logic_reviews_file, self._empty_logic_reviews())
        by_ch = data.get("by_chapter") or {}
        key = str(int(chapter_number))
        entry = by_ch.get(key)
        if not entry or not isinstance(entry, dict):
            return False
        issues = entry.get("问题列表") or []
        if issue_index < 0 or issue_index >= len(issues):
            return False
        st = entry.setdefault("issue_user_status", {})
        st[str(issue_index)] = status
        self._save_json(self.logic_reviews_file, data)
        return True
    
    def create_empty_state(self) -> Dict[str, Any]:
        """创建空的世界状态"""
        return {
            "大纲": self._empty_outline(),
            "细纲": [],
            "当前剧情": self._empty_current_plot()
        }

    def ensure_directories(self):
        """确保目录存在"""
        os.makedirs(self.state_dir, exist_ok=True)
        os.makedirs(self.backup_dir, exist_ok=True)
