"""
卷纲生成 Agent 接口。

职责：读入大纲 + 当前卷的「本卷故事」，把本卷拆成 4-7 个「块故事」
（即 `卷剧情块`），供下游块纲 Agent 按块展开。
"""

from typing import Any, Dict, Optional

from core.agent_client import get_client
from utils.agent_injection_io import save_and_read_injection_markdown, attach_agent_injection


def generate_volume_outline(
    vol_name: str,
    vol_basic_info: Dict[str, Any],
    state_manager,
    memory_retriever=None,
    novel_dir: Optional[str] = None,
    novel_config: Optional[Dict[str, Any]] = None,
    anchor_chapter: int = 0,
    persist_artifacts: bool = True,
) -> Dict[str, Any]:
    """
    生成当前卷的卷纲（卷剧情块列表）。

    Args:
        vol_name: 当前卷名，例「卷2·深渊试炼」。
        vol_basic_info: 大纲 `卷结构[当前卷名]` 对应条目。
        state_manager: StateManager 实例。
        memory_retriever: 可选，用于构建分层上下文。
        novel_dir: 可选，用于小说隔离 conversation 与 Markdown 落盘。
        novel_config: 可选，小说专属配置。
        anchor_chapter: 用于落盘 Markdown 文件命名的参考章号（通常为当前卷起始章）。
    """
    import json

    import json_repair

    if memory_retriever is not None:
        payload = memory_retriever.build_context_for_volume_outline(
            vol_name=vol_name,
            vol_basic_info=vol_basic_info,
            state_manager=state_manager,
        )
    else:
        world_state = state_manager.load_world_state()
        full_outline = world_state.get("大纲", {}) or {}
        payload = {
            "大纲": full_outline,
            "当前卷名": vol_name,
            "当前卷章节范围": str((vol_basic_info or {}).get("对应章节", "") or ""),
            "本卷基本信息": vol_basic_info or {},
        }

    if isinstance(vol_basic_info, dict) and vol_basic_info:
        payload["本卷基本信息"] = vol_basic_info
        for key in (
            "已写正文摘要", "本轮参考正文", "已有卷剧情块",
            "拆书续写说明", "迭代轮次", "累计覆盖章节",
        ):
            if vol_basic_info.get(key) not in (None, "", [], {}):
                payload[key] = vol_basic_info.get(key)

    attach_agent_injection(
        payload, "VolumeOutlineAgent", chapter_number=anchor_chapter,
        extra_meta={"volume": vol_name},
    )
    _, md_text = save_and_read_injection_markdown(
        novel_dir=novel_dir,
        agent_name="VolumeOutlineAgent",
        payload=payload,
        chapter_number=anchor_chapter,
        extra_meta={"volume": vol_name},
        persist=persist_artifacts,
    )
    if md_text:
        payload["注入文档内容"] = md_text

    client = get_client(novel_dir)
    response = client.call_agent_stream("VolumeOutlineAgent", payload)

    if isinstance(response, dict):
        data = response
    else:
        try:
            data = json.loads(str(response))
        except Exception:
            try:
                data = json_repair.loads(str(response))
            except Exception:
                data = {"卷名": vol_name, "对应章节": str((vol_basic_info or {}).get("对应章节", "") or ""), "卷剧情块": []}

    if not isinstance(data, dict):
        data = {"卷名": vol_name, "对应章节": str((vol_basic_info or {}).get("对应章节", "") or ""), "卷剧情块": []}
    data.setdefault("卷名", vol_name)
    data.setdefault("对应章节", str((vol_basic_info or {}).get("对应章节", "") or ""))
    blocks = data.get("卷剧情块")
    if not isinstance(blocks, list):
        data["卷剧情块"] = []
    return data
