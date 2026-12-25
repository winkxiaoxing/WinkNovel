"""工作流运行历史存储。"""

from __future__ import annotations

import json
import math
import os
import re
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend.novel_manager import WORKSPACE_ROOT
from backend.workflow_meta_store import atomic_write_json

_SAFE_RUN_ID = re.compile(r"^[a-zA-Z0-9_-]{1,96}$")
# 运行历史主要为回看/续跑/排障；产品界面非常驻，默认只保留最近 50 份。
_MAX_RUNS = 50
_PROCESS_ID = f"proc_{uuid.uuid4().hex}"


def _runs_dir() -> str:
    path = os.path.join(WORKSPACE_ROOT, "workflow_runs")
    os.makedirs(path, exist_ok=True)
    return path


def _sanitize_json_value(value: Any) -> Any:
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return None
        return value
    if isinstance(value, dict):
        return {str(k): _sanitize_json_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_sanitize_json_value(v) for v in value]
    if isinstance(value, tuple):
        return [_sanitize_json_value(v) for v in value]
    return value


def _safe_run_id(run_id: str) -> str:
    rid = str(run_id or "").strip()
    if not rid or not _SAFE_RUN_ID.match(rid):
        raise ValueError("run_id 非法")
    return rid


@dataclass
class RunRecord:
    run_id: str
    workflow_id: str
    workflow_name: str
    novel_name: str
    chapter_number: Optional[int]
    content_type: str
    started_at: str
    finished_at: str
    status: str
    events: List[Dict[str, Any]]
    final_output: str
    document_slots: List[Dict[str, Any]]
    workflow_snapshot: Dict[str, Any] = field(default_factory=dict)
    run_kind: str = "normal"
    schema_version: int = 3
    workflow_revision: int = 0
    parent_run_id: str = ""
    attempt: int = 1
    checkpoint_revision: int = 0
    last_completed_node_id: str = ""
    failed_node_id: str = ""
    resumable: bool = False
    resume_reason: str = ""
    error_code: str = ""
    node_states: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    active_node_id: str = ""
    resume_node_id: str = ""
    run_inputs: Dict[str, Any] = field(default_factory=dict)
    context_state: Dict[str, Any] = field(default_factory=dict)
    process_id: str = ""

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "RunRecord":
        return cls(
            run_id=str(data.get("run_id") or ""),
            workflow_id=str(data.get("workflow_id") or ""),
            workflow_name=str(data.get("workflow_name") or ""),
            novel_name=str(data.get("novel_name") or ""),
            chapter_number=data.get("chapter_number") if data.get("chapter_number") is not None else None,
            content_type=str(data.get("content_type") or "novel_chapter"),
            started_at=str(data.get("started_at") or ""),
            finished_at=str(data.get("finished_at") or ""),
            status=str(data.get("status") or ""),
            events=list(data.get("events") or []),
            final_output=str(data.get("final_output") or ""),
            document_slots=list(data.get("document_slots") or []),
            workflow_snapshot=dict(data.get("workflow_snapshot") or {}),
            run_kind=str(data.get("run_kind") or "normal"),
            schema_version=max(1, int(data.get("schema_version") or 1)),
            workflow_revision=int(data.get("workflow_revision") or 0),
            parent_run_id=str(data.get("parent_run_id") or ""),
            attempt=max(1, int(data.get("attempt") or 1)),
            checkpoint_revision=max(0, int(data.get("checkpoint_revision") or 0)),
            last_completed_node_id=str(data.get("last_completed_node_id") or ""),
            failed_node_id=str(data.get("failed_node_id") or ""),
            resumable=bool(data.get("resumable")),
            resume_reason=str(data.get("resume_reason") or ""),
            error_code=str(data.get("error_code") or ""),
            node_states=dict(data.get("node_states") or {}),
            active_node_id=str(data.get("active_node_id") or ""),
            resume_node_id=str(data.get("resume_node_id") or ""),
            run_inputs=dict(data.get("run_inputs") or {}),
            context_state=(
                dict(data.get("context_state") or {})
                if isinstance(data.get("context_state"), dict)
                else {}
            ),
            process_id=str(data.get("process_id") or ""),
        )

    def to_dict(self) -> Dict[str, Any]:
        return _sanitize_json_value(asdict(self))


class RunHistoryStore:
    def __init__(self, root: Optional[str] = None, max_runs: int = _MAX_RUNS) -> None:
        self.root = root or _runs_dir()
        self.max_runs = max(1, int(max_runs or _MAX_RUNS))
        os.makedirs(self.root, exist_ok=True)

    def save(self, record: RunRecord) -> None:
        data = record.to_dict()
        _safe_run_id(data.get("run_id") or "")
        atomic_write_json(os.path.join(self.root, f"{data['run_id']}.json"), data)
        # 运行中每个节点都会保存检查点。若每次都扫描全部历史 JSON，
        # 节点越多写盘越慢；只在一次运行落定时执行保留策略。
        if record.status != "running":
            self._cleanup()

    def load(self, run_id: str) -> Optional[RunRecord]:
        path = os.path.join(self.root, f"{_safe_run_id(run_id)}.json")
        if not os.path.isfile(path):
            return None
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            record = RunRecord.from_dict(data if isinstance(data, dict) else {})
            if record.status == "running" and record.process_id != _PROCESS_ID:
                record.status = "interrupted"
                safe_types = {
                    "start", "chapter_plan", "recent_chapters", "world_state", "user_hint",
                    "scene_context", "transform_agent", "judge_agent", "character_agent", "editor_agent",
                    "write", "refine", "logic_check", "condition", "loop", "gate", "end", "snippet",
                }
                node_rows = list((record.workflow_snapshot or {}).get("nodes") or [])
                nodes = {
                    str(node.get("id") or ""): node
                    for node in node_rows
                    if isinstance(node, dict) and node.get("id")
                }
                # 新版检查点直接记录执行中的节点，不再从 JSON 节点数组顺序猜测。
                target_id = str(record.active_node_id or record.resume_node_id or "")
                # 兼容第三轮以前没有执行游标的旧记录；只取紧邻节点，绝不跨过
                # 副作用节点寻找更后面的“安全节点”。新版记录不会进入此分支。
                if not target_id and record.last_completed_node_id:
                    old_ids = [str(node.get("id") or "") for node in node_rows if isinstance(node, dict)]
                    if record.last_completed_node_id in old_ids:
                        next_index = old_ids.index(record.last_completed_node_id) + 1
                        if next_index < len(old_ids):
                            target_id = old_ids[next_index]
                target = nodes.get(target_id)
                if target and str(target.get("type") or "") in safe_types:
                    record.failed_node_id = target_id
                    record.resume_node_id = target_id
                    record.resumable = True
                    record.resume_reason = "服务异常中断；可从保存的当前节点继续，已完成输出会复用"
                else:
                    record.resumable = False
                    record.resume_reason = "服务异常中断，但检查点缺少安全的当前节点，不能自动续跑"
                # 将异常归类结果落盘，避免每次读取重复推断且便于售后诊断。
                try:
                    atomic_write_json(path, record.to_dict())
                except Exception:
                    pass
            return record
        except Exception:
            return None

    def list(
        self,
        novel_name: Optional[str] = None,
        workflow_id: Optional[str] = None,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        limit: int = 200,
    ) -> List[Dict[str, Any]]:
        rows: List[Dict[str, Any]] = []
        for record in self._load_all():
            if novel_name and record.novel_name != novel_name:
                continue
            if workflow_id and record.workflow_id != workflow_id:
                continue
            stamp = record.finished_at or record.started_at
            if date_from and stamp < date_from:
                continue
            if date_to and stamp > date_to:
                continue
            rows.append(self._summary(record))
        rows.sort(key=lambda x: x.get("finished_at") or x.get("started_at") or "", reverse=True)
        return rows[: max(1, min(self.max_runs, int(limit or self.max_runs)))]

    def delete(self, run_id: str) -> bool:
        path = os.path.join(self.root, f"{_safe_run_id(run_id)}.json")
        if not os.path.isfile(path):
            return False
        os.remove(path)
        return True

    def newer_chapter_run(self, record: RunRecord) -> Optional[RunRecord]:
        """查找同一正文目标在该检查点之后产生的运行，防止旧断点覆盖新正文。"""
        baseline = str(record.started_at or record.finished_at or "")
        candidates = [
            item
            for item in self._load_all()
            if item.run_id != record.run_id
            and item.novel_name == record.novel_name
            and item.chapter_number == record.chapter_number
            and item.content_type == record.content_type
            and item.run_kind != "test"
            and str(item.started_at or item.finished_at or "") > baseline
        ]
        if not candidates:
            return None
        candidates.sort(
            key=lambda item: item.started_at or item.finished_at or "",
            reverse=True,
        )
        return candidates[0]

    def _load_all(self) -> List[RunRecord]:
        records: List[RunRecord] = []
        if not os.path.isdir(self.root):
            return records
        for fn in os.listdir(self.root):
            if not fn.endswith(".json"):
                continue
            rid = fn[:-5]
            try:
                record = self.load(rid)
            except Exception:
                record = None
            if record:
                records.append(record)
        return records

    def _cleanup(self) -> None:
        records = self._load_all()
        records.sort(key=lambda r: r.finished_at or r.started_at or "", reverse=True)
        for record in records[self.max_runs:]:
            try:
                os.remove(os.path.join(self.root, f"{record.run_id}.json"))
            except OSError:
                pass

    @staticmethod
    def _summary(record: RunRecord) -> Dict[str, Any]:
        return {
            "run_id": record.run_id,
            "workflow_id": record.workflow_id,
            "workflow_name": record.workflow_name,
            "novel_name": record.novel_name,
            "chapter_number": record.chapter_number,
            "content_type": record.content_type,
            "started_at": record.started_at,
            "finished_at": record.finished_at,
            "status": record.status,
            "final_output_preview": (record.final_output or "")[:200],
            "event_count": len(record.events or []),
            "slot_count": len(record.document_slots or []),
            "run_kind": record.run_kind,
            "parent_run_id": record.parent_run_id,
            "attempt": record.attempt,
            "checkpoint_revision": record.checkpoint_revision,
            "last_completed_node_id": record.last_completed_node_id,
            "failed_node_id": record.failed_node_id,
            "resumable": record.resumable,
            "resume_reason": record.resume_reason,
            "error_code": record.error_code,
            "active_node_id": record.active_node_id,
            "resume_node_id": record.resume_node_id,
        }


def new_run_id() -> str:
    return f"run_{uuid.uuid4().hex}"
