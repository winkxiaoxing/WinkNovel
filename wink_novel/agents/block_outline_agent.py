"""
块纲生成 Agent 接口
在进入每个"块"（大纲卷结构中的章节段）的第一章前调用，
根据大纲卷结构蓝图 + 当前实际状态动态生成落地块纲。
"""

from core.agent_client import get_client
from typing import Dict, Any
import re
from utils.memory_retriever import (
    slim_outline_for_agents,
    apply_beat_blueprint_to_block_payload,
    gate_block_outline_payload_by_config,
)
from utils.agent_injection_io import save_and_read_injection_markdown, attach_agent_injection

def _expected_chapter_span_from_blueprint(block_blueprint: Dict[str, Any]) -> int:
    """从蓝图段落/对应章节推断当前窗口应输出的章节数；失败返回 0（不强制）。"""
    try:
        for key in ("窗口章节范围", "段落", "块内章节范围"):
            seg = str((block_blueprint or {}).get(key, "") or "")
            m = re.search(r"第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章", seg)
            if m:
                a, b = int(m.group(1)), int(m.group(2))
                if b < a:
                    a, b = b, a
                return max(1, b - a + 1)
    except Exception:
        pass
    try:
        beat = (block_blueprint or {}).get("本块对应剧情块") or {}
        corr = str((beat if isinstance(beat, dict) else {}).get("对应章节", "") or "")
        m2 = re.search(r"第\s*(\d+)\s*[-至~～]\s*(\d+)\s*章", corr)
        if m2:
            a, b = int(m2.group(1)), int(m2.group(2))
            if b < a:
                a, b = b, a
            return max(1, b - a + 1)
    except Exception:
        pass
    return 0

def generate_block_outline(block_blueprint: Dict[str, Any],
                           state_manager,
                           memory_retriever=None,
                           novel_dir: str = None,
                           vol_basic_info: Dict[str, Any] = None,
                           novel_config: Dict[str, Any] = None,
                           anchor_chapter: int = None,
                           persist_artifacts: bool = True) -> Dict[str, Any]:
    """
    生成块纲（落地版）

    Args:
        block_blueprint: 大纲卷结构中对应段落的蓝图
        state_manager: StateManager 实例
        memory_retriever: 可选，用于构建分层上下文
        novel_dir: 可选，用于隔离 conversation_id
        vol_basic_info: 可选，大纲卷结构中当前卷条目（注入「本卷基本信息」全量）
        novel_config: 可选，小说专属配置
        anchor_chapter: 可选，当前流程锚定章号（用于注入预览/实体追踪；不传则回退到蓝图段落起始章）
    """
    import json
    import json_repair

    if memory_retriever is not None:
        payload = memory_retriever.build_context_for_block_outline(
            block_blueprint, state_manager, vol_basic_info=vol_basic_info,
            anchor_chapter=anchor_chapter,
            read_only=not persist_artifacts,
        )
    else:
        world_state = state_manager.load_world_state()
        full_outline = world_state.get("大纲", {})
        payload = {"大纲": slim_outline_for_agents(full_outline)}
        inj_block = (novel_config or {}).get("agent_injection", {}).get("block_outline") or {}
        if vol_basic_info and inj_block.get("本卷基本信息", {}).get("enabled", True):
            payload["本卷基本信息"] = vol_basic_info
        apply_beat_blueprint_to_block_payload(
            payload, block_blueprint, novel_config=novel_config, anchor_chapter=anchor_chapter)
        gate_block_outline_payload_by_config(payload, (novel_config or {}).get("agent_injection"))

    chapter_number = None
    seg = str((block_blueprint or {}).get("段落", "") or "")
    m = re.search(r"第\s*(\d+)", seg)
    if m:
        chapter_number = int(m.group(1))
    attach_agent_injection(payload, "BlockOutlineAgent", chapter_number=chapter_number)
    _, md_text = save_and_read_injection_markdown(
        novel_dir=novel_dir,
        agent_name="BlockOutlineAgent",
        payload=payload,
        chapter_number=chapter_number,
        extra_meta={"segment": seg},
        persist=persist_artifacts,
    )
    if md_text:
        payload["注入文档内容"] = md_text

    client = get_client(novel_dir)
    response = client.call_agent_stream("BlockOutlineAgent", payload)

    if isinstance(response, dict):
        data = response
    else:
        try:
            data = json.loads(str(response))
        except Exception:
            try:
                data = json_repair.loads(str(response))
            except Exception:
                data = {"章节列表": [], "生成内容": str(response)}

    if not isinstance(data, dict):
        data = {"章节列表": [], "生成内容": str(data)}

    # 强制校验：章节列表长度必须覆盖当前窗口（例如第1-10章 → 10 条）。
    expected = _expected_chapter_span_from_blueprint(block_blueprint or {})
    chapters = data.get("章节列表")
    if expected and isinstance(chapters, list) and len(chapters) != expected:
        # 允许一次自动重试：追加更强的硬约束提醒（不增加一级字段，写进本块对应剧情块）。
        try:
            bb = (block_blueprint or {}).get("本块对应剧情块")
            if isinstance(bb, dict):
                bb2 = dict(bb)
                bb2["强制输出提醒"] = (
                    f"硬约束：你必须输出章节列表共 {expected} 章，且章号连续覆盖本块区间；"
                    "不得少写（缺章）、不得多写（越界）。"
                )
                block_blueprint2 = dict(block_blueprint or {})
                block_blueprint2["本块对应剧情块"] = bb2
            else:
                block_blueprint2 = block_blueprint
        except Exception:
            block_blueprint2 = block_blueprint

        if memory_retriever is not None:
            payload2 = memory_retriever.build_context_for_block_outline(
                block_blueprint2, state_manager, vol_basic_info=vol_basic_info,
                anchor_chapter=anchor_chapter,
                read_only=not persist_artifacts,
            )
        else:
            world_state = state_manager.load_world_state()
            full_outline = world_state.get("大纲", {})
            payload2 = {"大纲": slim_outline_for_agents(full_outline)}
            inj_block = (novel_config or {}).get("agent_injection", {}).get("block_outline") or {}
            if vol_basic_info and inj_block.get("本卷基本信息", {}).get("enabled", True):
                payload2["本卷基本信息"] = vol_basic_info
            apply_beat_blueprint_to_block_payload(
                payload2, block_blueprint2, novel_config=novel_config, anchor_chapter=anchor_chapter)
            gate_block_outline_payload_by_config(payload2, (novel_config or {}).get("agent_injection"))
        attach_agent_injection(payload2, "BlockOutlineAgent", chapter_number=chapter_number)
        _, md_text2 = save_and_read_injection_markdown(
            novel_dir=novel_dir,
            agent_name="BlockOutlineAgent",
            payload=payload2,
            chapter_number=chapter_number,
            extra_meta={"segment": seg, "retry": 1},
            persist=persist_artifacts,
        )
        if md_text2:
            payload2["注入文档内容"] = md_text2
        response2 = client.call_agent_stream("BlockOutlineAgent", payload2)
        try:
            data2 = json.loads(str(response2))
        except Exception:
            try:
                data2 = json_repair.loads(str(response2))
            except Exception:
                data2 = None
        if isinstance(data2, dict) and isinstance(data2.get("章节列表"), list):
            data = data2

    # 轻量元信息：便于前端/存储按段落区间索引；不再合成旧版块纲字段，避免与「章节列表」重复。
    seg = str((block_blueprint or {}).get("段落", "") or "")
    if seg and not data.get("段落"):
        data["段落"] = seg
    return data
