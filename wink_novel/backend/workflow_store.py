"""章节写作工作流：预设模板与用户自定义存储。"""

from __future__ import annotations

import json
import os
import re
from copy import deepcopy
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend.chapter_workflow_nodes import normalize_workflow
from backend.novel_manager import WORKSPACE_ROOT
from utils.paths import get_resource_path, get_writable_config

_SAFE_ID = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
_OFFICIAL_EDGE_DEFAULTS = {
    "lineStyle": "bezier",
    "animated": True,
    "strokeColor": "#a78bfa",
    "dashStyle": "dashed",
}


class WorkflowRevisionConflict(ValueError):
    def __init__(
        self,
        message: str,
        *,
        workflow_id: str,
        server_revision: int,
        client_base_revision: Optional[int],
    ) -> None:
        super().__init__(message)
        self.workflow_id = workflow_id
        self.server_revision = server_revision
        self.client_base_revision = client_base_revision


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _preset_dir() -> str:
    return get_resource_path("config/workflow_templates")


def _custom_templates_dir() -> str:
    path = os.path.join(WORKSPACE_ROOT, "workflows")
    os.makedirs(path, exist_ok=True)
    return path


def _novel_workflow_path(novel_name: str) -> str:
    from backend.novel_manager import _state_path

    return os.path.join(_state_path(novel_name), "chapter_workflow.json")


def _novel_workflow_settings_path(novel_name: str) -> str:
    from backend.novel_manager import _state_path

    return os.path.join(_state_path(novel_name), "chapter_workflow_settings.json")


def _read_json(path: str) -> Optional[Dict[str, Any]]:
    if not path or not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _apply_official_edge_style_defaults(workflow: Dict[str, Any]) -> Dict[str, Any]:
    """补齐官方模板缺省连线样式，不覆盖模板显式声明的任何样式。"""
    out = deepcopy(workflow or {})
    for edge in out.get("edges") or []:
        if not isinstance(edge, dict):
            continue
        raw = edge.get("data")
        data = dict(raw) if isinstance(raw, dict) else {}
        for key, default_value in _OFFICIAL_EDGE_DEFAULTS.items():
            value = data.get(key)
            if value is None or (isinstance(value, str) and not value.strip()):
                data[key] = default_value
        edge["data"] = data
    return out


def _write_json(path: str, data: Dict[str, Any]) -> None:
    from backend.workflow_meta_store import atomic_write_json
    atomic_write_json(path, data)


def load_workflow_manifest() -> Dict[str, Any]:
    bundled = os.path.join(_preset_dir(), "manifest.json")
    data = _read_json(bundled)
    if not data:
        writable = get_writable_config("config/workflow_templates/manifest.json")
        data = _read_json(writable)
    if not isinstance(data, dict):
        data = {"categories": [], "templates": []}
    return data


def get_preset_ids() -> tuple:
    """返回当前对用户开放的官方模板。

    ``manifest.json`` 是官方模板的唯一来源。未列入 manifest 的模板文件
    不会出现在官方模板库中。
    """
    manifest = load_workflow_manifest()
    ids = [str(t.get("id") or "").strip() for t in manifest.get("templates") or []]
    # 保持 manifest 排序，并忽略重复或非法 id，避免错误配置污染目录。
    ordered_ids: List[str] = []
    for preset_id in ids:
        if _SAFE_ID.match(preset_id) and preset_id not in ordered_ids:
            ordered_ids.append(preset_id)
    return tuple(ordered_ids)


def _manifest_entry(template_id: str) -> Dict[str, Any]:
    manifest = load_workflow_manifest()
    for item in manifest.get("templates") or []:
        if str(item.get("id") or "").strip() == template_id:
            return dict(item)
    return {}


def _template_summary(wf: Dict[str, Any], *, extra: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    nodes = wf.get("nodes") or []
    edges = wf.get("edges") or []
    node_types: List[str] = []
    for node in nodes:
        node_type = str(node.get("type") or "").strip()
        if node_type and node_type not in node_types:
            node_types.append(node_type)
    summary = {
        "id": wf["id"],
        "name": wf.get("name") or wf["id"],
        "description": wf.get("description") or "",
        "scope": wf.get("scope") or "chapter",
        "preset": bool(wf.get("preset")),
        "node_count": len(nodes),
        "edge_count": len(edges),
        "node_types": node_types,
        "tags": list(wf.get("tags") or []),
        "updated_at": wf.get("updated_at") or "",
        "created_at": wf.get("created_at") or "",
        "revision": int(wf.get("revision") or 1),
        "status": wf.get("status") or "draft",
        "published_revision": int(wf.get("published_revision") or 0),
    }
    if extra:
        summary.update(extra)
    return summary


def _coerce_revision(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except Exception:
        return default


def _hydrate_workflow_meta(wf: Dict[str, Any], raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    wf["created_at"] = str(raw.get("created_at") or wf.get("created_at") or "")
    wf["updated_at"] = str(raw.get("updated_at") or wf.get("updated_at") or "")
    wf["revision"] = max(1, _coerce_revision(raw.get("revision") or wf.get("revision"), 1))
    wf["status"] = str(raw.get("status") or wf.get("status") or "draft")
    wf["published_revision"] = max(0, _coerce_revision(raw.get("published_revision") or wf.get("published_revision"), 0))
    return wf


def _stamp_workflow(workflow: Dict[str, Any], existing_path: Optional[str] = None) -> Dict[str, Any]:
    now = _now_iso()
    existing = _read_json(existing_path) if existing_path else None
    if existing and existing.get("created_at"):
        workflow["created_at"] = existing["created_at"]
    else:
        workflow.setdefault("created_at", now)
    current_revision = _coerce_revision((existing or {}).get("revision"), 0)
    workflow["revision"] = current_revision + 1 if existing else max(1, _coerce_revision(workflow.get("revision"), 1))
    workflow.setdefault("status", (existing or {}).get("status") or "draft")
    workflow.setdefault("published_revision", _coerce_revision((existing or {}).get("published_revision"), 0))
    workflow["updated_at"] = now
    return workflow


def list_workflow_catalog() -> Dict[str, Any]:
    manifest = load_workflow_manifest()
    categories = manifest.get("categories") or []
    items: List[Dict[str, Any]] = []
    for tid in get_preset_ids():
        wf = load_preset_template(tid)
        if not wf:
            continue
        meta = _manifest_entry(tid)
        items.append(_template_summary(wf, extra={
            "category": meta.get("category") or "all",
            "tags": meta.get("tags") or [],
            "featured": bool(meta.get("featured")),
            "scenario": meta.get("scenario") or wf.get("description") or "",
            "icon": meta.get("icon") or "📋",
        }))
    return {"categories": categories, "templates": items}


def load_preset_template(template_id: str) -> Optional[Dict[str, Any]]:
    tid = str(template_id or "").strip()
    if not tid:
        return None
    bundled = os.path.join(_preset_dir(), f"{tid}.json")
    data = _read_json(bundled)
    if data:
        data = _apply_official_edge_style_defaults(data)
        out = normalize_workflow(data, default_id=tid)
        from backend.workflow_quality import enrich_official_workflow
        out = enrich_official_workflow(out)
        out["preset"] = True
        out["status"] = "published"
        out["revision"] = max(1, _coerce_revision(data.get("revision"), 1))
        out["published_revision"] = out["revision"]
        return out
    writable = get_writable_config(f"config/workflow_templates/{tid}.json")
    data = _read_json(writable)
    if data:
        data = _apply_official_edge_style_defaults(data)
        out = normalize_workflow(data, default_id=tid)
        from backend.workflow_quality import enrich_official_workflow
        out = enrich_official_workflow(out)
        out["preset"] = True
        out["status"] = "published"
        out["revision"] = max(1, _coerce_revision(data.get("revision"), 1))
        out["published_revision"] = out["revision"]
        return out
    return None


def list_preset_templates() -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for tid in get_preset_ids():
        wf = load_preset_template(tid)
        if wf:
            meta = _manifest_entry(tid)
            items.append(_template_summary(wf, extra={
                "category": meta.get("category") or "all",
                "tags": meta.get("tags") or [],
                "featured": bool(meta.get("featured")),
                "scenario": meta.get("scenario") or "",
                "icon": meta.get("icon") or "📋",
            }))
    return items


def list_custom_templates() -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    root = _custom_templates_dir()
    if not os.path.isdir(root):
        return items
    for fn in sorted(os.listdir(root)):
        if not fn.endswith(".json"):
            continue
        path = os.path.join(root, fn)
        data = _read_json(path)
        if not data:
            continue
        wf = normalize_workflow(data)
        _hydrate_workflow_meta(wf, data)
        items.append(_template_summary(wf, extra={"filename": fn}))
    items.sort(key=lambda x: x.get("updated_at") or "", reverse=True)
    return items


def load_custom_template(template_id: str) -> Optional[Dict[str, Any]]:
    tid = str(template_id or "").strip()
    if not tid or not _SAFE_ID.match(tid):
        return None
    path = os.path.join(_custom_templates_dir(), f"{tid}.json")
    data = _read_json(path)
    if not data:
        return None
    wf = normalize_workflow(data, default_id=tid)
    wf["preset"] = False
    _hydrate_workflow_meta(wf, data)
    return wf


def save_custom_template(
    workflow: Dict[str, Any],
    *,
    base_revision: Optional[int] = None,
    create: bool = False,
) -> Dict[str, Any]:
    wf = normalize_workflow(workflow)
    wf_id = str(wf.get("id") or "").strip()
    preset_ids = get_preset_ids()
    if not wf_id or not _SAFE_ID.match(wf_id):
        raise ValueError("工作流 id 仅允许字母、数字、下划线与连字符")
    if wf_id in preset_ids:
        raise ValueError("不能使用系统预设 id")
    wf["preset"] = False
    path = os.path.join(_custom_templates_dir(), f"{wf_id}.json")
    existing = _read_json(path)
    if create and existing:
        raise ValueError("工作流 id 已存在，请换一个 id 或保存为当前版本")
    if existing and base_revision is not None:
        server_revision = max(1, _coerce_revision(existing.get("revision"), 1))
        client_revision = _coerce_revision(base_revision, -1)
        if client_revision != server_revision:
            raise WorkflowRevisionConflict(
                "工作流已在其他窗口被修改，请先处理版本冲突",
                workflow_id=wf_id,
                server_revision=server_revision,
                client_base_revision=client_revision,
            )
    if isinstance(workflow.get("tags"), list):
        wf["tags"] = [str(t) for t in workflow["tags"] if str(t).strip()]
    wf = _stamp_workflow(wf, existing_path=path)
    _write_json(path, wf)
    return wf


def _novel_binding_path(novel_name: str) -> str:
    return _novel_workflow_path(novel_name).replace(
        "chapter_workflow.json", "chapter_workflow_binding.json"
    )


def _write_novel_binding(
    novel_name: str,
    template_id: str,
    *,
    auto_default: bool = False,
) -> None:
    tid = str(template_id or "").strip()
    if not tid:
        return
    binding_path = _novel_binding_path(novel_name)
    try:
        os.makedirs(os.path.dirname(binding_path), exist_ok=True)
        _write_json(binding_path, {
            "template_id": tid,
            "auto_default": bool(auto_default),
            "updated_at": _now_iso(),
        })
    except Exception:
        pass


def _clear_novel_binding(novel_name: str) -> None:
    binding_path = _novel_binding_path(novel_name)
    try:
        if os.path.isfile(binding_path):
            os.remove(binding_path)
    except Exception:
        pass


def _default_fallback_workflow() -> Dict[str, Any]:
    custom = list_custom_templates()
    if custom:
        first_id = str(custom[0].get("id") or "").strip()
        first = load_custom_template(first_id)
        if first and first_id:
            out = normalize_workflow(first)
            out["template_id"] = first_id
            return out
    return normalize_workflow(load_preset_template("preset_standard") or {})


def heal_novels_after_workflow_deleted(template_id: str) -> Dict[str, Any]:
    """删除自定义工作流后，清理仍指向它的失效绑定。

    若小说已保存完整 ``chapter_workflow.json`` 快照，则保留快照继续可用；
    仅清理「只有绑定、库文件已不存在」的失效引用，并回退到默认工作流。
    """
    tid = str(template_id or "").strip()
    healed: List[str] = []
    if not tid:
        return {"healed": healed, "template_id": tid}
    try:
        from backend.novel_manager import NOVELS_ROOT
        novels_root = NOVELS_ROOT
    except Exception:
        novels_root = ""
    novel_names: List[str] = []
    if novels_root and os.path.isdir(novels_root):
        for name in sorted(os.listdir(novels_root)):
            state_dir = os.path.join(novels_root, name, "_novelState")
            if os.path.isdir(state_dir):
                novel_names.append(name)
    for name in novel_names:
        snapshot = _read_json(_novel_workflow_path(name))
        has_usable_snapshot = False
        if isinstance(snapshot, dict):
            snap_id = str(snapshot.get("id") or snapshot.get("template_id") or "").strip()
            nodes = snapshot.get("nodes")
            has_usable_snapshot = snap_id == tid and isinstance(nodes, list) and bool(nodes)
        binding = _read_json(_novel_binding_path(name))
        binding_points_here = (
            isinstance(binding, dict)
            and str(binding.get("template_id") or "").strip() == tid
        )
        if has_usable_snapshot:
            # 快照仍在：保持绑定指向该书快照 id，创作页可继续用
            if binding_points_here:
                continue
            _write_novel_binding(name, tid, auto_default=False)
            healed.append(name)
            continue
        if binding_points_here:
            _clear_novel_binding(name)
            fallback = _default_fallback_workflow()
            fallback_id = str(fallback.get("template_id") or fallback.get("id") or "").strip()
            if fallback_id:
                _write_novel_binding(name, fallback_id, auto_default=True)
            healed.append(name)
    return {"healed": healed, "template_id": tid}


def delete_custom_template(template_id: str) -> bool:
    tid = str(template_id or "").strip()
    preset_ids = get_preset_ids()
    if not tid or tid in preset_ids:
        return False
    path = os.path.join(_custom_templates_dir(), f"{tid}.json")
    if os.path.isfile(path):
        os.remove(path)
        try:
            heal_novels_after_workflow_deleted(tid)
        except Exception:
            pass
        return True
    return False


def get_novel_workflow(novel_name: str) -> Dict[str, Any]:
    """获取本书生效的工作流。

    优先级：
    1. 已保存的本书工作流副本（chapter_workflow.json）；空壳则清理并回退
    2. 已记录的模板绑定（chapter_workflow_binding.json）；指向已删除流时清理并回退
    3. 尚无选择时：默认取「我的工作流」第一项，并持久化为绑定，避免之后列表顺序变化抢走选择
    4. 再回退到官方标准流
    """
    path = _novel_workflow_path(novel_name)
    binding_path = _novel_binding_path(novel_name)
    data = _read_json(path)
    if data:
        snap_id = str(data.get("template_id") or data.get("id") or "").strip()
        nodes = data.get("nodes") if isinstance(data, dict) else None
        if isinstance(nodes, list) and nodes:
            out = normalize_workflow(data)
            if snap_id and not out.get("template_id"):
                out["template_id"] = snap_id
            return out
        try:
            if os.path.isfile(path):
                os.remove(path)
        except Exception:
            pass
    binding = _read_json(binding_path)
    if isinstance(binding, dict):
        tid = str(binding.get("template_id") or "").strip()
        if tid:
            wf = load_custom_template(tid) or load_preset_template(tid)
            if wf:
                out = normalize_workflow(wf)
                out["template_id"] = tid
                return out
            # 绑定指向已删除工作流：清理失效绑定，继续回退
            _clear_novel_binding(novel_name)
    custom = list_custom_templates()
    if custom:
        first_id = str(custom[0].get("id") or "").strip()
        first = load_custom_template(first_id)
        if first and first_id:
            # 首次无选择：落盘绑定，之后即使「我的工作流」排序变化也保持该选择
            _write_novel_binding(novel_name, first_id, auto_default=True)
            out = normalize_workflow(first)
            out["template_id"] = first_id
            return out
    return load_preset_template("preset_standard") or normalize_workflow({})


def save_novel_workflow(novel_name: str, workflow: Dict[str, Any]) -> Dict[str, Any]:
    wf = normalize_workflow(workflow)
    path = _novel_workflow_path(novel_name)
    wf = _stamp_workflow(wf, existing_path=path)
    _write_json(path, wf)
    return wf


def bind_novel_workflow_template(novel_name: str, template_id: str) -> Dict[str, Any]:
    tid = str(template_id or "").strip()
    wf = load_custom_template(tid) or load_preset_template(tid)
    if not wf:
        raise ValueError(f"未找到工作流模板：{tid}")
    out = normalize_workflow(wf)
    out["template_id"] = tid
    path = _novel_workflow_path(novel_name)
    out = _stamp_workflow(out, existing_path=path)
    _write_json(path, out)
    # 同步轻量绑定，保证「已选择」在副本缺失时仍可恢复，不被默认第一项覆盖
    _write_novel_binding(novel_name, tid, auto_default=False)
    try:
        from backend.workflow_meta_store import record_template_install
        record_template_install(tid, novel_name=novel_name)
    except Exception:
        pass
    return out


def get_novel_workflow_mode(novel_name: str) -> str:
    data = _read_json(_novel_workflow_settings_path(novel_name)) or {}
    return "workflow" if str(data.get("write_mode") or "").strip() == "workflow" else "traditional"


def save_novel_workflow_mode(novel_name: str, mode: str) -> Dict[str, Any]:
    normalized = "workflow" if str(mode or "").strip() == "workflow" else "traditional"
    path = _novel_workflow_settings_path(novel_name)
    current = _read_json(path) or {}
    current.update({
        "schema_version": 1,
        "write_mode": normalized,
        "updated_at": _now_iso(),
    })
    _write_json(path, current)
    # 工作模式曾同时保存在小说状态与 workflow workspace 偏好中。
    # 服务端切换接口统一更新两处，避免浏览器重载时用旧偏好反向覆盖。
    preference_synced = False
    try:
        from backend import workflow_user_data_store as user_data_store

        for _attempt in range(2):
            user_data = user_data_store.load_user_data()
            preferences = deepcopy(
                (user_data.get("sections") or {}).get("preferences") or {}
            )
            chapter_modes = dict(preferences.get("chapter_write_modes") or {})
            chapter_modes[str(novel_name)] = normalized
            preferences["chapter_write_modes"] = chapter_modes
            try:
                user_data_store.update_section(
                    "preferences",
                    preferences,
                    base_revision=int(
                        (user_data.get("section_revisions") or {}).get("preferences")
                        or 1
                    ),
                )
                preference_synced = True
                break
            except user_data_store.WorkflowDataRevisionConflict:
                continue
    except Exception:
        # 小说状态文件是生成接口的权威来源；偏好镜像失败不能把一次已成功
        # 的模式切换伪装成失败，后续 workspace bootstrap 仍可再次修复镜像。
        preference_synced = False
    current["preference_synced"] = preference_synced
    return current


def _load_workflow_by_id(novel_name: str, workflow_id: str) -> Optional[Dict[str, Any]]:
    tid = str(workflow_id or "").strip()
    if not tid:
        return None
    wf = load_custom_template(tid) or load_preset_template(tid)
    if wf:
        return wf
    novel_wf = get_novel_workflow(novel_name)
    if novel_wf and str(novel_wf.get("id") or novel_wf.get("template_id") or "") == tid:
        return novel_wf
    return None


def get_workflow_capabilities(workflow: Optional[Dict[str, Any]]) -> Dict[str, bool]:
    nodes = (workflow or {}).get("nodes") or []
    types = {str(n.get("type") or "") for n in nodes if isinstance(n, dict)}
    return {
        "write": "write" in types,
        "logic_check": "logic_check" in types,
        "state_update": "state_update" in types,
        "refine": "refine" in types,
        "gate": "gate" in types,
    }


def resolve_workflow_node_config(
    novel_name: str,
    node_type: str,
    *,
    workflow_id: Optional[str] = None,
) -> Dict[str, Any]:
    wf = resolve_workflow_for_generation(
        novel_name,
        workflow_id=workflow_id,
        pipeline_mode="full",
    )
    nt = str(node_type or "").strip()
    for node in wf.get("nodes") or []:
        if not isinstance(node, dict):
            continue
        if str(node.get("type") or "") != nt:
            continue
        cfg = node.get("config") or {}
        return dict(cfg) if isinstance(cfg, dict) else {}
    return {}


def resolve_workflow_for_generation(
    novel_name: str,
    *,
    workflow_id: Optional[str] = None,
    pipeline_mode: str = "full",
) -> Dict[str, Any]:
    mode = str(pipeline_mode or "full").strip().lower()
    tid = str(workflow_id or "").strip()
    if tid:
        wf = _load_workflow_by_id(novel_name, tid)
        if wf:
            return normalize_workflow(wf)
        # 前端可能仍缓存已删除工作流 id：回退到本书当前生效流，避免创作直接失败
        novel_wf = get_novel_workflow(novel_name)
        if novel_wf and (novel_wf.get("nodes") or []):
            return normalize_workflow(novel_wf)
        return normalize_workflow(load_preset_template("preset_standard") or {})

    novel_wf = get_novel_workflow(novel_name)

    if mode == "write_only":
        if novel_wf and get_workflow_capabilities(novel_wf).get("write"):
            return normalize_workflow(novel_wf)
        # ``preset_draft`` 是已下线的旧流程节点模板；无可用写作流时统一回退到
        # 当前官方标准模板，避免在隐蔽入口重新引入旧节点。
        return normalize_workflow(load_preset_template("preset_standard") or novel_wf or {})

    if novel_wf:
        return normalize_workflow(novel_wf)
    return normalize_workflow(load_preset_template("preset_standard") or {})
