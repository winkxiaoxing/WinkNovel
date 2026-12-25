"""Regression tests for local persistence, log tailing and rollback retention."""

from __future__ import annotations

import json
import os
import shutil
import tempfile
import unittest
from unittest import mock

from backend import novel_manager as novel_store
from backend import task_runner
from backend.workspace_maintenance import (
    build_cleanup_plan,
    cleanup_workspace,
    invalidate_workspace_report_cache,
    workspace_maintenance_report,
    workspace_usage,
)
from utils.atomic_io import (
    JsonDataCorruptionError,
    atomic_write_json,
    read_json_with_recovery,
)
from utils.file_manager import FileManager
from utils.logger import setup_logger


class AtomicJsonTests(unittest.TestCase):
    def test_invalid_primary_restores_last_good_copy(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            path = os.path.join(root, "state.json")
            atomic_write_json(path, {"version": 1})
            atomic_write_json(path, {"version": 2})
            with open(path, "w", encoding="utf-8") as stream:
                stream.write('{"broken":')

            value = read_json_with_recovery(path, {}, expected_type=dict)

            self.assertEqual(value, {"version": 1})
            self.assertEqual(
                read_json_with_recovery(path, {}, expected_type=dict),
                {"version": 1},
            )
            self.assertTrue(
                any(name.startswith("state.json.corrupt_") for name in os.listdir(root))
            )

    def test_invalid_primary_and_backup_raise_visible_error(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            path = os.path.join(root, "state.json")
            for target in (path, f"{path}.lastgood"):
                with open(target, "w", encoding="utf-8") as stream:
                    stream.write("{")
            with self.assertRaises(JsonDataCorruptionError):
                read_json_with_recovery(path, {}, expected_type=dict)


class GenerationLogTests(unittest.TestCase):
    class _Manager:
        def __init__(self, root: str):
            self.root = root

        def get_data_dir(self, _name: str) -> str:
            return self.root

    def test_incremental_tail_and_rotation_reset_contract(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            manager = self._Manager(root)
            path = os.path.join(root, "logs", "generation.jsonl")
            task_runner._log_line_counts.pop(path, None)
            for number in range(10):
                task_runner._persist_log(
                    "demo",
                    {"step": "progress", "number": number},
                    manager,
                )

            latest = task_runner.get_logs("demo", manager, since_line=0, tail=3)
            self.assertEqual(latest["total_lines"], 10)
            self.assertEqual([row["number"] for row in latest["logs"]], [7, 8, 9])
            self.assertEqual(latest["from_line"], 7)
            self.assertTrue(latest["truncated"])

            incremental = task_runner.get_logs("demo", manager, since_line=8, tail=20)
            self.assertEqual([row["number"] for row in incremental["logs"]], [8, 9])
            self.assertFalse(incremental["reset"])

            reset = task_runner.get_logs("demo", manager, since_line=99, tail=2)
            self.assertTrue(reset["reset"])
            self.assertEqual([row["number"] for row in reset["logs"]], [8, 9])

    def test_oversized_entry_is_bounded(self) -> None:
        encoded = task_runner._serialize_log_entry(
            {"step": "progress", "payload": "字" * (task_runner.MAX_LOG_ENTRY_BYTES * 2)}
        )
        self.assertLessEqual(
            len(encoded.encode("utf-8")),
            task_runner.MAX_LOG_ENTRY_BYTES,
        )


class LoggerLifecycleTests(unittest.TestCase):
    def test_repeated_manager_setup_reuses_handlers(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            path = os.path.join(root, "novel.log")
            first = setup_logger(log_file=path)
            handler_ids = [id(handler) for handler in first.handlers]
            second = setup_logger(log_file=path)
            self.assertIs(first, second)
            self.assertEqual([id(handler) for handler in second.handlers], handler_ids)
            self.assertEqual(len(second.handlers), 2)


class ChapterContentProbeTests(unittest.TestCase):
    def test_content_probe_stops_after_first_non_whitespace_chunk(self) -> None:
        stream = mock.mock_open(read_data="正文" + ("字" * 10000))

        with mock.patch("builtins.open", stream):
            self.assertTrue(novel_store._text_file_has_content("chapter.txt"))

        stream().read.assert_called_once_with(4096)


class RollbackSnapshotTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.novels_root = os.path.join(self.temp.name, "novels")
        self.patch = mock.patch.object(novel_store, "NOVELS_ROOT", self.novels_root)
        self.patch.start()
        novel_store._invalidate_novel_key_cache()
        self.manager = novel_store.NovelManager()
        self.name = "回滚测试"
        self.novel_dir = os.path.join(self.novels_root, self.name)
        self.state_dir = os.path.join(self.novel_dir, "_novelState")
        self.data_dir = os.path.join(self.novel_dir, "data")
        os.makedirs(self.state_dir, exist_ok=True)
        os.makedirs(os.path.join(self.data_dir, "chapters", "finals"), exist_ok=True)
        atomic_write_json(
            os.path.join(self.novel_dir, "meta.json"),
            {
                "name": self.name,
                "status": "in_progress",
                "completed_chapters": 2,
                "config": {"chapters": 20},
            },
        )
        self._write_state("chapter-1", "current-config")

    def tearDown(self) -> None:
        novel_store._invalidate_novel_key_cache()
        self.patch.stop()
        self.temp.cleanup()

    def _write_state(self, marker: str, config_marker: str) -> None:
        atomic_write_json(
            os.path.join(self.state_dir, "outline.json"),
            {"小说信息": {"书名": self.name}, "世界背景": "测试"},
        )
        atomic_write_json(os.path.join(self.state_dir, "chapter_outlines.json"), [])
        atomic_write_json(
            os.path.join(self.state_dir, "current_plot.json"),
            {"marker": marker},
        )
        atomic_write_json(os.path.join(self.state_dir, "block_outlines.json"), {})
        atomic_write_json(
            os.path.join(self.state_dir, "novel_config.json"),
            {"generation": {"marker": config_marker}},
        )

    def test_compressed_state_restore_keeps_current_config(self) -> None:
        self.manager.create_state_backup_for_chapter(self.name, 1)
        archive = os.path.join(
            self.data_dir,
            "backups",
            "state_by_chapter",
            "chapter_001.zip",
        )
        self.assertTrue(os.path.isfile(archive))

        self._write_state("chapter-2", "new-config")
        self.assertTrue(self.manager.restore_state_backup_for_chapter(self.name, 1))

        with open(os.path.join(self.state_dir, "current_plot.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["marker"], "chapter-1")
        with open(os.path.join(self.state_dir, "novel_config.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["generation"]["marker"], "new-config")

    def test_pending_metadata_blocks_next_chapter_even_when_final_exists(self) -> None:
        FileManager(self.data_dir).save_chapter_file(1, "第一章")
        self.assertTrue(self.manager.is_chapter_state_updated(self.name, 1))

        self.manager.mark_chapter_state_pending(self.name, 1)

        self.assertFalse(self.manager.is_chapter_state_updated(self.name, 1))
        with self.assertRaisesRegex(ValueError, "第1章"):
            self.manager.assert_can_start_chapter(self.name, 2)

    def test_generation_only_allows_next_or_latest_completed_chapter(self) -> None:
        fm = FileManager(self.data_dir)
        fm.save_chapter_file(1, "第一章")
        self.manager.mark_chapter_state_updated(self.name, 1)
        fm.save_chapter_file(2, "第二章")
        self.manager.mark_chapter_state_updated(self.name, 2)

        self.manager.assert_can_start_chapter(self.name, 2)
        self.manager.assert_can_start_chapter(self.name, 3)
        with self.assertRaisesRegex(ValueError, "回退后续章节"):
            self.manager.assert_can_start_chapter(self.name, 1)
        with self.assertRaisesRegex(ValueError, "第3章"):
            self.manager.assert_can_start_chapter(self.name, 4)

    def test_regenerating_latest_chapter_restores_previous_state_first(self) -> None:
        fm = FileManager(self.data_dir)
        fm.save_chapter_file(1, "第一章")
        self.manager.finalize_chapter_state(self.name, 1)
        self._write_state("chapter-2-applied", "latest-config")
        fm.save_chapter_file(2, "第二章")
        self.manager.finalize_chapter_state(self.name, 2)

        restored = self.manager.prepare_chapter_for_generation(self.name, 2)

        self.assertTrue(restored)
        self.assertFalse(self.manager.is_chapter_state_updated(self.name, 2))
        self.assertEqual(self.manager.get_pending_chapter_number(self.name), 2)
        with open(os.path.join(self.state_dir, "current_plot.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["marker"], "chapter-1")
        with open(os.path.join(self.state_dir, "novel_config.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["generation"]["marker"], "latest-config")

    def test_invalid_replacement_snapshot_keeps_previous_backup(self) -> None:
        previous_path = self.manager.create_state_backup_for_chapter(self.name, 1)
        with open(previous_path, "rb") as stream:
            previous_bytes = stream.read()
        self._write_state("new-state", "new-config")

        with (
            mock.patch.object(
                self.manager,
                "_validate_state_archive",
                side_effect=ValueError("simulated invalid archive"),
            ),
            self.assertRaisesRegex(ValueError, "invalid archive"),
        ):
            self.manager.create_state_backup_for_chapter(self.name, 1)

        with open(previous_path, "rb") as stream:
            self.assertEqual(stream.read(), previous_bytes)

    def test_workflow_test_context_uses_latest_updated_chapter_not_pending_body(self) -> None:
        fm = FileManager(self.data_dir)
        fm.save_chapter_file(1, "第一章")
        self.manager.mark_chapter_state_updated(self.name, 1)
        fm.save_chapter_file(2, "第二章待处理正文")
        self.manager.mark_chapter_state_pending(self.name, 2)

        context = self.manager.get_workflow_test_context(self.name)

        self.assertEqual(context["baseline_chapter"], 1)
        self.assertEqual(context["target_chapter"], 2)
        self.assertEqual(context["pending_chapter"], 2)
        self.assertTrue(context["has_completed_baseline"])

    def test_workflow_test_context_uses_initial_state_for_new_novel(self) -> None:
        context = self.manager.get_workflow_test_context(self.name)

        self.assertEqual(context["baseline_chapter"], 0)
        self.assertEqual(context["target_chapter"], 1)
        self.assertIsNone(context["pending_chapter"])
        self.assertFalse(context["has_completed_baseline"])

    def test_manual_chapter_edit_marks_completed_state_pending(self) -> None:
        fm = FileManager(self.data_dir)
        fm.save_chapter_file(1, "旧正文")
        self.manager.mark_chapter_state_updated(self.name, 1)

        self.assertTrue(self.manager.save_chapter_content(self.name, 1, "新正文"))

        self.assertFalse(self.manager.is_chapter_state_updated(self.name, 1))
        self.assertEqual(self.manager.get_pending_chapter_number(self.name), 1)

    def test_saving_unchanged_chapter_keeps_completed_state(self) -> None:
        fm = FileManager(self.data_dir)
        fm.save_chapter_file(1, "正文")
        self.manager.mark_chapter_state_updated(self.name, 1)

        self.assertTrue(self.manager.save_chapter_content(self.name, 1, "正文"))

        self.assertTrue(self.manager.is_chapter_state_updated(self.name, 1))

    def test_editing_completed_older_chapter_keeps_state_without_rollback(self) -> None:
        """中间章节允许小修正文，且不标 pending、不要求回退后续章。"""
        fm = FileManager(self.data_dir)
        fm.save_chapter_file(1, "第一章原文")
        self.manager.mark_chapter_state_updated(self.name, 1)
        fm.save_chapter_file(2, "第二章原文")
        self.manager.mark_chapter_state_updated(self.name, 2)

        self.assertTrue(self.manager.save_chapter_content(self.name, 1, "第一章改稿"))

        self.assertEqual(fm.load_final_chapter(1), "第一章改稿")
        self.assertTrue(self.manager.is_chapter_state_updated(self.name, 1))
        self.assertTrue(self.manager.is_chapter_state_updated(self.name, 2))
        self.assertIsNone(self.manager.get_pending_chapter_number(self.name))

    def test_editing_last_completed_chapter_marks_state_pending(self) -> None:
        """最后一章改动后仍标 pending，便于再跑状态更新。"""
        fm = FileManager(self.data_dir)
        fm.save_chapter_file(1, "第一章原文")
        self.manager.mark_chapter_state_updated(self.name, 1)
        fm.save_chapter_file(2, "第二章原文")
        self.manager.mark_chapter_state_updated(self.name, 2)

        self.assertTrue(self.manager.save_chapter_content(self.name, 2, "第二章改稿"))

        self.assertEqual(fm.load_final_chapter(2), "第二章改稿")
        self.assertTrue(self.manager.is_chapter_state_updated(self.name, 1))
        self.assertFalse(self.manager.is_chapter_state_updated(self.name, 2))
        self.assertEqual(self.manager.get_pending_chapter_number(self.name), 2)

    def test_negative_chapter_save_is_rejected_without_creating_file(self) -> None:
        with self.assertRaisesRegex(ValueError, "正整数"):
            self.manager.save_chapter_content(self.name, -1, "非法章节")

        self.assertFalse(os.path.exists(os.path.join(
            self.data_dir, "chapters", "finals", "第-1章.txt",
        )))

    def test_chapter_title_update_invalidates_persisted_list_cache(self) -> None:
        self.manager.save_chapter_content(self.name, 1, "正文")
        first = self.manager.list_chapters(self.name)
        self.assertEqual(first[0]["title"], "第1章")

        self.manager.upsert_chapter_display_title(self.name, 1, "新标题")
        refreshed = self.manager.list_chapters(self.name)

        self.assertEqual(refreshed[0]["title"], "新标题")

    def test_empty_planned_title_removes_stale_chapter_title(self) -> None:
        self.manager.upsert_chapter_display_title(self.name, 1, "旧规划标题")
        self.manager.upsert_chapter_display_title(self.name, 1, "")

        self.assertNotIn("1", self.manager.load_chapter_titles(self.name))

    def test_chapter_cache_detects_out_of_band_content_edits(self) -> None:
        fm = FileManager(self.data_dir)
        fm.save_chapter_file(1, "短文")
        first = self.manager.list_chapters(self.name)
        original_size = first[0]["size"]

        fm.save_chapter_file(1, "更长正文" * 100)
        refreshed = self.manager.list_chapters(self.name)

        self.assertGreater(refreshed[0]["size"], original_size)
        self.assertEqual(
            refreshed[0]["size"],
            os.path.getsize(os.path.join(fm.finals_dir, "第1章.txt")),
        )

    def test_delete_rejects_dot_segments_without_removing_workspace(self) -> None:
        sentinel = os.path.join(self.temp.name, "keep.txt")
        with open(sentinel, "w", encoding="utf-8") as stream:
            stream.write("keep")

        for invalid_name in (".", ".."):
            with self.subTest(invalid_name=invalid_name):
                with self.assertRaisesRegex(ValueError, "路径跳转符"):
                    self.manager.delete_novel(invalid_name)
                self.assertTrue(os.path.isdir(self.novel_dir))
                self.assertTrue(os.path.isfile(sentinel))

    def test_delete_rejects_workspace_symlink_pointing_outside_root(self) -> None:
        outside = os.path.join(self.temp.name, "outside")
        os.makedirs(outside)
        sentinel = os.path.join(outside, "keep.txt")
        with open(sentinel, "w", encoding="utf-8") as stream:
            stream.write("keep")
        try:
            os.symlink(outside, os.path.join(self.novels_root, "linked"))
        except OSError:
            self.skipTest("当前平台不允许创建测试符号链接")

        with self.assertRaisesRegex(ValueError, "工作区之外"):
            self.manager.delete_novel("linked")

        self.assertTrue(os.path.isfile(sentinel))
        self.assertEqual(
            [row["name"] for row in self.manager.list_novels()],
            [self.name],
        )

    def test_chapter_is_completed_only_after_verified_state_backup(self) -> None:
        fm = FileManager(self.data_dir)
        fm.save_chapter_file(1, "第一章")
        self.manager.mark_chapter_state_pending(self.name, 1)

        backup_path = self.manager.finalize_chapter_state(self.name, 1)

        self.assertTrue(os.path.isfile(backup_path))
        self.assertTrue(self.manager.is_chapter_state_updated(self.name, 1))

        fm.save_chapter_file(2, "第二章")
        self.manager.mark_chapter_state_pending(self.name, 2)
        shutil.rmtree(self.state_dir)
        with self.assertRaisesRegex(FileNotFoundError, "状态目录不存在"):
            self.manager.finalize_chapter_state(self.name, 2)
        self.assertFalse(self.manager.is_chapter_state_updated(self.name, 2))

    def test_missing_snapshot_fails_before_deleting_chapter(self) -> None:
        finals = os.path.join(self.data_dir, "chapters", "finals")
        FileManager(self.data_dir).save_chapter_file(1, "第一章")
        FileManager(self.data_dir).save_chapter_file(2, "第二章")

        with self.assertRaisesRegex(ValueError, "未删除任何章节"):
            self.manager.rollback_before_chapter(self.name, 2, window=5)

        self.assertTrue(os.path.isfile(os.path.join(finals, "第1章.txt")))
        self.assertTrue(os.path.isfile(os.path.join(finals, "第2章.txt")))

    def test_delete_chapter_uses_snapshot_without_changing_semantics(self) -> None:
        finals = os.path.join(self.data_dir, "chapters", "finals")
        FileManager(self.data_dir).save_chapter_file(1, "第一章")
        FileManager(self.data_dir).save_chapter_file(2, "第二章")
        FileManager(self.data_dir).save_chapter_file(2, "第二章修订")
        self.manager.create_state_backup_for_chapter(self.name, 1)
        self._write_state("chapter-2", "new-config")

        result = self.manager.rollback_before_chapter(self.name, 2, window=5)

        self.assertEqual(result["removed"], [2])
        self.assertEqual(result["rolled_back_to"], 1)
        self.assertTrue(os.path.isfile(os.path.join(finals, "第1章.txt")))
        self.assertFalse(os.path.exists(os.path.join(finals, "第2章.txt")))
        self.assertFalse(os.path.exists(os.path.join(finals, "第2章.txt.lastgood")))
        with open(os.path.join(self.state_dir, "current_plot.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["marker"], "chapter-1")
        with open(os.path.join(self.state_dir, "novel_config.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["generation"]["marker"], "new-config")
        rollback_root = os.path.join(
            self.data_dir,
            "backups",
            "rollback_snapshots",
        )
        archives = [name for name in os.listdir(rollback_root) if name.endswith(".zip")]
        self.assertEqual(len(archives), 1)

    def test_state_reprocessing_restores_previous_baseline_and_keeps_user_plans(self) -> None:
        self.manager.create_state_backup_for_chapter(self.name, 1)
        self._write_state("chapter-2-applied", "latest-config")
        atomic_write_json(
            os.path.join(self.state_dir, "block_outlines.json"),
            {"plan": "latest-plan"},
        )
        atomic_write_json(
            os.path.join(self.state_dir, "logic_reviews.json"),
            {"2": {"verdict": "pass"}},
        )
        self.manager.create_state_backup_for_chapter(self.name, 2)

        restored = self.manager.prepare_chapter_state_reprocessing(self.name, 2)

        self.assertTrue(restored)
        with open(os.path.join(self.state_dir, "current_plot.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["marker"], "chapter-1")
        with open(os.path.join(self.state_dir, "novel_config.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["generation"]["marker"], "latest-config")
        with open(os.path.join(self.state_dir, "block_outlines.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream), {"plan": "latest-plan"})
        with open(os.path.join(self.state_dir, "logic_reviews.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream), {"2": {"verdict": "pass"}})

    def test_state_reprocessing_fails_safely_when_previous_backup_is_missing(self) -> None:
        atomic_write_json(
            os.path.join(self.state_dir, "state_traces.json"),
            [{"chapter": 2, "trace_summary": {"主线": "已应用"}}],
        )

        with self.assertRaisesRegex(ValueError, "缺少第1章状态备份"):
            self.manager.prepare_chapter_state_reprocessing(self.name, 2)

        with open(os.path.join(self.state_dir, "current_plot.json"), encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["marker"], "chapter-1")


class WorkspaceMaintenanceTests(unittest.TestCase):
    def test_usage_counts_categorized_and_other_paths_once(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "novels"), exist_ok=True)
            with open(os.path.join(root, "novels", "chapter.txt"), "wb") as stream:
                stream.write(b"abc")
            with open(os.path.join(root, ".hidden-cache"), "wb") as stream:
                stream.write(b"12345")

            usage = workspace_usage(root)

            self.assertEqual(usage["categories"]["novels"], {"bytes": 3, "files": 1})
            self.assertEqual(usage["categories"]["other"], {"bytes": 5, "files": 1})
            self.assertEqual(usage["total_bytes"], 8)
            self.assertEqual(usage["total_files"], 2)

    def test_maintenance_report_reuses_short_lived_scan_result(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            invalidate_workspace_report_cache(root)
            usage = {
                "workspace_root": root,
                "total_bytes": 1,
                "total_files": 1,
                "categories": {},
                "policy": {},
            }
            preview = {
                "dry_run": True,
                "candidate_count": 0,
                "candidate_bytes": 0,
                "items": [],
                "failed": [],
            }
            with (
                mock.patch("backend.workspace_maintenance.workspace_usage", return_value=usage) as usage_mock,
                mock.patch("backend.workspace_maintenance.cleanup_workspace", return_value=preview) as cleanup_mock,
            ):
                first = workspace_maintenance_report(root)
                first["total_bytes"] = 99
                second = workspace_maintenance_report(root)

            self.assertEqual(second["total_bytes"], 1)
            usage_mock.assert_called_once_with(root)
            cleanup_mock.assert_called_once_with(root, dry_run=True)

    def test_cleanup_is_dry_run_by_default_and_never_targets_chapters(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            rollback_root = os.path.join(
                root,
                "novels",
                "demo",
                "data",
                "backups",
                "rollback_snapshots",
            )
            finals = os.path.join(root, "novels", "demo", "data", "chapters", "finals")
            os.makedirs(rollback_root, exist_ok=True)
            os.makedirs(finals, exist_ok=True)
            chapter = os.path.join(finals, "第1章.txt")
            with open(chapter, "w", encoding="utf-8") as stream:
                stream.write("正文")
            for index in range(12):
                path = os.path.join(rollback_root, f"snapshot_{index:02d}.zip")
                with open(path, "wb") as stream:
                    stream.write(b"x")
                os.utime(path, (index + 1, index + 1))

            plan = build_cleanup_plan(root, categories=["rollback_snapshots"])
            self.assertEqual(len(plan), 2)
            preview = cleanup_workspace(
                root,
                categories=["rollback_snapshots"],
            )
            self.assertTrue(preview["dry_run"])
            self.assertEqual(len(os.listdir(rollback_root)), 12)
            with self.assertRaises(ValueError):
                cleanup_workspace(
                    root,
                    categories=["rollback_snapshots"],
                    dry_run=False,
                )
            result = cleanup_workspace(
                root,
                categories=["rollback_snapshots"],
                dry_run=False,
                confirm=True,
            )
            self.assertEqual(result["candidate_count"], 2)
            self.assertEqual(len(os.listdir(rollback_root)), 10)
            self.assertTrue(os.path.isfile(chapter))


if __name__ == "__main__":
    unittest.main()
