"""剧情规划 CRUD 的事务与结构一致性回归测试。"""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from unittest import mock

from backend import main
from backend import novel_manager as novel_store
from utils.atomic_io import atomic_write_json
from utils.chapter_plan_helpers import (
    apply_outline_volume_removals,
    explicitly_allows_written_plan_update,
    extract_block_outlines_patches,
    extract_plot_plan_delete_operations,
    merge_outline_patch_full,
    merge_volume_outline_block_patch,
    parse_chapter_range,
    prune_plan_data_above_chapter_limit,
    validate_chapter_count_and_ranges,
)
from utils.state_manager import StateManager


class ChapterPlanCrudTests(unittest.TestCase):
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
        self.name = "规划测试"
        self.novel_dir = os.path.join(self.novels_root, self.name)
        self.state_dir = os.path.join(self.novel_dir, "_novelState")
        self.data_dir = os.path.join(self.novel_dir, "data")
        os.makedirs(os.path.join(self.data_dir, "chapters", "finals"), exist_ok=True)
        os.makedirs(self.state_dir, exist_ok=True)
        atomic_write_json(
            os.path.join(self.novel_dir, "meta.json"),
            {
                "name": self.name,
                "status": "outline_done",
                "completed_chapters": 0,
                "config": {"chapters": 4},
            },
        )
        self.blocks = [
            {
                "块序号": 1,
                "块标题": "启程",
                "块故事": "主角离开故乡",
                "对应章节": "第1-2章",
            },
            {
                "块序号": 2,
                "块标题": "入门",
                "块故事": "主角进入宗门",
                "对应章节": "第3-4章",
            },
        ]
        atomic_write_json(
            os.path.join(self.state_dir, "outline.json"),
            {
                "小说信息": {"书名": self.name},
                "卷结构": {
                    "第一卷": {
                        "对应章节": "第1-4章",
                        "本卷故事": "旧故事",
                        "卷剧情块": self.blocks,
                    },
                    "第二卷": {
                        "对应章节": "第5-8章",
                        "本卷故事": "后续",
                        "卷剧情块": [
                            {
                                "块序号": 1,
                                "块标题": "后续",
                                "对应章节": "第5-8章",
                            },
                        ],
                    },
                },
            },
        )
        atomic_write_json(os.path.join(self.state_dir, "current_plot.json"), {})
        atomic_write_json(os.path.join(self.state_dir, "chapter_outlines.json"), [])
        atomic_write_json(os.path.join(self.state_dir, "block_outlines.json"), {})
        self.manager.save_volume_outline(
            self.name,
            "第一卷",
            {
                "卷名": "第一卷",
                "对应章节": "第1-4章",
                "卷剧情块": self.blocks,
            },
        )
        self.manager.save_volume_outline(
            self.name,
            "第二卷",
            {
                "卷名": "第二卷",
                "对应章节": "第5-8章",
                "卷剧情块": [
                    {
                        "块序号": 1,
                        "块标题": "后续",
                        "对应章节": "第5-8章",
                    },
                ],
            },
        )
        self.main_manager_patch = mock.patch.object(main, "nm", self.manager)
        self.main_manager_patch.start()

    def tearDown(self) -> None:
        self.main_manager_patch.stop()
        novel_store._invalidate_novel_key_cache()
        self.root_patch.stop()
        self.temp.cleanup()

    def _save_first_block_plan(self) -> str:
        return self.manager.save_block_outline_entry(
            self.name,
            {
                "段落": "第1-2章",
                "章节列表": [
                    {
                        "章节号": "第1章",
                        "章节名称": "旧标题一",
                        "本章剧情": "第一章规划",
                        "规划状态": "approved",
                    },
                    {
                        "章节号": "第2章",
                        "章节名称": "旧标题二",
                        "本章剧情": "第二章规划",
                        "规划状态": "approved",
                    },
                ],
            },
            vol_key="第一卷",
            legacy_hint_key="第1-2章",
            anchor_chapter=1,
        )

    def test_combined_volume_patch_updates_both_storage_views(self) -> None:
        updated_blocks = [
            {**self.blocks[0], "块故事": "修改后的启程"},
            self.blocks[1],
        ]
        body = main.ChapterPlanManualPatchRequest(
            vol_key="第一卷",
            scope="volume",
            fields={
                "本卷故事": "新故事",
                "主角处境变化": "从凡人到外门弟子",
            },
            volume_outline={
                "卷名": "第一卷",
                "对应章节": "第1-4章",
                "卷剧情块": updated_blocks,
                "卷末悬念": "神秘来信",
            },
        )

        result = main.patch_chapter_plan_field.__wrapped__(self.name, body)

        stored = self.manager.get_volume_outlines(self.name)["第一卷"]
        world_entry = (
            StateManager(self.state_dir)
            .load_world_state()["大纲"]["卷结构"]["第一卷"]
        )
        self.assertTrue(result["success"])
        self.assertEqual(stored["卷末悬念"], "神秘来信")
        self.assertEqual(stored["卷剧情块"][0]["块故事"], "修改后的启程")
        self.assertEqual(world_entry["本卷故事"], "新故事")
        self.assertEqual(world_entry["主角处境变化"], "从凡人到外门弟子")
        self.assertEqual(world_entry["卷剧情块"][0]["块故事"], "修改后的启程")

    def test_delete_chapter_removes_card_outline_and_display_title(self) -> None:
        key = self._save_first_block_plan()
        self.manager.upsert_chapter_display_title(self.name, 1, "旧标题一")
        self.manager.upsert_chapter_display_title(self.name, 2, "旧标题二")
        body = main.ChapterPlanDeleteRequest(
            scope="chapter",
            vol_key="第一卷",
            block_index=0,
            chapter_num=1,
        )

        result = main.delete_chapter_plan_structure.__wrapped__(self.name, body)

        remaining = self.manager.get_block_outlines(self.name)[key]["章节列表"]
        chapter_outlines = StateManager(self.state_dir)._load_json(
            StateManager(self.state_dir).chapter_outlines_file,
            [],
        )
        self.assertTrue(result["success"])
        self.assertEqual([card["章节号"] for card in remaining], ["第2章"])
        self.assertFalse(any("第1章" in item for item in chapter_outlines))
        self.assertNotIn("1", self.manager.load_chapter_titles(self.name))
        self.assertEqual(self.manager.load_chapter_titles(self.name)["2"], "旧标题二")

    def test_delete_block_removes_unwritten_orphan_plans_and_returns_new_outline(self) -> None:
        key = self._save_first_block_plan()
        similarly_named_volume_key = self.manager.save_block_outline_entry(
            self.name,
            {
                "段落": "第1-2章",
                "章节列表": [
                    {
                        "章节号": "第1章",
                        "本章剧情": "相似卷名下的规划不能误删",
                    },
                ],
            },
            vol_key="第一卷续",
            legacy_hint_key="第1-2章",
            anchor_chapter=1,
        )
        self.manager.upsert_chapter_display_title(self.name, 1, "旧标题一")
        self.manager.save_chapter_plan_chat(
            self.name,
            "第一卷",
            0,
            [{"role": "user", "content": "第一块旧会话"}],
        )
        self.manager.save_chapter_plan_chat(
            self.name,
            "第一卷",
            1,
            [{"role": "user", "content": "第二块应迁移"}],
        )
        self.manager.save_workbench_plan_chat(
            self.name,
            "chapters",
            "第一卷",
            block_index=1,
            messages=[{
                "id": "second-block",
                "role": "user",
                "content": "第二块工作台会话",
            }],
            session={"chatInput": "未发送草稿"},
        )
        body = main.ChapterPlanDeleteRequest(
            scope="block",
            vol_key="第一卷",
            block_index=0,
        )

        result = main.delete_chapter_plan_structure.__wrapped__(self.name, body)

        self.assertTrue(result["success"])
        self.assertNotIn(key, self.manager.get_block_outlines(self.name))
        self.assertIn(
            similarly_named_volume_key,
            self.manager.get_block_outlines(self.name),
        )
        self.assertEqual(
            len(result["outline"]["卷结构"]["第一卷"]["卷剧情块"]),
            1,
        )
        self.assertEqual(
            result["outline"]["卷结构"]["第一卷"]["卷剧情块"][0]["块序号"],
            1,
        )
        self.assertEqual(
            result["outline"]["卷结构"]["第一卷"]["卷剧情块"][0]["对应章节"],
            "第1-4章",
        )
        self.assertNotIn("1", self.manager.load_chapter_titles(self.name))
        self.assertEqual(
            self.manager.get_chapter_plan_chat(self.name, "第一卷", 0)[0]["content"],
            "第二块应迁移",
        )
        migrated_workbench = self.manager.get_workbench_plan_chat(
            self.name,
            "chapters",
            "第一卷",
            0,
        )
        self.assertEqual(
            migrated_workbench["messages"][0]["content"],
            "第二块工作台会话",
        )
        self.assertEqual(migrated_workbench["session"]["chatInput"], "未发送草稿")

    def test_delete_unwritten_volume_keeps_contiguous_chapter_ranges(self) -> None:
        body = main.ChapterPlanDeleteRequest(
            scope="volume",
            vol_key="第一卷",
        )

        result = main.delete_chapter_plan_structure.__wrapped__(self.name, body)

        second = result["outline"]["卷结构"]["第二卷"]
        self.assertEqual(second["对应章节"], "第1-8章")
        self.assertEqual(second["卷剧情块"][0]["对应章节"], "第1-8章")
        self.assertNotIn("第一卷", self.manager.get_volume_outlines(self.name))
        self.assertEqual(
            self.manager.get_volume_outlines(self.name)["第二卷"]["对应章节"],
            "第1-8章",
        )

    def test_delete_volume_with_written_chapter_is_rejected(self) -> None:
        with open(
            os.path.join(self.data_dir, "chapters", "finals", "第1章_test.txt"),
            "w",
            encoding="utf-8",
        ) as chapter_file:
            chapter_file.write("正文")

        with self.assertRaises(main.HTTPException) as raised:
            main.delete_chapter_plan_structure.__wrapped__(
                self.name,
                main.ChapterPlanDeleteRequest(scope="volume", vol_key="第一卷"),
            )

        self.assertEqual(raised.exception.status_code, 409)
        self.assertIn("不能直接删除卷", raised.exception.detail)
        self.assertIn("第一卷", StateManager(self.state_dir).load_world_state()["大纲"]["卷结构"])

    def test_chapter_fields_are_saved_atomically_in_one_patch(self) -> None:
        body = main.ChapterPlanManualPatchRequest(
            vol_key="第一卷",
            block_index=0,
            scope="chapter",
            chapter_num=1,
            fields={
                "章节名称": "新标题",
                "本章剧情": "新剧情",
                "本章目标": "新目标",
                "章末钩子": "新钩子",
            },
        )

        result = main.patch_chapter_plan_field.__wrapped__(self.name, body)

        card = result["block_outline"]["章节列表"][0]
        self.assertEqual(card["章节名称"], "新标题")
        self.assertEqual(card["本章剧情"], "新剧情")
        self.assertEqual(card["本章目标"], "新目标")
        self.assertEqual(card["章末钩子"], "新钩子")
        self.assertEqual(self.manager.load_chapter_titles(self.name)["1"], "新标题")

    def test_volume_emotion_anchors_preserve_list_type(self) -> None:
        anchors = [
            {
                "依附价值": "同伴信任",
                "目标情绪": "失而复得",
                "对应": "卷末重逢",
            },
        ]
        body = main.ChapterPlanManualPatchRequest(
            vol_key="第一卷",
            scope="volume",
            fields={
                "本卷故事": "  更新后的卷故事  ",
                "情绪锚点": anchors,
            },
        )

        result = main.patch_chapter_plan_field.__wrapped__(self.name, body)

        entry = result["outline"]["卷结构"]["第一卷"]
        self.assertEqual(entry["本卷故事"], "更新后的卷故事")
        self.assertEqual(entry["情绪锚点"], anchors)
        self.assertIsInstance(entry["情绪锚点"], list)

    def test_volume_emotion_anchors_accept_frontend_json_text(self) -> None:
        body = main.ChapterPlanManualPatchRequest(
            vol_key="第一卷",
            scope="volume",
            field="情绪锚点",
            value='[{"目标情绪": "压抑后释放", "对应": "卷末反击"}]',
        )

        result = main.patch_chapter_plan_field.__wrapped__(self.name, body)

        anchors = result["outline"]["卷结构"]["第一卷"]["情绪锚点"]
        self.assertEqual(
            anchors,
            [{"目标情绪": "压抑后释放", "对应": "卷末反击"}],
        )
        self.assertIsInstance(anchors, list)

    def test_outline_patch_recursively_preserves_unmentioned_fields(self) -> None:
        outline = {
            "小说信息": {
                "书名": "旧书名",
                "类型": "玄幻",
                "总章节数": 8,
            },
            "世界背景": {
                "世界运行规则": "旧规则",
                "嵌套": {"保留项": "保留", "修改项": "旧值"},
            },
            "卷结构": {
                "第一卷": {
                    "本卷故事": "旧故事",
                    "扩展": {"保留项": "卷内保留", "修改项": "旧值"},
                },
            },
        }

        merged = merge_outline_patch_full(
            outline,
            {
                "小说信息": {"总章节数": 12},
                "世界背景": {"嵌套": {"修改项": "新值"}},
                "卷结构": {
                    "第一卷": {"扩展": {"修改项": "卷内新值"}},
                },
            },
        )

        self.assertEqual(merged["小说信息"]["书名"], "旧书名")
        self.assertEqual(merged["小说信息"]["类型"], "玄幻")
        self.assertEqual(merged["小说信息"]["总章节数"], 12)
        self.assertEqual(merged["世界背景"]["世界运行规则"], "旧规则")
        self.assertEqual(merged["世界背景"]["嵌套"]["保留项"], "保留")
        self.assertEqual(merged["世界背景"]["嵌套"]["修改项"], "新值")
        self.assertEqual(
            merged["卷结构"]["第一卷"]["扩展"],
            {"保留项": "卷内保留", "修改项": "卷内新值"},
        )

    def test_save_world_state_propagates_write_failure(self) -> None:
        state_manager = StateManager(self.state_dir)
        state = state_manager.load_world_state()

        with mock.patch.object(
            state_manager,
            "_save_json",
            side_effect=OSError("disk full"),
        ):
            with self.assertRaisesRegex(OSError, "disk full"):
                state_manager.save_world_state(state)

    def test_multi_target_protocol_normalizes_and_deduplicates(self) -> None:
        parsed = {
            "operations": [
                {
                    "op": "delete",
                    "scope": "chapter",
                    "vol_key": "第一卷",
                    "block_index": 0,
                    "chapter_num": 2,
                },
                {
                    "op": "delete",
                    "scope": "chapter",
                    "vol_key": "第一卷",
                    "block_index": 0,
                    "chapter_num": 2,
                },
                {"op": "delete", "scope": "unknown", "vol_key": "第一卷"},
            ],
            "block_outlines_patches": [
                {
                    "vol_key": "第一卷",
                    "block_index": 0,
                    "block_outline": {
                        "段落": "第1-2章",
                        "章节列表": [{"章节号": "第2章", "本章剧情": "批量规划"}],
                    },
                },
                {"vol_key": "", "block_index": 1, "block_outline": {"章节列表": [{}]}},
            ],
        }

        operations = extract_plot_plan_delete_operations(parsed, {})
        patches = extract_block_outlines_patches(parsed, {})

        self.assertEqual(len(operations), 1)
        self.assertEqual(operations[0]["chapter_num"], 2)
        self.assertEqual(len(patches), 1)
        self.assertEqual(patches[0]["vol_key"], "第一卷")
        self.assertEqual(patches[0]["block_index"], 0)

    def test_chapter_count_range_validation_rejects_overlap(self) -> None:
        state = StateManager(self.state_dir).load_world_state()
        outline = state["大纲"]
        outlines = self.manager.get_volume_outlines_resolved(self.name)
        self.assertEqual(
            validate_chapter_count_and_ranges(outline, outlines, []),
            8,
        )
        broken = json.loads(json.dumps(outlines, ensure_ascii=False))
        broken["第二卷"]["对应章节"] = "第4-8章"
        broken["第二卷"]["卷剧情块"][0]["对应章节"] = "第4-8章"
        with self.assertRaisesRegex(ValueError, "重叠或断档"):
            validate_chapter_count_and_ranges(outline, broken, [])

    def test_resolved_volume_outlines_self_heal_without_writing_on_get(self) -> None:
        atomic_write_json(
            os.path.join(self.state_dir, "volume_outlines.json"),
            {
                "第一卷": {
                    "卷名": "第一卷",
                    "对应章节": "第1-4章",
                    "卷剧情块": [],
                },
                "已删除卷": {
                    "卷名": "已删除卷",
                    "对应章节": "第9-10章",
                    "卷剧情块": [{"对应章节": "第9-10章"}],
                },
            },
        )

        resolved = self.manager.get_volume_outlines_resolved(self.name)
        stored = self.manager.get_volume_outlines(self.name)

        self.assertTrue(resolved["第一卷"]["卷剧情块"])
        self.assertIn("第二卷", resolved)
        self.assertNotIn("已删除卷", resolved)
        self.assertEqual(stored["第一卷"]["卷剧情块"], [])
        self.assertNotIn("第二卷", stored)
        self.assertIn("已删除卷", stored)

    def test_plan_agent_chat_files_do_not_collide_for_sanitized_volume_names(self) -> None:
        first = "第一卷/上"
        second = "第一卷:上"
        self.manager.save_workbench_plan_chat(
            self.name,
            "blocks",
            first,
            messages=[{"id": "one", "role": "user", "content": "第一份"}],
        )
        self.manager.save_workbench_plan_chat(
            self.name,
            "blocks",
            second,
            messages=[{"id": "two", "role": "user", "content": "第二份"}],
        )

        first_chat = self.manager.get_workbench_plan_chat(self.name, "blocks", first)
        second_chat = self.manager.get_workbench_plan_chat(self.name, "blocks", second)

        self.assertEqual(first_chat["messages"][0]["content"], "第一份")
        self.assertEqual(second_chat["messages"][0]["content"], "第二份")

    def test_multi_block_patch_orders_new_blocks_by_declared_sequence(self) -> None:
        merged = merge_volume_outline_block_patch(
            {
                "卷剧情块": [
                    {"块序号": 1, "块标题": "第一块", "对应章节": "第1-2章"},
                    {"块序号": 3, "块标题": "第三块", "对应章节": "第5-6章"},
                ],
            },
            {
                "卷剧情块": [
                    {"块序号": 2, "块标题": "新第二块", "对应章节": "第3-4章"},
                ],
            },
        )

        self.assertEqual(
            [block["块序号"] for block in merged["卷剧情块"]],
            [1, 2, 3],
        )

    def test_chapter_range_parser_ignores_volume_and_word_count_numbers(self) -> None:
        self.assertEqual(parse_chapter_range("修改第1卷第10章"), (10, 10))
        self.assertEqual(parse_chapter_range("第20章，目标3000字"), (20, 20))
        self.assertEqual(parse_chapter_range("第20-23章，目标3000字"), (20, 23))

    def test_volume_removal_absorbs_range_into_neighbor(self) -> None:
        outline = StateManager(self.state_dir).load_world_state()["大纲"]

        merged, removed = apply_outline_volume_removals(outline, ["第二卷"])

        self.assertEqual(removed, ["第二卷"])
        self.assertEqual(merged["卷结构"]["第一卷"]["对应章节"], "第1-8章")
        self.assertEqual(
            merged["卷结构"]["第一卷"]["卷剧情块"][-1]["对应章节"],
            "第3-8章",
        )

    def test_written_plan_override_requires_explicit_authorization(self) -> None:
        self.assertFalse(explicitly_allows_written_plan_update("分析已写的第1章"))
        self.assertFalse(explicitly_allows_written_plan_update("规划第1-5章"))
        self.assertTrue(
            explicitly_allows_written_plan_update("请覆盖已写章节的章节规划"),
        )

    def test_prune_plan_data_above_chapter_limit(self) -> None:
        plans, outlines, titles, removed = prune_plan_data_above_chapter_limit(
            {
                "第一卷|第1-6章": {
                    "段落": "第1-6章",
                    "章节列表": [
                        {"章节号": "第4章", "本章剧情": "保留"},
                        {"章节号": "第6章", "本章剧情": "越界"},
                    ],
                },
                "旧卷|第8-9章": {
                    "段落": "第8-9章",
                    "章节列表": [],
                },
            },
            [{"第4章": {}}, {"第6章": {}}],
            {"4": "保留", "6": "越界"},
            4,
        )

        self.assertEqual(
            [card["章节号"] for card in plans["第一卷|第1-6章"]["章节列表"]],
            ["第4章"],
        )
        self.assertNotIn("旧卷|第8-9章", plans)
        self.assertEqual(outlines, [{"第4章": {}}])
        self.assertEqual(titles, {"4": "保留"})
        self.assertGreaterEqual(removed, 3)


if __name__ == "__main__":
    unittest.main()
