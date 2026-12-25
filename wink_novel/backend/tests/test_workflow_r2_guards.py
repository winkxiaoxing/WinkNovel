"""第 2 轮护栏：prompt 去阴影、原子占位、内置默认 prompt 强度。"""

from __future__ import annotations

import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from backend import task_runner
from backend.chapter_workflow_nodes import NODE_TYPES, normalize_workflow
from backend.workflow_config import (
    normalize_node_config,
    resolve_node_prompt,
    resolve_node_prompt_messages,
    scrub_shadowed_prompt_override,
)
from backend.workflow_store import load_preset_template


class PromptDeshadowTests(unittest.TestCase):
    def test_creative_prompt_wins_over_default_override(self) -> None:
        cfg = {
            "prompt_override": "请基于上下文生成一版可编辑的内容草稿，保持信息完整、结构清晰。",
            "creative_prompt": "你是去AI味润色编辑。只输出正文，删掉机械句式。",
        }
        prompt = resolve_node_prompt(cfg, node_type="transform_agent")
        self.assertIn("去AI味", prompt)
        self.assertNotIn("可编辑的内容草稿", prompt)

    def test_explicit_user_override_still_wins(self) -> None:
        cfg = {
            "prompt_override": "用户自定义：按剧本格式输出。",
            "creative_prompt": "模板角色提示词，不应覆盖用户显式 override。",
        }
        prompt = resolve_node_prompt(cfg, node_type="transform_agent")
        self.assertIn("用户自定义", prompt)

    def test_structured_sections_are_runtime_source_of_truth(self) -> None:
        cfg = {
            "creative_prompt": "旧合并内容",
            "prompt_override": "旧 override 内容",
            "prompt_input_desc": "只读取上游正文。",
            "prompt_exec_strategy": "按证据逐项修订。",
            "prompt_output_desc": "只交付完整正文。",
        }
        prompt = resolve_node_prompt(cfg, node_type="editor_agent")
        self.assertIn("# 输入说明\n只读取上游正文。", prompt)
        self.assertIn("# 执行逻辑\n按证据逐项修订。", prompt)
        self.assertIn("# 输出说明\n只交付完整正文。", prompt)
        self.assertNotIn("旧 override", prompt)

    def test_structured_sections_map_to_system_system_user_contract(self) -> None:
        parts = resolve_node_prompt_messages({
            "prompt_input_desc": "正文：{{inputs.draft}}",
            "prompt_exec_strategy": "逐项修订。",
            "prompt_output_desc": "只输出正文。",
        }, node_type="editor_agent")
        self.assertTrue(parts["structured"])
        self.assertEqual(parts["input_prompt"], "# 输入说明\n正文：{{inputs.draft}}")
        self.assertEqual(parts["task_prompt"], "# 执行逻辑\n逐项修订。\n\n# 输出说明\n只输出正文。")
        self.assertNotIn("# 输入说明", parts["task_prompt"])

    def test_legacy_prompt_keeps_backward_compatible_user_role(self) -> None:
        parts = resolve_node_prompt_messages({"creative_prompt": "旧节点任务"})
        self.assertFalse(parts["structured"])
        self.assertEqual(parts["input_prompt"], "")
        self.assertEqual(parts["task_prompt"], "旧节点任务")

    def test_cleared_structured_sections_do_not_revive_shadowed_legacy_prompt(self) -> None:
        cfg = {
            "prompt_override": "不应复活的旧 Prompt",
            "creative_prompt": "不应复活的旧合并 Prompt",
            "prompt_input_desc": "",
            "prompt_exec_strategy": "",
            "prompt_output_desc": "",
        }
        self.assertEqual(resolve_node_prompt(cfg, node_type="editor_agent"), "")
        parts = resolve_node_prompt_messages(cfg, node_type="editor_agent")
        self.assertTrue(parts["structured"])
        self.assertIn("# 执行逻辑", parts["task_prompt"])
        self.assertIn("# 输出说明", parts["task_prompt"])
        self.assertNotIn("不应复活", parts["full_prompt"])

    def test_normalize_workflow_scrubs_shadow_for_human_final(self) -> None:
        raw = load_preset_template("preset_human_final")
        self.assertTrue(raw, "preset_human_final 应存在")
        wf = normalize_workflow(raw)
        deai = next(n for n in wf["nodes"] if n["id"] == "n_deai")
        cfg = deai["config"]
        prompt = resolve_node_prompt(cfg, node_type="transform_agent")
        self.assertIn("机械问题清单", prompt)
        self.assertIn("局部修复", prompt)
        self.assertNotIn("可编辑的内容草稿", prompt)
        normalized = normalize_node_config(cfg, node_type="transform_agent")
        self.assertIn("机械问题清单", normalized["prompt_override"])

    def test_human_final_deai_node_intent(self) -> None:
        raw = load_preset_template("preset_human_final")
        self.assertTrue(raw)
        wf = normalize_workflow(raw)
        deai = next(n for n in wf["nodes"] if n["id"] == "n_deai")
        prompt = resolve_node_prompt(deai["config"], node_type="transform_agent")
        self.assertIn("机械问题清单", prompt)
        self.assertIn("局部修复", prompt)
        self.assertIn("完整", prompt)

    def test_scrub_helper_rewrites_default_override(self) -> None:
        merged = scrub_shadowed_prompt_override(
            {
                "prompt_override": "请基于上下文生成一版可编辑的内容草稿，保持信息完整、结构清晰。",
                "creative_prompt": "角色：人味终稿编辑。只输出正文。",
            },
            node_type="transform_agent",
            user_config={"creative_prompt": "角色：人味终稿编辑。只输出正文。"},
        )
        self.assertEqual(merged["prompt_override"], merged["creative_prompt"])
        self.assertIn("人味终稿", merged["prompt_override"])


class AtomicLockTests(unittest.TestCase):
    def setUp(self) -> None:
        with task_runner._running_lock:
            task_runner._novel_running.clear()
            task_runner._live_running_chapters.clear()
            task_runner._test_running_chapters.clear()
            task_runner._workspace_exclusive_operation = None
        with task_runner._workers_lock:
            task_runner._novel_workers.clear()

    def tearDown(self) -> None:
        self.setUp()

    def test_try_acquire_running_only_one_wins(self) -> None:
        results = []

        def attempt():
            results.append(task_runner.try_acquire_running("lock_demo"))

        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(lambda _: attempt(), range(16)))
        self.assertEqual(sum(1 for x in results if x), 1)
        self.assertTrue(task_runner.is_running("lock_demo"))
        task_runner._set_running("lock_demo", False)
        self.assertFalse(task_runner.is_running("lock_demo"))

    def test_detached_range_is_running_before_worker_gets_scheduled(self) -> None:
        runner = task_runner.TaskRunner(object())

        with patch.object(task_runner.threading.Thread, "start", return_value=None):
            runner.start_generate_range_detached("range_start_demo", 3, 3)

        self.assertTrue(task_runner.is_running("range_start_demo"))

    def test_detached_single_is_running_before_worker_gets_scheduled(self) -> None:
        runner = task_runner.TaskRunner(object())

        with patch.object(task_runner.threading.Thread, "start", return_value=None):
            runner.start_generate_chapter_detached("single_start_demo", 4)

        self.assertTrue(task_runner.is_running("single_start_demo"))
        self.assertFalse(task_runner.try_acquire_workspace_operation("backup_export"))

    def test_workspace_operation_and_generation_are_mutually_exclusive(self) -> None:
        self.assertTrue(task_runner.try_acquire_workspace_operation("backup_restore"))
        self.assertTrue(task_runner.has_workspace_exclusive_operation())
        self.assertFalse(task_runner.try_acquire_running("live", 2))
        self.assertFalse(task_runner.try_acquire_test_running("test", 2))
        task_runner.release_workspace_operation("wrong-owner")
        self.assertTrue(task_runner.has_workspace_exclusive_operation())
        task_runner.release_workspace_operation("backup_restore")
        self.assertFalse(task_runner.has_workspace_exclusive_operation())
        self.assertTrue(task_runner.try_acquire_running("live", 2))

    def test_try_acquire_test_running_serializes(self) -> None:
        self.assertTrue(task_runner.try_acquire_test_running("t1", 3))
        self.assertFalse(task_runner.try_acquire_test_running("t1", 4))
        self.assertEqual(task_runner.get_test_running_chapter("t1"), 3)
        task_runner._set_test_running("t1", False)
        self.assertTrue(task_runner.try_acquire_test_running("t1", 5))

    def test_live_rejects_any_test_run_for_same_novel(self) -> None:
        self.assertTrue(task_runner.try_acquire_test_running("same", 7))
        self.assertFalse(task_runner.try_acquire_running("same", 7))
        self.assertFalse(task_runner.try_acquire_running("same", 8))

    def test_test_rejects_any_live_run_for_same_novel(self) -> None:
        self.assertTrue(task_runner.try_acquire_running("live", 4))
        self.assertFalse(task_runner.try_acquire_test_running("live", 4))
        self.assertFalse(task_runner.try_acquire_test_running("live", 5))


class BuiltinDefaultPromptStrengthTests(unittest.TestCase):
    def test_transform_default_is_role_based(self) -> None:
        prompt = NODE_TYPES["transform_agent"]["default_config"]["prompt_override"]
        self.assertIn("内容转换执行者", prompt)
        self.assertIn("禁止", prompt)

    def test_judge_default_requires_verdict(self) -> None:
        prompt = NODE_TYPES["judge_agent"]["default_config"]["prompt_override"]
        self.assertIn("verdict", prompt)
        self.assertIn("不要改写正文", prompt)


if __name__ == "__main__":
    unittest.main()
