"""流水线协作 P0 护栏：校验、版本冲突、产物还原、取消键隔离。"""

from __future__ import annotations

import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from backend import task_runner
from backend import novel_manager as novel_store
from backend import workflow_store as store
from backend import workflow_user_data_store as user_data_store
from backend.chapter_step_registry import ChapterPipelineContext
from backend.chapter_workflow_nodes import normalize_workflow
from backend.workflow_context import (
    WorkflowContext,
    build_workflow_context,
    extract_context_fields,
)
from backend.workflow_engine import (
    ChapterWorkflowEngine,
    topological_order,
    validate_workflow,
)
from backend.workflow_store import WorkflowRevisionConflict, save_custom_template
from utils.agent_injection_io import save_and_read_injection_markdown


def _minimal_workflow(*, with_write: bool = True) -> dict:
    nodes = [
        {"id": "n_start", "type": "start", "config": {}},
        {"id": "n_end", "type": "end", "config": {}},
    ]
    edges = []
    if with_write:
        nodes.insert(1, {"id": "n_write", "type": "write", "config": {}})
        edges = [
            {"id": "e1", "source": "n_start", "target": "n_write"},
            {"id": "e2", "source": "n_write", "target": "n_end"},
        ]
    else:
        edges = [{"id": "e1", "source": "n_start", "target": "n_end"}]
    return {
        "id": "wf_test_p0",
        "name": "P0 Test",
        "nodes": nodes,
        "edges": edges,
    }


class ValidateWorkflowTests(unittest.TestCase):
    def test_valid_linear_workflow(self) -> None:
        ok, errors = validate_workflow(_minimal_workflow())
        self.assertTrue(ok, errors)
        self.assertEqual(errors, [])

    def test_unknown_node_type(self) -> None:
        wf = _minimal_workflow()
        wf["nodes"].append({"id": "n_bad", "type": "not_a_real_type", "config": {}})
        ok, errors = validate_workflow(wf)
        self.assertFalse(ok)
        self.assertTrue(any("未知节点类型" in e for e in errors))

    def test_empty_nodes_requires_executable(self) -> None:
        ok, errors = validate_workflow({"id": "x", "nodes": [], "edges": []})
        self.assertFalse(ok)
        self.assertTrue(
            any("至少一个节点" in e or "可执行节点" in e for e in errors),
            errors,
        )

    def test_boundary_only_workflow_is_a_valid_draft_but_not_runnable(self) -> None:
        workflow = _minimal_workflow(with_write=False)
        draft_ok, draft_errors = validate_workflow(
            workflow,
            require_executable=False,
        )
        run_ok, run_errors = validate_workflow(workflow)

        self.assertTrue(draft_ok, draft_errors)
        self.assertFalse(run_ok)
        self.assertTrue(any("可执行节点" in error for error in run_errors))

    def test_start_with_all_globals_disabled_clears_downstream_globals(self) -> None:
        workflow = _minimal_workflow()
        workflow["nodes"][0]["config"]["context_fields"] = []
        workflow["nodes"][1]["config"]["context_fields"] = [
            "chapter_plan",
            "recent_chapters",
        ]

        normalized = normalize_workflow(workflow)
        write_node = next(node for node in normalized["nodes"] if node["id"] == "n_write")

        self.assertEqual(write_node["config"]["context_fields"], [])

    def test_context_builder_only_reads_fields_enabled_by_start(self) -> None:
        class UnexpectedDependency:
            def __getattr__(self, name):
                raise AssertionError(f"不应读取未启用的系统上下文：{name}")

        deps = type("Deps", (), {
            "chapter_number": 2,
            "novel_name": "demo",
            "novel_manager": UnexpectedDependency(),
            "sm": UnexpectedDependency(),
            "fm": UnexpectedDependency(),
            "em": UnexpectedDependency(),
            "snap_m": UnexpectedDependency(),
            "fl": UnexpectedDependency(),
            "novel_config": {"target_words": 3000},
            "user_hint": "只使用本次要求",
        })()
        ctx = type("Context", (), {
            "chapter_number": 2,
            "user_hint": "只使用本次要求",
        })()

        context = build_workflow_context(
            deps,
            ctx,
            {"context_fields": ["user_hint"]},
        )

        self.assertEqual(context.user_hint, "只使用本次要求")
        self.assertEqual(context.full_outline, {})
        self.assertEqual(context.recent_chapters, [])

    def test_history_windows_are_capped_by_start_and_per_node(self) -> None:
        workflow = _minimal_workflow()
        workflow["nodes"][0]["config"].update({
            "context_fields": ["recent_chapters", "past_plot_summaries"],
            "recent_chapters_window": 9,
            "past_plot_summaries_window": 99,
        })
        workflow["nodes"][1]["config"].update({
            "context_fields": ["recent_chapters", "past_plot_summaries"],
            "recent_chapters_window": 2,
            "past_plot_summaries_window": 7,
        })

        normalized = normalize_workflow(workflow)
        start = next(node for node in normalized["nodes"] if node["id"] == "n_start")
        write = next(node for node in normalized["nodes"] if node["id"] == "n_write")

        self.assertEqual(start["config"]["recent_chapters_window"], 3)
        self.assertEqual(start["config"]["past_plot_summaries_window"], 20)
        self.assertEqual(write["config"]["recent_chapters_window"], 2)
        self.assertEqual(write["config"]["past_plot_summaries_window"], 7)

        context = WorkflowContext(recent_chapters=[
            {"章节号": "第1章", "内容": "正文一"},
            {"章节号": "第2章", "内容": "正文二"},
            {"章节号": "第3章", "内容": "正文三"},
        ])
        rendered = extract_context_fields(
            context,
            ["recent_chapters"],
            default_all=False,
            field_limits={"recent_chapters": 2},
        )
        self.assertNotIn("正文一", rendered)
        self.assertIn("正文二", rendered)
        self.assertIn("正文三", rendered)

    def test_context_fields_follow_panel_order(self) -> None:
        workflow = _minimal_workflow()
        scrambled = [
            "active_entities",
            "recent_chapters",
            "full_outline",
            "past_plot_summaries",
        ]
        workflow["nodes"][0]["config"]["context_fields"] = scrambled
        workflow["nodes"][1]["config"]["context_fields"] = scrambled

        normalized = normalize_workflow(workflow)
        expected = [
            "full_outline",
            "past_plot_summaries",
            "recent_chapters",
            "active_entities",
        ]
        self.assertEqual(normalized["nodes"][0]["config"]["context_fields"], expected)
        self.assertEqual(normalized["nodes"][1]["config"]["context_fields"], expected)

    def test_plot_summaries_end_before_the_recent_full_text_window(self) -> None:
        context = WorkflowContext(
            recent_chapters=[
                {"chapter": 10, "content": "FULL-10"},
                {"chapter": 11, "content": "FULL-11"},
                {"chapter": 12, "content": "FULL-12"},
            ],
            past_plot_summaries=[
                {
                    "chapter": chapter,
                    "chapter_title": f"第{chapter}章",
                    "chapter_synopsis": f"SUMMARY-{chapter}",
                }
                for chapter in range(1, 13)
            ],
        )

        rendered = extract_context_fields(
            context,
            ["recent_chapters", "past_plot_summaries"],
            default_all=False,
            field_limits={
                "recent_chapters": 2,
                "past_plot_summaries": 3,
                "past_plot_summaries_before_chapter": 11,
            },
        )

        self.assertLess(rendered.index("## 过往剧情摘要"), rendered.index("## 近章正文"))
        self.assertIn("SUMMARY-8", rendered)
        self.assertIn("SUMMARY-9", rendered)
        self.assertIn("SUMMARY-10", rendered)
        self.assertNotIn("SUMMARY-11", rendered)
        self.assertNotIn("SUMMARY-12", rendered)
        self.assertNotIn("FULL-10", rendered)
        self.assertIn("FULL-11", rendered)
        self.assertIn("FULL-12", rendered)

    def test_past_plot_summaries_come_from_state_tracking_synopses(self) -> None:
        class StateManager:
            def get_recent_state_traces(self, current_chapter, count):
                self.args = (current_chapter, count)
                return [
                    {
                        "chapter": 1,
                        "chapter_title": "起点",
                        "chapter_synopsis": "主角离开故乡。",
                        "character_updates": [{"name": "不应注入"}],
                    },
                    {
                        "chapter": 2,
                        "trace_summary": {"本章情节": "主角抵达山门。"},
                    },
                ]

        state_manager = StateManager()
        deps = type("Deps", (), {
            "chapter_number": 3,
            "novel_name": "demo",
            "novel_manager": None,
            "sm": state_manager,
            "fm": None,
            "em": None,
            "snap_m": None,
            "fl": None,
            "novel_config": {},
            "user_hint": "",
        })()
        ctx = type("Context", (), {"chapter_number": 3, "user_hint": ""})()

        context = build_workflow_context(
            deps,
            ctx,
            {"context_fields": ["past_plot_summaries"]},
        )

        self.assertEqual(state_manager.args, (3, 8))
        self.assertEqual(
            context.past_plot_summaries,
            [
                {
                    "chapter": 1,
                    "chapter_title": "起点",
                    "chapter_synopsis": "主角离开故乡。",
                },
                {
                    "chapter": 2,
                    "chapter_title": "第2章",
                    "chapter_synopsis": "主角抵达山门。",
                },
            ],
        )

    def test_topological_order_linear(self) -> None:
        wf = _minimal_workflow()
        order = topological_order(wf)
        self.assertEqual(order[0], "n_start")
        self.assertIn("n_write", order)
        self.assertEqual(order[-1], "n_end")
        self.assertLess(order.index("n_write"), order.index("n_end"))

    def test_loop_retry_back_edge_is_valid_control_flow(self) -> None:
        wf = {
            "id": "wf_retry",
            "name": "Retry",
            "nodes": [
                {"id": "start", "type": "start", "config": {}},
                {"id": "write", "type": "write", "config": {}},
                {"id": "check", "type": "logic_check", "config": {}},
                {"id": "condition", "type": "condition", "config": {}},
                {"id": "loop", "type": "loop", "config": {}},
                {"id": "end", "type": "end", "config": {}},
            ],
            "edges": [
                {"id": "e1", "source": "start", "target": "write", "sourceHandle": "context", "targetHandle": "context"},
                {"id": "e2", "source": "write", "target": "check", "sourceHandle": "body", "targetHandle": "body"},
                {"id": "e3", "source": "check", "target": "condition", "sourceHandle": "verdict", "targetHandle": "verdict"},
                {"id": "e4", "source": "condition", "target": "loop", "sourceHandle": "fail", "targetHandle": "verdict"},
                {"id": "e5", "source": "loop", "target": "write", "sourceHandle": "retry", "targetHandle": "plan"},
                {"id": "e6", "source": "loop", "target": "end", "sourceHandle": "continue", "targetHandle": "final_output"},
            ],
        }
        ok, errors = validate_workflow(wf)
        self.assertTrue(ok, errors)
        self.assertEqual(len(topological_order(wf)), len(wf["nodes"]))

    def test_non_retry_cycle_is_rejected(self) -> None:
        wf = _minimal_workflow()
        wf["edges"].append({
            "id": "cycle",
            "source": "n_end",
            "target": "n_write",
            "sourceHandle": "final_output",
            "targetHandle": "plan",
        })
        ok, errors = validate_workflow(wf)
        self.assertFalse(ok)
        self.assertTrue(any("环路" in error for error in errors), errors)

    def test_edge_endpoint_and_style_survive_normalization(self) -> None:
        wf = _minimal_workflow()
        wf["edges"][0].update({
            "sourceHandle": "context",
            "targetHandle": "context",
            "data": {
                "lineStyle": "smoothstep",
                "animated": False,
                "strokeColor": "#ff00aa",
                "strokeWidth": 3,
                "dashStyle": "dash",
            },
        })
        edge = normalize_workflow(wf)["edges"][0]
        self.assertEqual(edge["sourceHandle"], "context")
        self.assertEqual(edge["targetHandle"], "context")
        self.assertEqual(edge["data"]["lineStyle"], "smoothstep")
        self.assertFalse(edge["data"]["animated"])
        self.assertEqual(edge["data"]["strokeColor"], "#ff00aa")
        self.assertEqual(edge["data"]["strokeWidth"], 3)


class WorkflowWriteBackStateTests(unittest.IsolatedAsyncioTestCase):
    async def test_end_write_back_marks_chapter_pending_without_state_update(self) -> None:
        class FileManager:
            def __init__(self) -> None:
                self.saved = []

            def save_chapter_file(self, chapter_number, content, version):
                self.saved.append((chapter_number, content, version))

        class NovelManager:
            def __init__(self) -> None:
                self.pending = []

            def mark_chapter_state_pending(self, novel_name, chapter_number):
                self.pending.append((novel_name, chapter_number))

        fm = FileManager()
        manager = NovelManager()
        deps = SimpleNamespace(
            novel_name="demo",
            chapter_number=4,
            fm=fm,
            novel_manager=manager,
            emit=lambda event: event,
        )
        ctx = ChapterPipelineContext(chapter_number=4, chapter_body="第四章正文")

        events = [
            event
            async for event in ChapterWorkflowEngine(manager)._step_end(
                deps,
                ctx,
                "n_end",
                {"write_back": "auto"},
            )
        ]

        self.assertEqual(fm.saved, [(4, "第四章正文", "final")])
        self.assertEqual(manager.pending, [("demo", 4)])
        self.assertTrue(events[0]["write_back"])


class OfficialEdgeStyleDefaultsTests(unittest.TestCase):
    def test_defaults_fill_missing_fields_without_overwriting_explicit_style(self) -> None:
        source = _minimal_workflow()
        source["edges"][0]["data"] = {
            "lineStyle": "straight",
            "animated": False,
            "strokeColor": "#123456",
            "dashStyle": "solid",
            "inputKey": "context",
        }

        styled = store._apply_official_edge_style_defaults(source)
        data = styled["edges"][0]["data"]

        self.assertEqual(data["lineStyle"], "straight")
        self.assertFalse(data["animated"])
        self.assertEqual(data["strokeColor"], "#123456")
        self.assertEqual(data["dashStyle"], "solid")
        self.assertEqual(data["inputKey"], "context")
        self.assertIsNot(styled, source)
        self.assertIsNot(styled["edges"][0], source["edges"][0])

    def test_defaults_are_added_to_unstyled_official_edge(self) -> None:
        styled = store._apply_official_edge_style_defaults(_minimal_workflow())
        data = styled["edges"][0]["data"]

        self.assertEqual(data["lineStyle"], "bezier")
        self.assertTrue(data["animated"])
        self.assertEqual(data["strokeColor"], "#a78bfa")
        self.assertEqual(data["dashStyle"], "dashed")


class ArtifactRestoreTests(unittest.TestCase):
    def test_capture_and_restore_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            finals = os.path.join(root, "data", "chapters", "finals")
            drafts = os.path.join(root, "data", "chapters", "drafts")
            os.makedirs(finals)
            os.makedirs(drafts)
            final_path = os.path.join(finals, "第1章.txt")
            draft_path = os.path.join(drafts, "chapter_001.txt")
            with open(final_path, "wb") as f:
                f.write(b"original-final")
            with open(draft_path, "wb") as f:
                f.write(b"original-draft")

            snap = ChapterWorkflowEngine._capture_chapter_artifacts(root, 1)
            with open(final_path, "wb") as f:
                f.write(b"mutated")
            os.remove(draft_path)
            with open(os.path.join(finals, "第1章_metadata.json"), "wb") as f:
                f.write(b'{"x":1}')

            ChapterWorkflowEngine._restore_chapter_artifacts(snap)

            with open(final_path, "rb") as f:
                self.assertEqual(f.read(), b"original-final")
            with open(draft_path, "rb") as f:
                self.assertEqual(f.read(), b"original-draft")
            self.assertFalse(os.path.exists(os.path.join(finals, "第1章_metadata.json")))

    def test_restore_missing_original_deletes_created_file(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            finals = os.path.join(root, "data", "chapters", "finals")
            os.makedirs(finals)
            path = os.path.join(finals, "第2章.txt")
            snap = ChapterWorkflowEngine._capture_chapter_artifacts(root, 2)
            self.assertIsNone(snap.get(path))
            with open(path, "wb") as f:
                f.write(b"created-by-test-run")
            ChapterWorkflowEngine._restore_chapter_artifacts(snap)
            self.assertFalse(os.path.exists(path))


class DryRunArtifactIsolationTests(unittest.TestCase):
    def test_injection_can_be_rendered_without_creating_novel_files(self) -> None:
        with tempfile.TemporaryDirectory() as novel_dir:
            path, content = save_and_read_injection_markdown(
                novel_dir,
                "WriterAgent",
                {"正文要求": "测试"},
                chapter_number=2,
                persist=False,
            )

            self.assertEqual(path, "")
            self.assertTrue(content.strip())
            self.assertFalse(os.path.exists(os.path.join(novel_dir, "data")))


class RevisionConflictTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.previous_workspace = store.WORKSPACE_ROOT
        store.WORKSPACE_ROOT = self.temp.name

    def tearDown(self) -> None:
        store.WORKSPACE_ROOT = self.previous_workspace
        self.temp.cleanup()

    def test_stale_base_revision_raises_conflict(self) -> None:
        wf = _minimal_workflow()
        wf["id"] = "custom_p0_rev"
        saved = save_custom_template(wf, create=True)
        self.assertEqual(int(saved.get("revision") or 0), 1)

        with self.assertRaises(WorkflowRevisionConflict) as ctx:
            save_custom_template({**wf, "name": "changed"}, base_revision=0)
        self.assertEqual(ctx.exception.server_revision, 1)
        self.assertEqual(ctx.exception.client_base_revision, 0)
        self.assertEqual(ctx.exception.workflow_id, "custom_p0_rev")

    def test_omit_base_revision_force_overwrite(self) -> None:
        wf = _minimal_workflow()
        wf["id"] = "custom_p0_force"
        save_custom_template(wf, create=True)
        saved = save_custom_template({**wf, "name": "forced"}, base_revision=None)
        self.assertEqual(saved.get("name"), "forced")
        self.assertGreaterEqual(int(saved.get("revision") or 0), 2)

    def test_matching_base_revision_succeeds(self) -> None:
        wf = _minimal_workflow()
        wf["id"] = "custom_p0_ok"
        v1 = save_custom_template(wf, create=True)
        v2 = save_custom_template({**wf, "name": "ok"}, base_revision=v1.get("revision"))
        self.assertEqual(v2.get("name"), "ok")
        self.assertEqual(int(v2.get("revision") or 0), int(v1.get("revision") or 0) + 1)


class NovelWorkflowDefaultTests(unittest.TestCase):
    def test_official_download_and_novel_binding_keep_edge_style(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            previous_workspace = store.WORKSPACE_ROOT
            previous_novels_root = novel_store.NOVELS_ROOT
            try:
                store.WORKSPACE_ROOT = root
                novel_store.NOVELS_ROOT = os.path.join(root, "novels")
                os.makedirs(os.path.join(novel_store.NOVELS_ROOT, "demo"), exist_ok=True)

                official = store.load_preset_template("preset_standard")
                self.assertTrue(official)
                downloaded = store.save_custom_template({
                    **official,
                    "id": "preset_standard_downloaded",
                    "preset": False,
                }, create=True)
                bound = store.bind_novel_workflow_template("demo", downloaded["id"])

                for workflow in (official, downloaded, bound):
                    self.assertTrue(workflow.get("edges"))
                    for edge in workflow.get("edges") or []:
                        data = edge.get("data") or {}
                        self.assertEqual(data.get("strokeColor"), "#a78bfa")
                        self.assertEqual(data.get("dashStyle"), "dashed")
            finally:
                store.WORKSPACE_ROOT = previous_workspace
                novel_store.NOVELS_ROOT = previous_novels_root

    def test_unbound_novel_uses_first_custom_workflow(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            previous_workspace = store.WORKSPACE_ROOT
            previous_novels_root = novel_store.NOVELS_ROOT
            try:
                store.WORKSPACE_ROOT = root
                novel_store.NOVELS_ROOT = os.path.join(root, "novels")
                os.makedirs(os.path.join(novel_store.NOVELS_ROOT, "demo"), exist_ok=True)
                wf = _minimal_workflow()
                wf["id"] = "custom_first"
                store.save_custom_template(wf, create=True)
                selected = store.get_novel_workflow("demo")
                self.assertEqual(selected.get("id"), "custom_first")
                self.assertEqual(selected.get("template_id"), "custom_first")
                binding_path = os.path.join(
                    novel_store.NOVELS_ROOT, "demo", "_novelState", "chapter_workflow_binding.json",
                )
                self.assertTrue(os.path.isfile(binding_path))
            finally:
                store.WORKSPACE_ROOT = previous_workspace
                novel_store.NOVELS_ROOT = previous_novels_root

    def test_existing_binding_not_overridden_by_newer_first_custom(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            previous_workspace = store.WORKSPACE_ROOT
            previous_novels_root = novel_store.NOVELS_ROOT
            try:
                store.WORKSPACE_ROOT = root
                novel_store.NOVELS_ROOT = os.path.join(root, "novels")
                os.makedirs(os.path.join(novel_store.NOVELS_ROOT, "demo"), exist_ok=True)
                older = _minimal_workflow()
                older["id"] = "custom_older"
                store.save_custom_template(older, create=True)
                first = store.get_novel_workflow("demo")
                self.assertEqual(first.get("template_id"), "custom_older")

                newer = _minimal_workflow()
                newer["id"] = "custom_newer"
                store.save_custom_template(newer, create=True)
                # 新模板会排到「我的工作流」第一项，但已有绑定不应被抢走
                kept = store.get_novel_workflow("demo")
                self.assertEqual(kept.get("template_id"), "custom_older")
                self.assertEqual(kept.get("id"), "custom_older")
            finally:
                store.WORKSPACE_ROOT = previous_workspace
                novel_store.NOVELS_ROOT = previous_novels_root

    def test_delete_custom_heals_stale_binding_and_resolve_falls_back(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            previous_workspace = store.WORKSPACE_ROOT
            previous_novels_root = novel_store.NOVELS_ROOT
            try:
                store.WORKSPACE_ROOT = root
                novel_store.NOVELS_ROOT = os.path.join(root, "novels")
                os.makedirs(os.path.join(novel_store.NOVELS_ROOT, "demo"), exist_ok=True)

                victim = _minimal_workflow()
                victim["id"] = "custom_victim"
                store.save_custom_template(victim, create=True)
                keep = _minimal_workflow()
                keep["id"] = "custom_keep"
                store.save_custom_template(keep, create=True)

                # 仅写绑定、不写 chapter_workflow 快照（模拟 auto_default）
                binding_path = os.path.join(
                    novel_store.NOVELS_ROOT, "demo", "_novelState", "chapter_workflow_binding.json",
                )
                os.makedirs(os.path.dirname(binding_path), exist_ok=True)
                with open(binding_path, "w", encoding="utf-8") as f:
                    f.write('{"template_id":"custom_victim","auto_default":true}')

                self.assertTrue(store.delete_custom_template("custom_victim"))
                selected = store.get_novel_workflow("demo")
                self.assertNotEqual(selected.get("template_id") or selected.get("id"), "custom_victim")
                self.assertTrue(selected.get("nodes"))

                # 前端仍携带已删除 id 时，生成解析应回退而不是抛错
                resolved = store.resolve_workflow_for_generation(
                    "demo",
                    workflow_id="custom_victim",
                )
                self.assertTrue(resolved.get("nodes"))
                self.assertNotEqual(resolved.get("id"), "custom_victim")
            finally:
                store.WORKSPACE_ROOT = previous_workspace
                novel_store.NOVELS_ROOT = previous_novels_root


class NovelWorkflowModeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.previous_workspace = store.WORKSPACE_ROOT
        self.previous_user_workspace = user_data_store.WORKSPACE_ROOT
        self.previous_novels_root = novel_store.NOVELS_ROOT
        store.WORKSPACE_ROOT = self.temp.name
        user_data_store.WORKSPACE_ROOT = self.temp.name
        novel_store.NOVELS_ROOT = os.path.join(self.temp.name, "novels")
        os.makedirs(os.path.join(novel_store.NOVELS_ROOT, "demo"), exist_ok=True)

    def tearDown(self) -> None:
        store.WORKSPACE_ROOT = self.previous_workspace
        user_data_store.WORKSPACE_ROOT = self.previous_user_workspace
        novel_store.NOVELS_ROOT = self.previous_novels_root
        self.temp.cleanup()

    def test_mode_save_updates_generation_source_and_workspace_preference(self) -> None:
        result = store.save_novel_workflow_mode("demo", "workflow")

        self.assertEqual(result.get("write_mode"), "workflow")
        self.assertTrue(result.get("preference_synced"))
        self.assertEqual(store.get_novel_workflow_mode("demo"), "workflow")
        user_data = user_data_store.load_user_data()
        preferences = (user_data.get("sections") or {}).get("preferences") or {}
        self.assertEqual(
            (preferences.get("chapter_write_modes") or {}).get("demo"),
            "workflow",
        )


class CancelKeyIsolationTests(unittest.TestCase):
    def setUp(self) -> None:
        with task_runner._cancel_lock:
            task_runner._cancel_flags.clear()
            task_runner._cancel_skip_rollback.clear()
        with task_runner._running_lock:
            task_runner._novel_running.clear()
            task_runner._live_running_chapters.clear()
            task_runner._test_running_chapters.clear()
        with task_runner._gen_status_lock:
            task_runner._gen_status.clear()

    def tearDown(self) -> None:
        self.setUp()

    def test_cancel_key_differs_for_test_and_live(self) -> None:
        self.assertEqual(task_runner.cancel_key_for("demo"), "demo")
        self.assertEqual(task_runner.cancel_key_for("demo", run_kind="test"), "demo::test")
        self.assertEqual(task_runner.cancel_key_for("demo", run_kind="dry_run"), "demo::test")

    def test_test_cancel_does_not_flag_live(self) -> None:
        task_runner.request_cancel_generation("demo", run_kind="test")
        self.assertTrue(task_runner._is_cancel_requested("demo::test"))
        self.assertFalse(task_runner._is_cancel_requested("demo"))

    def test_live_cancel_does_not_flag_test(self) -> None:
        task_runner.request_cancel_generation("demo", run_kind="live", skip_rollback=True)
        self.assertTrue(task_runner._is_cancel_requested("demo"))
        self.assertFalse(task_runner._is_cancel_requested("demo::test"))

    def test_auto_prefers_live_when_both_active(self) -> None:
        task_runner._set_running("demo", True)
        task_runner._set_test_running("demo", True, chapter_number=3)
        ok = task_runner.request_cancel_generation("demo", run_kind="auto", skip_rollback=True)
        self.assertTrue(ok)
        self.assertTrue(task_runner._is_cancel_requested("demo"))
        self.assertFalse(task_runner._is_cancel_requested("demo::test"))

    def test_auto_falls_back_to_test(self) -> None:
        task_runner._set_test_running("demo", True, chapter_number=2)
        ok = task_runner.request_cancel_generation("demo", run_kind="auto")
        self.assertTrue(ok)
        self.assertTrue(task_runner._is_cancel_requested("demo::test"))
        self.assertFalse(task_runner._is_cancel_requested("demo"))

    def test_test_running_chapter_tracking(self) -> None:
        self.assertFalse(task_runner.is_test_running("demo"))
        task_runner._set_test_running("demo", True, chapter_number=5)
        self.assertTrue(task_runner.is_test_running("demo"))
        self.assertEqual(task_runner.get_test_running_chapter("demo"), 5)
        task_runner._set_test_running("demo", False)
        self.assertFalse(task_runner.is_test_running("demo"))
        self.assertIsNone(task_runner.get_test_running_chapter("demo"))

    def test_cancel_does_not_rollback_already_completed_single_chapter(self) -> None:
        manager = mock.Mock()
        manager.is_chapter_state_updated.return_value = True
        runner = task_runner.TaskRunner(manager)
        task_runner._set_running("demo", True)
        task_runner._patch_gen_status(
            "demo",
            mode="single",
            current_chapter=3,
            current_step="done",
        )

        accepted = runner.request_cancel("demo", run_kind="live")

        self.assertFalse(accepted)
        self.assertFalse(task_runner._is_cancel_requested("demo"))

    def test_cancel_at_batch_boundary_preserves_completed_chapter(self) -> None:
        manager = mock.Mock()
        manager.is_chapter_state_updated.return_value = True
        runner = task_runner.TaskRunner(manager)
        task_runner._set_running("demo", True)
        task_runner._patch_gen_status(
            "demo",
            mode="batch",
            current_chapter=3,
            current_step="done",
        )

        accepted = runner.request_cancel("demo", run_kind="live")

        self.assertTrue(accepted)
        self.assertTrue(task_runner._is_cancel_requested("demo"))
        self.assertTrue(task_runner._should_skip_rollback("demo"))

    def test_deferred_rollback_waits_for_generation_lifecycle_to_end(self) -> None:
        manager = mock.Mock()
        order = []
        running_values = iter([True, False])

        def fake_running(_name):
            order.append("running-check")
            return next(running_values)

        def fake_rollback(*_args):
            order.append("rollback")
            return {"rolled_back_to": 2}

        with (
            mock.patch.object(task_runner, "is_running", side_effect=fake_running),
            mock.patch.object(task_runner.time, "sleep"),
            mock.patch.object(
                task_runner,
                "try_acquire_continue_prepare",
                return_value="rollback-job",
            ),
            mock.patch.object(task_runner, "release_continue_prepare"),
            mock.patch.object(
                task_runner,
                "_rollback_cancelled_chapter",
                side_effect=fake_rollback,
            ),
            mock.patch.object(task_runner, "_log_cancel_rollback"),
        ):
            task_runner._deferred_rollback_cancelled_chapter("demo", 3, manager)

        self.assertEqual(order, ["running-check", "running-check", "rollback"])


if __name__ == "__main__":
    unittest.main()
