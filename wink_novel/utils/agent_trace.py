import json
import os
import re
import threading
from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, List, Optional

from utils.atomic_io import atomic_write_text

AGENT_WHITELIST = {
    "brainstorm": "脑洞",
    "outline": "大纲Agent",
    "volume_outline": "卷纲Agent",
    "block_outline": "块纲Agent",
    "writer": "正文Agent",
    "quality_check": "检验Agent",
    "state_update": "状态更新Agent",
}
_TRACE_FILE_LOCKS: Dict[str, threading.Lock] = defaultdict(threading.Lock)


def _trace_dir(workspace_root: str) -> str:
    path = os.path.join(workspace_root, "Trace")
    os.makedirs(path, exist_ok=True)
    os.makedirs(os.path.join(path, "blobs"), exist_ok=True)
    return path


def _daily_file(workspace_root: str) -> str:
    day = datetime.now().strftime("%Y%m%d")
    return os.path.join(_trace_dir(workspace_root), f"trace_{day}.jsonl")


def _now_iso() -> str:
    return datetime.now().isoformat(timespec="milliseconds")


def _safe_json(value: Any) -> Any:
    try:
        json.dumps(value, ensure_ascii=False)
        return value
    except Exception:
        try:
            return json.loads(json.dumps(value, default=str, ensure_ascii=False))
        except Exception:
            return str(value)


def estimate_tokens(value: Any) -> int:
    if value is None:
        return 0
    try:
        s = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    except Exception:
        s = str(value)
    if not s:
        return 0
    cjk = len(re.findall(r"[\u4e00-\u9fff]", s))
    non = max(0, len(s) - cjk)
    return max(1, round(cjk * 0.4 + non * 0.15))


def _write_blob_json(workspace_root: str, trace_id: str, role: str, data: Any) -> str:
    """写入 Trace/blobs/{trace_id}_{role}.json，返回相对 Trace 目录的正斜杠路径。"""
    rel = f"blobs/{trace_id}_{role}.json".replace("\\", "/")
    full = os.path.join(_trace_dir(workspace_root), *rel.split("/"))
    os.makedirs(os.path.dirname(full), exist_ok=True)
    body = json.dumps(_safe_json(data), ensure_ascii=False, indent=2)
    atomic_write_text(full, body, keep_last_good=False)
    return rel


def _resolve_safe_blob(workspace_root: str, rel: str) -> Optional[str]:
    if not rel or not isinstance(rel, str):
        return None
    rel = rel.replace("\\", "/").lstrip("/")
    if any(p == ".." for p in rel.split("/")):
        return None
    if not rel.startswith("blobs/"):
        return None
    base = os.path.abspath(_trace_dir(workspace_root))
    full = os.path.abspath(os.path.join(base, *rel.split("/")))
    if not full.startswith(base + os.sep):
        return None
    return full if os.path.isfile(full) else None


def hydrate_agent_trace(workspace_root: str, trace: Dict[str, Any]) -> Dict[str, Any]:
    """
    将 JSONL 中的 slim 记录与 blobs 合并；兼容旧版内联 request/response 及 request_ref.path。
    """
    try:
        out: Dict[str, Any] = json.loads(json.dumps(trace, default=str))
    except Exception:
        out = dict(trace)

    meta = dict(out.get("meta") or {})

    def _load_json_file(path: str) -> Any:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)

    if out.get("request") in (None, {}) and meta.get("request_blob"):
        p = _resolve_safe_blob(workspace_root, meta["request_blob"])
        if p:
            try:
                out["request"] = _load_json_file(p)
            except Exception:
                pass

    if out.get("response") is None and meta.get("response_blob"):
        p = _resolve_safe_blob(workspace_root, meta["response_blob"])
        if p:
            try:
                out["response"] = _load_json_file(p)
            except Exception:
                pass

    # 旧版超大字段 offload：meta.request_ref / response_ref 含绝对 path
    rr = meta.get("request_ref")
    if out.get("request") in (None, {}) and isinstance(rr, dict):
        p = rr.get("path")
        if p and os.path.isfile(str(p)):
            try:
                with open(str(p), "r", encoding="utf-8") as f:
                    out["request"] = json.load(f)
            except Exception:
                pass

    rs = meta.get("response_ref")
    if out.get("response") is None and isinstance(rs, dict):
        p = rs.get("path")
        if p and os.path.isfile(str(p)):
            try:
                with open(str(p), "r", encoding="utf-8") as f:
                    out["response"] = json.load(f)
            except Exception:
                pass

    return out


def _list_trace_jsonl_files(workspace_root: str) -> List[str]:
    d = _trace_dir(workspace_root)
    try:
        names = os.listdir(d)
    except OSError:
        return []
    paths = [
        os.path.join(d, fn)
        for fn in names
        if fn.startswith("trace_") and fn.endswith(".jsonl")
    ]
    paths.sort(key=lambda p: os.path.basename(p), reverse=True)
    return paths


def find_agent_trace_by_id(workspace_root: str, trace_id: str) -> Optional[Dict[str, Any]]:
    """在 Trace/trace_*.jsonl 中按 id 查找一条 slim 或内联 trace。"""
    tid = str(trace_id or "").strip()
    if not tid:
        return None
    for fp in _list_trace_jsonl_files(workspace_root):
        try:
            with open(fp, "r", encoding="utf-8") as f:
                for ln in f:
                    ln = (ln or "").strip()
                    if not ln:
                        continue
                    try:
                        obj = json.loads(ln)
                        tr = obj.get("trace", {})
                        if isinstance(tr, dict) and str(tr.get("id", "")) == tid:
                            return tr
                    except Exception:
                        continue
        except OSError:
            continue
    return None


def append_agent_trace(
    workspace_root: str,
    *,
    agent: str,
    kind: str,
    novel_name: str = "",
    chapter_number: Optional[int] = None,
    request: Any = None,
    response: Any = None,
    status: str = "success",
    duration_ms: Optional[float] = None,
    error: str = "",
    extra_meta: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    仅记录白名单 agent。JSONL 只存调用索引；request/response 全文写入 Trace/blobs/。
    """
    if agent not in AGENT_WHITELIST:
        return {"skipped": True}

    blob_id = f"{datetime.now().strftime('%Y%m%d%H%M%S%f')}_{agent}"
    req_rel = _write_blob_json(workspace_root, blob_id, "request", request)
    resp_rel: Optional[str] = None
    if response is not None:
        resp_rel = _write_blob_json(workspace_root, blob_id, "response", response)

    meta = dict(extra_meta or {})
    meta.update(
        {
            "agent": agent,
            "agent_label": AGENT_WHITELIST.get(agent, agent),
            "novel_name": novel_name or "",
            "chapter_number": chapter_number,
            "token_in_est": estimate_tokens(request),
            "token_out_est": estimate_tokens(response),
            "request_blob": req_rel,
        }
    )
    if resp_rel:
        meta["response_blob"] = resp_rel

    trace = {
        "id": blob_id,
        "kind": kind,
        "ts": _now_iso(),
        "method": "AGENT",
        "url": f"agent://{agent}",
        "baseURL": "",
        "params": None,
        "request": None,
        "status": status,
        "httpStatus": 200 if status == "success" else 500,
        "durationMs": duration_ms,
        "response": None,
        "error": error or None,
        "meta": meta,
    }

    payload = {"saved_at": _now_iso(), "trace": trace}
    fp = _daily_file(workspace_root)
    with _TRACE_FILE_LOCKS[fp]:
        with open(fp, "a", encoding="utf-8") as f:
            f.write(json.dumps(payload, ensure_ascii=False) + "\n")
    return trace
