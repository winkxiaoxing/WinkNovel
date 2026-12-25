"""DocumentSlot 管理器：保存一次工作流运行中的节点输出。"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import hashlib
from typing import Dict, Iterable, List, Optional


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _word_count(content: str) -> int:
    text = str(content or "")
    if not text.strip():
        return 0
    ascii_words = 0
    in_word = False
    cjk_chars = 0
    for ch in text:
        if "\u4e00" <= ch <= "\u9fff":
            cjk_chars += 1
            in_word = False
        elif ch.isalnum():
            if not in_word:
                ascii_words += 1
                in_word = True
        else:
            in_word = False
    return cjk_chars + ascii_words


def _content_sha256(content: str) -> str:
    return hashlib.sha256(str(content or "").encode("utf-8")).hexdigest()


@dataclass
class DocumentSlot:
    slot_id: str
    node_id: str
    node_type: str
    node_label: str
    content: str
    created_at: str
    word_count: int
    content_sha256: str


class DocumentSlotManager:
    """运行内文档槽容器。

    同一节点重复写入时更新原 slot，避免重写循环产生同 node_id 的重复槽。
    """

    def __init__(self) -> None:
        self._slots: List[DocumentSlot] = []
        self._by_node_id: Dict[str, str] = {}

    def write(
        self,
        node_id: str,
        node_type: str,
        node_label: str,
        content: str,
    ) -> DocumentSlot:
        nid = str(node_id or "").strip()
        existing_slot_id = self._by_node_id.get(nid) if nid else None
        if existing_slot_id:
            return self.update(existing_slot_id, content)

        slot_id = f"slot_{len(self._slots) + 1}_{nid or node_type or 'node'}"
        slot = DocumentSlot(
            slot_id=slot_id,
            node_id=nid,
            node_type=str(node_type or "").strip(),
            node_label=str(node_label or node_type or nid or "节点输出"),
            content=str(content or ""),
            created_at=_now_iso(),
            word_count=_word_count(str(content or "")),
            content_sha256=_content_sha256(str(content or "")),
        )
        self._slots.append(slot)
        if nid:
            self._by_node_id[nid] = slot.slot_id
        return slot

    def read_all(self, slot_ids: Optional[Iterable[str] | str] = "all") -> List[DocumentSlot]:
        if slot_ids in (None, "all"):
            return list(self._slots)
        wanted = {str(s) for s in slot_ids or []}
        return [slot for slot in self._slots if slot.slot_id in wanted]

    def update(self, slot_id: str, content: str) -> DocumentSlot:
        sid = str(slot_id or "").strip()
        for slot in self._slots:
            if slot.slot_id == sid:
                slot.content = str(content or "")
                slot.word_count = _word_count(slot.content)
                slot.content_sha256 = _content_sha256(slot.content)
                return slot
        raise KeyError(f"DocumentSlot 不存在：{slot_id}")

    def to_dict_list(self) -> List[dict]:
        return [asdict(slot) for slot in self._slots]

    def load_dict_list(self, rows: Iterable[dict]) -> None:
        """恢复已持久化的节点输出；非法/重复行跳过，避免续跑污染。"""
        self._slots = []
        self._by_node_id = {}
        for raw in rows or []:
            if not isinstance(raw, dict):
                continue
            node_id = str(raw.get("node_id") or "").strip()
            slot_id = str(raw.get("slot_id") or "").strip()
            if not node_id or not slot_id or node_id in self._by_node_id:
                continue
            content = str(raw.get("content") or "")
            content_sha256 = _content_sha256(content)
            stored_sha256 = str(raw.get("content_sha256") or "").strip()
            if stored_sha256 and stored_sha256 != content_sha256:
                raise ValueError(f"DocumentSlot 内容校验失败：{slot_id}")
            slot = DocumentSlot(
                slot_id=slot_id,
                node_id=node_id,
                node_type=str(raw.get("node_type") or ""),
                node_label=str(raw.get("node_label") or node_id),
                content=content,
                created_at=str(raw.get("created_at") or _now_iso()),
                word_count=_word_count(content),
                content_sha256=stored_sha256 or content_sha256,
            )
            self._slots.append(slot)
            self._by_node_id[node_id] = slot_id
