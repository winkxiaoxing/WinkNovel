"""拆书续写的数据边界、就绪判定与任务互斥回归测试。"""

from __future__ import annotations

import asyncio
import os
import tempfile
import unittest
from unittest import mock

from fastapi import HTTPException, Request, Response

from backend import main
from backend import novel_manager as novel_store
from backend import task_runner
from core import llm_registry


class ContinueProjectStorageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.novels_root = os.path.join(self.temp.name, "novels")
        self.root_patch = mock.patch.object(
            novel_store,
            "NOVELS_ROOT",
            self.novels_root,
        )
        self.root_patch.start()
        novel_store._invalidate_novel_key_cache()
        self.manager = novel_store.NovelManager()
        self.name = "续写回归测试"
        self.manager.create_continue_project(self.name)

    def tearDown(self) -> None:
        novel_store._invalidate_novel_key_cache()
        self.root_patch.stop()
        self.temp.cleanup()

    def test_unheaded_text_uses_next_available_chapter_number(self) -> None:
        parsed = self.manager.split_chapters_from_text(
            "没有章节标题的正文",
            fallback_start=7,
        )
        self.assertEqual(parsed[0]["chapter_number"], 7)

    def test_duplicate_import_is_idempotent_and_preserves_continue_settings(self) -> None:
        row = {"chapter_number": 1, "title": "第一章", "content": "正文"}
        first = self.manager.import_continue_chapters(self.name, [row])
        self.manager.save_continue_batch_size(self.name, 9)

        second = self.manager.import_continue_chapters(self.name, [row])
        meta = self.manager.get_novel_info(self.name)

        self.assertEqual(first["imported"], 1)
        self.assertEqual(second["imported"], 0)
        self.assertEqual(second["skipped"], 1)
        self.assertEqual(second["total_chapters"], 1)
        self.assertEqual(meta["continue_meta"]["batch_size"], 9)

    def test_duplicate_numbers_in_one_import_are_rejected_before_writing(self) -> None:
        with self.assertRaisesRegex(ValueError, "重复章节号"):
            self.manager.import_continue_chapters(
                self.name,
                [
                    {"chapter_number": 1, "content": "第一个版本"},
                    {"chapter_number": 1, "content": "第二个版本"},
                ],
                replace=True,
            )

        self.assertEqual(self.manager.list_chapters(self.name), [])

    def test_blank_placeholder_does_not_make_import_step_ready(self) -> None:
        self.manager.create_continue_prep_chapter(self.name, 1)

        readiness = self.manager.compute_continue_readiness(
            self.name,
            agents_configured=True,
        )
        steps = {row["key"]: row for row in readiness["steps"]}

        self.assertEqual(readiness["imported_count"], 0)
        self.assertFalse(steps["chapters_imported"]["done"])

    def test_generated_chapter_is_not_reclassified_as_imported_source(self) -> None:
        self.manager.import_continue_chapters(
            self.name,
            [{"chapter_number": 1, "title": "第一章", "content": "来源正文"}],
        )
        self.manager.update_meta(
            self.name,
            {"continue_meta": {"readiness_baseline_max_chapter": 1}},
        )
        self.manager.save_chapter_content(self.name, 2, "后来生成的续写正文")

        rows = self.manager.list_chapters(self.name)
        by_number = {row["chapter_number"]: row for row in rows}

        self.assertEqual(self.manager.list_imported_chapter_numbers(self.name), [1])
        self.assertTrue(by_number[1]["continue_source"])
        self.assertFalse(by_number[2]["continue_source"])
        digest = self.manager.build_imported_chapter_digest(self.name, 1, 2)
        self.assertIn("来源正文", digest)
        self.assertNotIn("后来生成的续写正文", digest)

    def test_chinese_fullwidth_headings_and_preface_are_preserved(self) -> None:
        parsed = self.manager.split_chapters_from_text(
            "序章\n这里是序章内容\n第一章 开始\n这是第一章正文\n第２章 继续\n这是第二章正文"
        )

        self.assertEqual([row["chapter_number"] for row in parsed], [1, 2])
        self.assertIn("序章", parsed[0]["content"])
        self.assertIn("第一章正文", parsed[0]["content"])
        self.assertEqual(parsed[1]["title"], "第2章 继续")

    def test_sparse_import_digest_only_reads_existing_source_chapters(self) -> None:
        self.manager.import_continue_chapters(
            self.name,
            [
                {"chapter_number": 1, "content": "第一章"},
                {"chapter_number": novel_store.CONTINUE_MAX_CHAPTER_NUMBER, "content": "末章"},
            ],
        )
        with mock.patch.object(
            self.manager,
            "get_chapter_content",
            wraps=self.manager.get_chapter_content,
        ) as get_content:
            digest = self.manager.build_imported_chapter_digest(
                self.name,
                1,
                novel_store.CONTINUE_MAX_CHAPTER_NUMBER,
            )

        self.assertIn("第一章", digest)
        self.assertIn("末章", digest)
        self.assertEqual(get_content.call_count, 2)

    def test_readiness_is_read_only_and_does_not_overwrite_creative_progress(self) -> None:
        self.manager.import_continue_chapters(
            self.name,
            [{"chapter_number": 1, "content": "来源正文"}],
        )
        self.manager.mark_chapter_state_updated(self.name, 1)
        self.manager.save_chapter_content(self.name, 2, "续写正文")
        self.manager.mark_chapter_state_updated(self.name, 2)

        with mock.patch.object(self.manager, "update_meta") as update_meta:
            readiness = self.manager.compute_continue_readiness(
                self.name,
                agents_configured=False,
            )
        update_meta.assert_not_called()

        self.manager.sync_continue_project_shelf_meta(
            self.name,
            readiness=readiness,
        )
        self.assertEqual(
            self.manager.get_novel_info(self.name)["completed_chapters"],
            2,
        )

    def test_import_after_creative_generation_is_rejected_without_changes(self) -> None:
        self.manager.import_continue_chapters(
            self.name,
            [{"chapter_number": 1, "content": "来源正文"}],
        )
        self.manager.save_chapter_content(self.name, 2, "续写正文")

        with self.assertRaisesRegex(ValueError, "先回退创作章节"):
            self.manager.import_continue_chapters(
                self.name,
                [{"chapter_number": 1, "content": "替换来源"}],
                replace=True,
            )
        self.assertEqual(
            self.manager.get_chapter_content(self.name, 1),
            "来源正文",
        )

    def test_rollback_removes_source_identity_before_reusing_chapter_number(self) -> None:
        self.manager.import_continue_chapters(
            self.name,
            [
                {"chapter_number": 1, "content": "来源一"},
                {"chapter_number": 2, "content": "来源二"},
            ],
        )
        self.manager.finalize_chapter_state(self.name, 1)
        self.manager.finalize_chapter_state(self.name, 2)

        self.manager.rollback_before_chapter(self.name, 2)
        self.manager.save_chapter_content(self.name, 2, "新生成的第二章")

        rows = {
            row["chapter_number"]: row
            for row in self.manager.list_chapters(self.name)
        }
        self.assertFalse(rows[2]["continue_source"])
        self.assertEqual(self.manager.list_imported_chapter_numbers(self.name), [1])

    def test_import_failure_rolls_back_all_chapter_writes(self) -> None:
        original_save = novel_store.FileManager.save_chapter_metadata

        def fail_second(file_manager, chapter_number, metadata):
            if int(chapter_number) == 2:
                raise OSError("simulated disk failure")
            return original_save(file_manager, chapter_number, metadata)

        with mock.patch.object(
            novel_store.FileManager,
            "save_chapter_metadata",
            new=fail_second,
        ):
            with self.assertRaisesRegex(OSError, "simulated disk failure"):
                self.manager.import_continue_chapters(
                    self.name,
                    [
                        {"chapter_number": 1, "content": "第一章"},
                        {"chapter_number": 2, "content": "第二章"},
                    ],
                )

        self.assertEqual(self.manager.list_chapters(self.name), [])

    def test_create_failure_removes_owned_partial_workspace(self) -> None:
        failed_name = "创建失败可重试"
        original_write = novel_store.atomic_write_json

        def fail_meta(path, value, *args, **kwargs):
            if str(path).endswith(os.path.join(failed_name, "meta.json")):
                raise OSError("simulated meta failure")
            return original_write(path, value, *args, **kwargs)

        with mock.patch.object(novel_store, "atomic_write_json", side_effect=fail_meta):
            with self.assertRaisesRegex(OSError, "simulated meta failure"):
                self.manager.create_continue_project(failed_name)

        self.assertFalse(os.path.exists(os.path.join(self.novels_root, failed_name)))
        self.assertEqual(
            self.manager.create_continue_project(failed_name)["name"],
            failed_name,
        )

    def test_source_edit_rebuilds_world_state_before_replaying(self) -> None:
        self.manager.import_continue_chapters(
            self.name,
            [
                {"chapter_number": 1, "content": "旧第一章"},
                {"chapter_number": 2, "content": "旧第二章"},
            ],
        )
        state_manager = novel_store.StateManager(novel_store._state_path(self.name))
        for number in (1, 2):
            state = state_manager.load_world_state()
            current_plot = dict(state.get("当前剧情") or {})
            current_plot["test_applied"] = list(
                current_plot.get("test_applied") or []
            ) + [f"old-{number}"]
            state["当前剧情"] = current_plot
            state_manager.save_world_state(state)
            self.manager.finalize_chapter_state(self.name, number)

        self.manager.save_chapter_content(self.name, 1, "新第一章")
        seen_before_update = []

        def fake_update(chapter_number, *, state_manager, **_kwargs):
            state = state_manager.load_world_state()
            current_plot = dict(state.get("当前剧情") or {})
            seen_before_update.append(list(current_plot.get("test_applied") or []))
            current_plot["test_applied"] = list(
                current_plot.get("test_applied") or []
            ) + [
                f"new-{chapter_number}"
            ]
            state["当前剧情"] = current_plot
            state_manager.save_world_state(state)
            return None, {}

        with mock.patch.object(task_runner, "update_world_state", side_effect=fake_update):
            events = list(
                task_runner.TaskRunner(self.manager).sync_continue_imported_state(
                    self.name,
                    batch_size=2,
                )
            )

        self.assertEqual(seen_before_update[0], [])
        self.assertEqual(seen_before_update[1], ["new-1"])
        self.assertEqual(events[-1]["type"], "done")

    def test_backend_rejects_formal_generation_before_continue_readiness(self) -> None:
        with mock.patch.object(main, "nm", self.manager):
            with self.assertRaises(HTTPException) as raised:
                main._assert_chapter_generation_allowed(self.name, 1)

        self.assertEqual(raised.exception.status_code, 409)
        self.assertIn("续写准备", str(raised.exception.detail))


class ContinuePrepareTaskLockTests(unittest.TestCase):
    def setUp(self) -> None:
        with task_runner._running_lock:
            task_runner._novel_running.clear()
            task_runner._live_running_chapters.clear()
            task_runner._test_running_chapters.clear()
            task_runner._continue_prepare_jobs.clear()
            task_runner._workspace_exclusive_operation = None

    def tearDown(self) -> None:
        self.setUp()

    def test_prepare_task_blocks_other_project_writers_and_supports_cancel(self) -> None:
        job_id = task_runner.try_acquire_continue_prepare("book", "同步状态记录")
        self.assertTrue(job_id)
        self.assertFalse(task_runner.try_acquire_continue_prepare("book", "反推剧情规划"))
        self.assertFalse(task_runner.try_acquire_running("book", 2))
        self.assertFalse(task_runner.try_acquire_test_running("book", 2))

        cancelled = task_runner.request_cancel_continue_prepare("book")
        self.assertTrue(cancelled["cancel_requested"])
        self.assertTrue(task_runner.is_continue_prepare_cancel_requested("book"))

        task_runner.release_continue_prepare("book", "同步状态记录", job_id)
        self.assertIsNone(task_runner.get_continue_prepare_job("book"))
        self.assertTrue(task_runner.try_acquire_running("book", 2))

    def test_late_release_cannot_remove_new_same_kind_job(self) -> None:
        old_job_id = task_runner.try_acquire_continue_prepare("book", "同步状态记录")
        task_runner.release_continue_prepare("book", "同步状态记录", old_job_id)
        new_job_id = task_runner.try_acquire_continue_prepare("book", "同步状态记录")

        task_runner.release_continue_prepare("book", "同步状态记录", old_job_id)

        active = task_runner.get_continue_prepare_job("book")
        self.assertEqual(active["id"], new_job_id)

    @staticmethod
    def _request(method: str, path: str) -> Request:
        return Request({
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": method,
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("utf-8"),
            "query_string": b"",
            "headers": [],
            "client": ("127.0.0.1", 12345),
            "server": ("127.0.0.1", 8000),
        })

    def test_active_prepare_task_blocks_cross_window_novel_mutation(self) -> None:
        async def allowed(_request: Request) -> Response:
            return Response(status_code=200, content="ok")

        self.assertTrue(
            task_runner.try_acquire_continue_prepare("book", "同步状态记录")
        )
        response = asyncio.run(
            main.protect_workflow_pet_origin(
                self._request("PUT", "/api/novels/book/chapters/1"),
                allowed,
            )
        )
        self.assertEqual(response.status_code, 409)

    def test_active_prepare_task_does_not_block_read_only_novel_request(self) -> None:
        async def allowed(_request: Request) -> Response:
            return Response(status_code=200, content="ok")

        self.assertTrue(
            task_runner.try_acquire_continue_prepare("book", "同步状态记录")
        )
        response = asyncio.run(
            main.protect_workflow_pet_origin(
                self._request("GET", "/api/novels/book/chapters"),
                allowed,
            )
        )
        self.assertEqual(response.status_code, 200)


class ContinueModelReadinessTests(unittest.TestCase):
    def test_removed_global_model_is_not_reported_as_configured(self) -> None:
        config = {"llm": {"agent_models": {"*": "removed-model"}}}
        with (
            mock.patch.object(llm_registry, "_read_json_cfg", return_value=config),
            mock.patch.object(llm_registry, "get_model_config", return_value=None),
        ):
            self.assertFalse(llm_registry.continue_agents_fully_configured({}))

    def test_existing_global_model_is_reported_as_configured(self) -> None:
        config = {"llm": {"agent_models": {"*": "active-model"}}}
        with (
            mock.patch.object(llm_registry, "_read_json_cfg", return_value=config),
            mock.patch.object(
                llm_registry,
                "get_model_config",
                return_value={"id": "active-model"},
            ),
        ):
            self.assertTrue(llm_registry.continue_agents_fully_configured({}))


if __name__ == "__main__":
    unittest.main()
