"""Regression tests for small release-blocking backend fixes."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock

from agents import state_update_agent
from backend import main
from backend import task_runner
from backend.chapter_step_registry import (
    ChapterPipelineContext,
    step_gate,
    step_logic_check,
    step_refine,
    step_state_update,
)
from utils.atomic_io import atomic_write_json


class WorkspaceOperationEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        with task_runner._running_lock:
            task_runner._novel_running.clear()
            task_runner._live_running_chapters.clear()
            task_runner._test_running_chapters.clear()
            task_runner._workspace_exclusive_operation = None

    def tearDown(self) -> None:
        self.setUp()

    def test_actual_cleanup_rejects_active_generation_before_scanning(self) -> None:
        task_runner._set_running("busy-book", True, chapter_number=1)
        with mock.patch.object(main, "cleanup_workspace") as cleanup:
            with self.assertRaises(main.HTTPException) as caught:
                main.run_workspace_maintenance(
                    main.WorkspaceCleanupRequest(dry_run=False, confirm=True),
                )
        self.assertEqual(caught.exception.status_code, 409)
        cleanup.assert_not_called()

    def test_background_export_reserves_workspace_before_thread_start(self) -> None:
        with (
            mock.patch.object(main, "_has_running_backup_job", return_value=False),
            mock.patch.object(main, "_create_backup_job", return_value="job-1"),
            mock.patch.object(main.threading.Thread, "start", return_value=None),
        ):
            result = main.start_app_backup_export(main.AppBackupExportRequest())

        self.assertEqual(result, {"job_id": "job-1"})
        self.assertTrue(task_runner.has_workspace_exclusive_operation())
        self.assertFalse(task_runner.try_acquire_running("new-book", 1))

    def test_export_setup_failure_releases_workspace_reservation(self) -> None:
        self.assertTrue(task_runner.try_acquire_workspace_operation("backup_export"))
        with (
            mock.patch.object(main.tempfile, "mkstemp", side_effect=OSError("disk full")),
            mock.patch.object(main, "_backup_job_error") as record_error,
        ):
            main._run_export_backup_job("job-setup-failure", main.AppBackupExportRequest())

        record_error.assert_called_once()
        self.assertFalse(task_runner.has_workspace_exclusive_operation())


class ChapterNumberCursorTests(unittest.TestCase):
    def test_latest_chapter_number_uses_real_numbers_not_row_count(self) -> None:
        chapters = [
            {"chapter_number": 100},
            {"chapter_number": "102"},
            {"chapter_number": None},
            {"invalid": True},
        ]

        self.assertEqual(main._latest_chapter_number(chapters), 102)
        self.assertEqual(main._latest_chapter_number([]), 0)

    def test_lifecycle_routes_use_real_latest_chapter(self) -> None:
        class EntityManager:
            refreshed_at = None
            resolved_at = None

            def update_lifecycle_by_chapter(self, chapter, *_args):
                self.refreshed_at = chapter

            def load_entity_index(self):
                return {}

            def set_manual_lifecycle(self, _entity_id, _status, **kwargs):
                self.resolved_at = kwargs.get("resolved_chapter")
                return True

            def get_entity_card(self, _entity_id, read_only=True):
                return {
                    "lifecycle_status": "resolved",
                    "lifecycle_manual": True,
                }

        class Manager:
            def __init__(self):
                self.em = EntityManager()

            def get_novel_info(self, _name):
                return {"name": "gap-book"}

            def get_memory_instances(self, _name):
                return self.em, None, None, None, None

            def list_chapters(self, _name):
                return [{"chapter_number": 100}, {"chapter_number": 101}]

            def get_novel_config(self, _name):
                return {"memory_system": {}}

        manager = Manager()
        with mock.patch.object(main, "nm", manager):
            main.get_entities("gap-book", refresh_lifecycle=True)
            main.set_entity_lifecycle(
                "gap-book",
                "char_1",
                {"lifecycle_status": "resolved"},
            )

        self.assertEqual(manager.em.refreshed_at, 102)
        self.assertEqual(manager.em.resolved_at, 101)


class OutlineDraftTraceTests(unittest.TestCase):
    class _FailingClient:
        model = "test-model"
        timeout = 30
        max_tokens = 100
        model_series = "openai_compat"
        use_max_completion_tokens = False
        temperature = 0.7
        thinking = {}

        def iter_stream_text_parts(self, _messages):
            raise RuntimeError("simulated stream failure")

    class _Router:
        def _get_client_for_agent(self, _agent):
            return OutlineDraftTraceTests._FailingClient()

    def test_stream_failure_persists_trace_using_built_messages(self) -> None:
        messages = [
            {"role": "system", "content": "skill"},
            {"role": "system", "content": "format"},
            {"role": "user", "content": "context"},
            {"role": "user", "content": "actual task"},
        ]
        req = main.OutlineDraftBrainstormRequest(draft_id="trace-test")
        with (
            mock.patch.object(
                main,
                "_build_outline_draft_brainstorm_messages",
                return_value=(messages, {}),
            ),
            mock.patch.object(main, "DeepSeekRouterClient", return_value=self._Router()),
            mock.patch.object(main, "append_agent_trace") as append_trace,
        ):
            response = main.outline_draft_brainstorm_stream(req)

            async def consume() -> None:
                async for _chunk in response.body_iterator:
                    pass

            asyncio.run(consume())

        append_trace.assert_called_once()
        request_payload = append_trace.call_args.kwargs["request"]
        self.assertEqual(request_payload["system_prompt"], "skill\n\nformat")
        self.assertEqual(request_payload["user_text"], "actual task")


class BlockingStreamBridgeTests(unittest.TestCase):
    def test_blocking_producer_does_not_block_event_loop(self) -> None:
        producer_started = threading.Event()
        producer_finished = threading.Event()

        def source():
            producer_started.set()
            time.sleep(0.15)
            producer_finished.set()
            yield "first"
            yield "second"

        async def scenario():
            received = []

            async def consume():
                async for item in main._iterate_blocking_stream(source, buffer_size=4):
                    received.append(item)

            task = asyncio.create_task(consume())
            while not producer_started.is_set():
                await asyncio.sleep(0.001)
            await asyncio.sleep(0.02)
            # 生产者仍在 sleep 时事件循环已经继续执行，证明二者不在同一线程。
            event_loop_progressed = not producer_finished.is_set()
            await asyncio.wait_for(task, timeout=2)
            return event_loop_progressed, received

        progressed, received = asyncio.run(scenario())
        self.assertTrue(progressed)
        self.assertEqual(received, ["first", "second"])

    def test_producer_exception_is_raised_to_async_consumer(self) -> None:
        def source():
            yield "before-error"
            raise ValueError("stream failed")

        async def consume():
            async for _item in main._iterate_blocking_stream(source):
                pass

        with self.assertRaisesRegex(ValueError, "stream failed"):
            asyncio.run(consume())

    def test_cancel_closes_upstream_iterator(self) -> None:
        class CloseableSource:
            def __init__(self):
                self.started = threading.Event()
                self.closed = threading.Event()

            def __iter__(self):
                return self

            def __next__(self):
                self.started.set()
                self.closed.wait(timeout=2)
                raise StopIteration

            def close(self):
                self.closed.set()

        source = CloseableSource()

        async def scenario():
            async def consume():
                async for _item in main._iterate_blocking_stream(lambda: source):
                    pass

            task = asyncio.create_task(consume())
            while not source.started.is_set():
                await asyncio.sleep(0.001)
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            for _ in range(100):
                if source.closed.is_set():
                    return
                await asyncio.sleep(0.001)

        asyncio.run(scenario())
        self.assertTrue(source.closed.is_set())

    def test_cancel_waits_until_blocking_worker_has_finished(self) -> None:
        class CloseableSource:
            def __init__(self):
                self.started = threading.Event()
                self.closed = threading.Event()
                self.worker_finished = threading.Event()

            def __iter__(self):
                return self

            def __next__(self):
                self.started.set()
                self.closed.wait(timeout=2)
                self.worker_finished.set()
                raise StopIteration

            def close(self):
                self.closed.set()

        source = CloseableSource()

        async def scenario():
            async def consume():
                async for _item in main._iterate_blocking_stream(lambda: source):
                    pass

            task = asyncio.create_task(consume())
            while not source.started.is_set():
                await asyncio.sleep(0.001)
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            return source.worker_finished.is_set()

        self.assertTrue(asyncio.run(scenario()))


class WorkflowTemplateRouteTests(unittest.TestCase):
    def test_stats_route_precedes_dynamic_template_route(self) -> None:
        paths = [getattr(route, "path", "") for route in main.app.routes]
        self.assertLess(
            paths.index("/api/workflow-templates/stats"),
            paths.index("/api/workflow-templates/{template_id}"),
        )
        response = main.list_workflow_template_stats()
        self.assertIsInstance(response.get("stats"), dict)


class WorkflowTestContextRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        with task_runner._running_lock:
            task_runner._novel_running.clear()
            task_runner._live_running_chapters.clear()
            task_runner._test_running_chapters.clear()

    def tearDown(self) -> None:
        self.setUp()

    def test_context_endpoint_returns_server_authoritative_baseline(self) -> None:
        expected = {
            "novel_name": "demo",
            "baseline_chapter": 35,
            "target_chapter": 36,
            "pending_chapter": 36,
            "has_completed_baseline": True,
        }
        with mock.patch.object(main.nm, "get_workflow_test_context", return_value=expected):
            result = main.get_workflow_test_context("demo")
        self.assertEqual(result, expected)

    def test_test_run_ignores_legacy_chapter_scope_and_write_flags(self) -> None:
        captured = {}

        async def fake_run(novel_name, chapter_number, **kwargs):
            captured.update({
                "novel_name": novel_name,
                "chapter_number": chapter_number,
                **kwargs,
            })
            yield {"type": "done", "message": "ok"}

        async def consume(stream):
            return [item async for item in stream]

        context = {
            "novel_name": "demo",
            "baseline_chapter": 35,
            "target_chapter": 36,
            "pending_chapter": 36,
            "has_completed_baseline": True,
        }
        body = main.WorkflowTestRunRequest(
            workflow={"id": "wf", "nodes": [], "edges": []},
            dry_run=False,
            run_scope="single_node",
            target_node_id="unsafe-node",
        )
        with (
            mock.patch.object(main.nm, "get_workflow_test_context", return_value=context),
            mock.patch.object(main.runner, "run_generate_chapter", new=fake_run),
            mock.patch.object(main, "_sse_stream", side_effect=lambda stream: stream),
        ):
            asyncio.run(consume(main._workflow_test_stream("demo", body)))

        self.assertEqual(captured["chapter_number"], 36)
        self.assertTrue(captured["dry_run"])
        self.assertEqual(captured["run_scope"], "full")
        self.assertEqual(captured["target_node_id"], "")


class WorkflowTestVirtualStateTests(unittest.TestCase):
    def test_dry_run_never_falls_back_to_pending_target_chapter_body(self) -> None:
        async def consume(step, deps, ctx):
            return [
                event
                async for event in step(
                    deps,
                    ctx,
                    node_id="test-node",
                )
            ]

        for step in (step_refine, step_logic_check, step_state_update, step_gate):
            with self.subTest(step=step.__name__):
                file_manager = mock.Mock()
                deps = SimpleNamespace(
                    chapter_number=36,
                    fm=file_manager,
                    lock=threading.Lock(),
                    emit=lambda event, **_kwargs: event,
                )
                ctx = ChapterPipelineContext(chapter_number=36)
                ctx.dry_run = True

                events = asyncio.run(consume(step, deps, ctx))

                file_manager.load_final_chapter.assert_not_called()
                self.assertEqual(events[0]["type"], "error")

    def test_virtual_state_update_returns_diff_without_mutating_novel_state(self) -> None:
        state_manager = mock.Mock()
        state_manager.get_chapter_outline.return_value = {}
        file_manager = mock.Mock()
        memory_retriever = mock.Mock()
        memory_retriever.build_context_for_state_update.return_value = {
            "章节内容": "沙盒正文",
        }
        class Client:
            def call_agent_stream(self, *_args, **_kwargs):
                return json.dumps({
                    "当前剧情": {
                        "故事走向": "虚拟推进",
                        "当前地点": "测试地点",
                    },
                    "本章开篇参考": {},
                }, ensure_ascii=False)

        client = Client()

        with mock.patch.object(state_update_agent, "get_client", return_value=client):
            plot_data, full_result = state_update_agent.update_world_state(
                36,
                state_manager=state_manager,
                file_manager=file_manager,
                memory_retriever=memory_retriever,
                novel_dir="/tmp/demo",
                chapter_content="沙盒正文",
                persist_result=False,
            )

        self.assertEqual(plot_data["故事走向"], "虚拟推进")
        self.assertEqual(full_result["当前剧情"]["当前地点"], "测试地点")
        state_manager.update_current_plot.assert_not_called()
        state_manager.save_next_chapter_ref.assert_not_called()
        state_manager.append_state_trace.assert_not_called()
        self.assertEqual(
            memory_retriever.build_context_for_state_update.call_args.args[2],
            "沙盒正文",
        )
        self.assertTrue(
            memory_retriever.build_context_for_state_update.call_args.kwargs["read_only"],
        )


class PromptProjectMetadataTests(unittest.TestCase):
    def test_project_list_reads_metadata_once_and_preserves_fields(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            project_dir = os.path.join(root, "project-1")
            os.makedirs(project_dir)
            atomic_write_json(os.path.join(project_dir, "meta.json"), {
                "name": "测试工程",
                "description": "说明",
                "updated_at": "2026-07-27T10:00:00",
            })
            with mock.patch.object(main, "_prompt_projects_root", return_value=root):
                result = main.list_prompt_projects()

        self.assertEqual(result["projects"], [{
            "id": "project-1",
            "name": "测试工程",
            "description": "说明",
            "updated_at": "2026-07-27T10:00:00",
        }])

    def test_metadata_update_preserves_creation_fields(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            project_dir = os.path.join(root, "project-1")
            os.makedirs(os.path.join(project_dir, "files"))
            atomic_write_json(os.path.join(project_dir, "meta.json"), {
                "id": "project-1",
                "name": "旧名称",
                "description": "旧说明",
                "created_at": "2026-07-27T09:00:00",
                "updated_at": "2026-07-27T10:00:00",
            })
            with mock.patch.object(main, "_prompt_projects_root", return_value=root):
                result = main.update_prompt_project_meta(
                    "project-1",
                    main.PromptProjectMetaUpdateRequest(
                        name="新名称",
                        description="新说明",
                    ),
                )

        self.assertEqual(result["meta"]["created_at"], "2026-07-27T09:00:00")
        self.assertEqual(result["meta"]["name"], "新名称")
        self.assertEqual(result["meta"]["description"], "新说明")

    def test_file_save_only_touches_project_updated_at(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            project_dir = os.path.join(root, "project-1")
            os.makedirs(os.path.join(project_dir, "files"))
            meta_path = os.path.join(project_dir, "meta.json")
            atomic_write_json(meta_path, {
                "id": "project-1",
                "name": "测试工程",
                "description": "需要保留的说明",
                "created_at": "2026-07-27T09:00:00",
                "updated_at": "2026-07-27T10:00:00",
            })
            with mock.patch.object(main, "_prompt_projects_root", return_value=root):
                main.put_prompt_project_file(
                    "project-1",
                    "writer/instruction.md",
                    main.PromptProjectFileUpdateRequest(content="新内容"),
                )
            with open(meta_path, "r", encoding="utf-8") as stream:
                saved = json.load(stream)

        self.assertEqual(saved["created_at"], "2026-07-27T09:00:00")
        self.assertEqual(saved["description"], "需要保留的说明")
        self.assertEqual(saved["name"], "测试工程")


if __name__ == "__main__":
    unittest.main()
