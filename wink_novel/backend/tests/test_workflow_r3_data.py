"""第三轮数据安全护栏：workspace 真相源、迁移幂等、冲突与损坏保护。"""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import unittest
from types import SimpleNamespace

from backend import workflow_user_data_store as store
from backend.document_slot_manager import DocumentSlotManager
from backend.chapter_step_registry import ChapterPipelineContext
from backend.chapter_workflow_nodes import normalize_workflow
from backend.run_history_store import RunHistoryStore, RunRecord
from backend.workflow_engine import ChapterWorkflowEngine, _persistable_events
from backend.workflow_config import resolve_node_prompt_messages
from backend.workflow_quality import (
    OFFICIAL_NODE_TASKS,
    PROMPT_VERSION,
    audit_official_workflow,
    enrich_official_workflow,
)
from backend.workflow_store import get_preset_ids, load_preset_template
from core.llm_agent_messages import resolve_agent_messages, resolve_coze_user_content


class WorkflowUserDataTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.previous_workspace = store.WORKSPACE_ROOT
        store.WORKSPACE_ROOT = self.temp.name

    def tearDown(self) -> None:
        store.WORKSPACE_ROOT = self.previous_workspace
        self.temp.cleanup()

    def _local_payload(self) -> dict:
        return {
            "snippets": [{"id": "snippet_demo", "name": "片段", "nodes": [], "edges": []}],
            "asset_folders": {
                "folders": [{"id": "folder_a", "name": "人物", "color": "#fff"}],
                "assignments": {"asset_a": "folder_a"},
            },
            "workflow_groups": {
                "groups": [{"id": "group_a", "name": "日更", "color": "#000"}],
                "assignments": {"workflow_a": "group_a"},
                "favorites": ["workflow_a"],
            },
            "activity": {"recent": [{"id": "workflow_a", "at": "2026-01-01T00:00:00Z"}]},
            "drafts": {"workflow_a": {"savedAt": 10, "snapshot": "{}"}},
            "preferences": {
                "hidden_official": {"presets": ["preset_a"], "assets": [], "nodes": []},
                "deleted_catalog_templates": ["preset_b"],
                "chapter_write_modes": {"demo": "workflow"},
            },
        }

    def test_bootstrap_accepts_iso_draft_saved_at(self) -> None:
        payload = self._local_payload()
        payload["drafts"] = {
            "workflow_iso": {
                "savedAt": "2026-07-24T07:05:56Z",
                "snapshot": "{\"id\":\"workflow_iso\"}",
            }
        }
        result = store.bootstrap_user_data(payload)
        draft = result["sections"]["drafts"]["workflow_iso"]
        self.assertEqual(draft["snapshot"], "{\"id\":\"workflow_iso\"}")
        self.assertIsInstance(draft["savedAt"], int)
        self.assertGreater(draft["savedAt"], 1_700_000_000_000)

    def test_bootstrap_migrates_all_business_sections(self) -> None:
        result = store.bootstrap_user_data(self._local_payload())
        sections = result["sections"]
        self.assertEqual(sections["snippets"][0]["id"], "snippet_demo")
        self.assertEqual(sections["asset_folders"]["assignments"]["asset_a"], "folder_a")
        self.assertIn("workflow_a", sections["workflow_groups"]["favorites"])
        self.assertEqual(sections["preferences"]["chapter_write_modes"]["demo"], "workflow")
        self.assertTrue(os.path.isfile(os.path.join(self.temp.name, "workflow_data", "manifest.json")))
        self.assertTrue(result.get("migration", {}).get("backup"))

    def test_bootstrap_is_idempotent(self) -> None:
        payload = self._local_payload()
        first = store.bootstrap_user_data(payload)
        second = store.bootstrap_user_data(payload)
        self.assertEqual(len(first["sections"]["snippets"]), 1)
        self.assertEqual(len(second["sections"]["snippets"]), 1)
        self.assertNotIn("migration", second)

    def test_conflicting_local_object_is_preserved_as_copy(self) -> None:
        original = self._local_payload()
        store.bootstrap_user_data(original)
        changed = self._local_payload()
        changed["snippets"][0]["name"] = "另一窗口版本"
        result = store.bootstrap_user_data(changed)
        snippets = result["sections"]["snippets"]
        self.assertEqual(len(snippets), 2)
        self.assertTrue(any(item.get("migration_conflict_of") == "snippet_demo" for item in snippets))

    def test_section_revision_conflict_does_not_overwrite(self) -> None:
        data = store.load_user_data()
        revision = data["section_revisions"]["snippets"]
        store.update_section("snippets", [{"id": "one"}], base_revision=revision)
        with self.assertRaises(store.WorkflowDataRevisionConflict):
            store.update_section("snippets", [{"id": "stale"}], base_revision=revision)
        current = store.load_user_data()["sections"]["snippets"]
        self.assertEqual(current, [{"id": "one"}])

    def test_corrupt_json_is_reported_and_not_replaced(self) -> None:
        store.load_user_data()
        path = os.path.join(self.temp.name, "workflow_data", "user_data.json")
        with open(path, "w", encoding="utf-8") as file:
            file.write('{"broken":')
        with self.assertRaises(store.WorkflowDataCorruption):
            store.bootstrap_user_data(self._local_payload())
        with open(path, "r", encoding="utf-8") as file:
            self.assertEqual(file.read(), '{"broken":')
        health = store.workflow_data_health()
        self.assertIn("workflow_data/user_data.json", health["corrupt_files"])

    def test_export_has_checksum_and_excludes_runs_by_default(self) -> None:
        store.bootstrap_user_data(self._local_payload())
        package = store.export_workflow_data()
        self.assertEqual(package["format"], "winknovel-workflow-data")
        self.assertTrue(package["checksum"])
        self.assertNotIn("runs", package)

    def test_export_refuses_to_hide_corrupt_business_file(self) -> None:
        store.load_user_data()
        root = os.path.join(self.temp.name, "workflows")
        os.makedirs(root, exist_ok=True)
        with open(os.path.join(root, "broken.json"), "w", encoding="utf-8") as file:
            file.write('{"broken":')
        with self.assertRaises(store.WorkflowDataCorruption):
            store.export_workflow_data()

    def test_import_verifies_checksum_and_preserves_conflict_copy(self) -> None:
        store.bootstrap_user_data(self._local_payload())
        workflow_root = os.path.join(self.temp.name, "workflows")
        os.makedirs(workflow_root, exist_ok=True)
        store.atomic_write_json(os.path.join(workflow_root, "demo.json"), {"id": "demo", "name": "旧版"})
        package = store.export_workflow_data()
        package["workflows"][0]["data"]["name"] = "迁移版"
        package["checksum"] = store._fingerprint({key: value for key, value in package.items() if key != "checksum"})
        report = store.import_workflow_data(package)
        self.assertEqual(report["workflows"]["conflicted"], 1)
        self.assertTrue(os.path.isfile(os.path.join(self.temp.name, report["backup"])))
        names = os.listdir(workflow_root)
        self.assertEqual(len([name for name in names if name.endswith(".json")]), 2)

        package["checksum"] = "bad"
        with self.assertRaisesRegex(ValueError, "校验失败"):
            store.import_workflow_data(package)

    def test_activity_write_does_not_erase_server_operation_events(self) -> None:
        data = store.load_user_data()
        store.record_operation_event({"event_id": "evt_keep", "action": "save"})
        current = store.load_user_data()
        store.update_section(
            "activity",
            {"recent": [{"id": "wf"}]},
            base_revision=current["section_revisions"]["activity"],
        )
        events = store.load_user_data()["sections"]["activity"]["events"]
        self.assertEqual(events[0]["event_id"], "evt_keep")

    def test_export_import_recovers_business_data_in_empty_workspace(self) -> None:
        store.bootstrap_user_data(self._local_payload())
        asset_root = os.path.join(self.temp.name, "workflow_assets")
        os.makedirs(asset_root, exist_ok=True)
        store.atomic_write_json(os.path.join(asset_root, "asset_a.json"), {"id": "asset_a"})
        package = store.export_workflow_data()
        with tempfile.TemporaryDirectory() as target:
            store.WORKSPACE_ROOT = target
            report = store.import_workflow_data(package)
            restored = store.load_user_data()
            health = store.workflow_data_health()
            self.assertEqual(restored["sections"]["snippets"][0]["id"], "snippet_demo")
            self.assertEqual(restored["sections"]["preferences"]["chapter_write_modes"]["demo"], "workflow")
            self.assertTrue(report["backup"])
            self.assertTrue(health["ok"])
        store.WORKSPACE_ROOT = self.temp.name


class WorkflowResumeRecordTests(unittest.TestCase):
    def test_document_slots_restore_by_node(self) -> None:
        manager = DocumentSlotManager()
        manager.load_dict_list([
            {
                "slot_id": "slot_1_a",
                "node_id": "a",
                "node_type": "transform_agent",
                "node_label": "草稿",
                "content": "已完成正文",
            }
        ])
        rows = manager.to_dict_list()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["content"], "已完成正文")

    def test_stale_running_record_becomes_interrupted_and_resumable(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            history = RunHistoryStore(root=root)
            history.save(RunRecord(
                run_id="run_stale",
                workflow_id="wf",
                workflow_name="WF",
                novel_name="demo",
                chapter_number=1,
                content_type="novel_chapter",
                started_at="2026-01-01T00:00:00Z",
                finished_at="",
                status="running",
                events=[],
                final_output="",
                document_slots=[],
                workflow_snapshot={
                    "nodes": [
                        {"id": "a", "type": "transform_agent"},
                        {"id": "b", "type": "editor_agent"},
                    ]
                },
                last_completed_node_id="a",
                process_id="proc_old",
            ))
            loaded = history.load("run_stale")
            self.assertEqual(loaded.status, "interrupted")
            self.assertTrue(loaded.resumable)
            self.assertEqual(loaded.failed_node_id, "b")

    def test_stale_run_never_skips_over_side_effect_node(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            history = RunHistoryStore(root=root)
            history.save(RunRecord(
                run_id="run_unsafe",
                workflow_id="wf",
                workflow_name="WF",
                novel_name="demo",
                chapter_number=1,
                content_type="novel_chapter",
                started_at="2026-01-01T00:00:00Z",
                finished_at="",
                status="running",
                events=[],
                final_output="",
                document_slots=[],
                workflow_snapshot={"nodes": [
                    {"id": "a", "type": "transform_agent"},
                    {"id": "write", "type": "state_update"},
                    {"id": "b", "type": "editor_agent"},
                ]},
                last_completed_node_id="a",
                process_id="proc_old",
            ))
            loaded = history.load("run_unsafe")
            self.assertEqual(loaded.status, "interrupted")
            self.assertFalse(loaded.resumable)

    def test_persisted_events_hash_context_and_drop_streaming_body(self) -> None:
        events = _persistable_events([
            {"type": "delta", "delta": "完整正文"},
            {
                "type": "progress",
                "body": "完整正文",
                "llm_input": {
                    "prompt": "严格提示词",
                    "global_input": "世界观秘密",
                    "local_input": "上游完整正文",
                    "global_fields": ["world_state"],
                },
            },
        ])
        serialized = json.dumps(events, ensure_ascii=False)
        self.assertNotIn("完整正文", serialized)
        self.assertNotIn("世界观秘密", serialized)
        self.assertIn("prompt_sha256", serialized)

    def test_runtime_context_roundtrip_preserves_branch_and_rewrite_state(self) -> None:
        source = ChapterPipelineContext(chapter_number=7)
        source.chapter_body = "正文"
        source.check_result = {"verdict": "fail", "问题列表": [{"问题": "冲突"}]}
        source.review_comments = [{"问题": "冲突"}]
        source.original_content = "初稿"
        source.anchor_verify_issues = [{"问题": "冲突"}]
        source.write_pass = 2
        source.entity_timeline_updates = {"characters": [{"name": "甲"}]}
        source.loop_counts = {"loop": 1}
        source.last_verdict = "fail"
        source.state_updated = True
        source.generic_outputs = {"agent": "节点输出"}
        source.generic_output_meta = {"agent": {"node_type": "transform_agent"}}

        saved = ChapterWorkflowEngine._context_state(source)
        restored = ChapterPipelineContext(chapter_number=7)
        ChapterWorkflowEngine._restore_context_state(restored, saved)

        self.assertEqual(restored.chapter_body, "正文")
        self.assertEqual(restored.last_verdict, "fail")
        self.assertEqual(restored.write_pass, 2)
        self.assertEqual(restored.loop_counts, {"loop": 1})
        self.assertTrue(restored.state_updated)
        self.assertEqual(restored.generic_outputs["agent"], "节点输出")

    def test_newer_same_chapter_run_makes_old_checkpoint_stale(self) -> None:
        def record(run_id: str, started_at: str) -> RunRecord:
            return RunRecord(
                run_id=run_id,
                workflow_id="wf",
                workflow_name="WF",
                novel_name="demo",
                chapter_number=3,
                content_type="novel_chapter",
                started_at=started_at,
                finished_at=started_at,
                status="cancelled",
                events=[],
                final_output="",
                document_slots=[],
            )

        with tempfile.TemporaryDirectory() as root:
            history = RunHistoryStore(root=root)
            old = record("run_old", "2026-01-01T00:00:00Z")
            newer = record("run_new", "2026-01-01T00:01:00Z")
            history.save(old)
            history.save(newer)
            found = history.newer_chapter_run(old)
            self.assertIsNotNone(found)
            self.assertEqual(found.run_id, "run_new")


class OfficialWorkflowQualityTests(unittest.TestCase):
    PRESET_IDS = {
        "preset_standard", "preset_human_final", "preset_deai_rate",
        "preset_style_transfer", "preset_screenplay_adaptation",
        "preset_audio_drama_adaptation", "preset_ensemble_conflict",
    }

    def test_official_assets_are_full_component_snapshots(self) -> None:
        from backend.workflow_official_assets_store import (
            get_official_asset_ids,
            list_official_assets,
            load_official_asset,
        )

        visible = list_official_assets(catalog_visible_only=True)
        ids = {a["id"] for a in visible}
        self.assertEqual(ids, set(get_official_asset_ids(catalog_visible_only=False)))
        self.assertEqual(len(visible), 18)
        self.assertTrue(all(isinstance(asset.get("config"), dict) for asset in visible))
        self.assertTrue(all(str(asset.get("nodeType") or "") for asset in visible))
        self.assertTrue(all(" · " not in str(asset.get("name") or "") for asset in visible))
        sample = load_official_asset("official_chapter_draft")
        self.assertTrue(sample)
        self.assertEqual(sample["rootGroup"], "transform")
        self.assertIn("完整章节", sample["config"].get("creative_prompt") or "")
        self.assertTrue(sample.get("isOfficial"))
        self.assertNotIn("{{inputs.draft_body}}", sample["config"].get("creative_prompt") or "")
        ai_review_ids = {
            "official_mechanical_review",
            "official_repetition_review",
            "official_structure_pattern_review",
            "official_language_pattern_review",
            "official_voice_homogeneity_review",
        }
        ai_reviews = [asset for asset in visible if asset.get("id") in ai_review_ids]
        self.assertEqual({asset.get("id") for asset in ai_reviews}, ai_review_ids)
        self.assertTrue(all(asset.get("rootGroup") == "judge" for asset in ai_reviews))
        self.assertTrue(all(asset.get("nodeType") == "judge_agent" for asset in ai_reviews))
        assets_root = os.path.join(
            os.path.dirname(os.path.dirname(os.path.dirname(__file__))),
            "config",
            "workflow_assets",
        )
        with open(os.path.join(assets_root, "manifest.json"), "r", encoding="utf-8") as stream:
            manifest = json.load(stream)
        self.assertEqual(manifest.get("source"), "official_component_snapshots")
        snapshot_files = [str(item.get("file") or "") for item in manifest.get("assets") or []]
        self.assertEqual(len(snapshot_files), 18)
        for name in snapshot_files:
            path = os.path.join(assets_root, name)
            self.assertTrue(os.path.isfile(path), name)
            with open(path, "r", encoding="utf-8") as stream:
                data = json.load(stream)
            self.assertIsInstance(data.get("config"), dict, name)
            self.assertTrue(str(data.get("nodeType") or ""), name)
            self.assertTrue(str(data.get("name") or ""), name)

    def test_all_official_templates_have_machine_definitions(self) -> None:
        preset_ids = get_preset_ids()
        self.assertEqual(set(preset_ids), self.PRESET_IDS)
        for preset_id in preset_ids:
            with self.subTest(preset_id=preset_id):
                workflow = load_preset_template(preset_id)
                self.assertTrue(workflow)
                audit = audit_official_workflow(workflow)
                self.assertTrue(audit["valid"], audit["errors"])
                self.assertEqual(audit["prompt_version"], PROMPT_VERSION)
                expected_revision = {
                    "preset_human_final": 14,
                    "preset_deai_rate": 22,
                    "preset_style_transfer": 5,
                    "preset_screenplay_adaptation": 5,
                    "preset_audio_drama_adaptation": 5,
                    "preset_ensemble_conflict": 5,
                }.get(preset_id, 11)
                self.assertEqual(workflow.get("revision"), expected_revision)

    def test_official_reviews_and_editors_have_attention_budgets(self) -> None:
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            profile = workflow.get("quality_profile") or {}
            with self.subTest(preset_id=preset_id, part="profile"):
                self.assertTrue(profile.get("attention_budgeted"))
                self.assertEqual(profile.get("review_target_chars"), 1200)
                self.assertEqual(profile.get("review_max_chars"), 1800)
            nodes = {
                str(node.get("id") or ""): node
                for node in workflow.get("nodes") or []
            }
            for node_id, node in nodes.items():
                task = OFFICIAL_NODE_TASKS.get((preset_id, node_id)) or {}
                config = node.get("config") or {}
                kind = task.get("kind")
                with self.subTest(preset_id=preset_id, node_id=node_id, kind=kind):
                    if kind == "review":
                        self.assertEqual(config.get("max_tokens"), 4200)
                        self.assertEqual(config.get("report_target_chars"), 1200)
                        self.assertEqual(config.get("max_output_chars"), 1800)
                        self.assertEqual(config.get("report_max_items"), 6)
                        self.assertEqual(config.get("evidence_quote_chars"), 24)
                        self.assertEqual(config.get("invalid_output_retries"), 1)
                        self.assertIn("verdict:", config.get("required_output_markers") or [])
                        self.assertIn("## 注意力预算", config.get("prompt_exec_strategy") or "")
                        self.assertIn("## 紧凑交付协议", config.get("prompt_output_desc") or "")
                    elif kind == "edit":
                        self.assertIn("## 注意力分配", config.get("prompt_exec_strategy") or "")

            for edge in workflow.get("edges") or []:
                source_id = str(edge.get("source") or "")
                target_id = str(edge.get("target") or "")
                source_task = OFFICIAL_NODE_TASKS.get((preset_id, source_id)) or {}
                target_task = OFFICIAL_NODE_TASKS.get((preset_id, target_id)) or {}
                if source_task.get("kind") == "review" and target_task.get("kind") == "edit":
                    prompt = str((nodes[target_id].get("config") or {}).get("prompt_input_desc") or "")
                    with self.subTest(
                        preset_id=preset_id,
                        source_id=source_id,
                        target_id=target_id,
                        part="report_boundary",
                    ):
                        self.assertIn("这是压缩后的行动清单", prompt)

    def test_current_official_tasks_override_stale_embedded_prompts(self) -> None:
        workflow = load_preset_template("preset_deai_rate")
        stale = json.loads(json.dumps(workflow, ensure_ascii=False))
        node = next(item for item in stale["nodes"] if item.get("id") == "n_scan_process")
        node["config"].update({
            "prompt_version": "official-v1.0",
            "prompt_input_desc": "旧输入",
            "prompt_exec_strategy": "旧执行",
            "prompt_output_desc": "旧输出",
            "creative_prompt": "旧 Prompt",
            "prompt_override": "旧 Prompt",
        })
        refreshed = enrich_official_workflow(stale)
        refreshed_node = next(
            item for item in refreshed["nodes"]
            if item.get("id") == "n_scan_process"
        )
        config = refreshed_node["config"]
        self.assertEqual(config.get("prompt_version"), PROMPT_VERSION)
        self.assertNotIn("旧执行", config.get("creative_prompt") or "")
        self.assertIn("结构与叙事过程可预测性", config.get("creative_prompt") or "")
        self.assertIn("## 注意力预算", config.get("creative_prompt") or "")

    def test_official_templates_use_agent_nodes_only(self) -> None:
        retired_flow_nodes = {
            "block_outline", "write", "refine", "logic_check", "state_update",
            "snapshot", "condition", "loop", "gate",
        }
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            node_types = {str(node.get("type") or "") for node in workflow.get("nodes") or []}
            with self.subTest(preset_id=preset_id):
                self.assertFalse(node_types & retired_flow_nodes)

    def test_official_templates_balance_daily_efficiency_and_showcase_depth(self) -> None:
        deep_workflow_agent_counts = {
            "preset_human_final": 9,
            "preset_deai_rate": 9,
            "preset_style_transfer": 8,
            "preset_screenplay_adaptation": 8,
            "preset_audio_drama_adaptation": 8,
            "preset_ensemble_conflict": 9,
        }
        total_agents = 0
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            agents = [
                node for node in workflow.get("nodes") or []
                if node.get("type") in {
                    "scene_context", "transform_agent", "judge_agent",
                    "character_agent", "editor_agent",
                }
            ]
            total_agents += len(agents)
            with self.subTest(preset_id=preset_id):
                if preset_id in deep_workflow_agent_counts:
                    self.assertEqual(len(agents), deep_workflow_agent_counts[preset_id])
                else:
                    self.assertLessEqual(len(agents), 5)
                for node in agents:
                    component_id = str((node.get("config") or {}).get("prompt_preset_id") or "")
                    if component_id:
                        from backend.workflow_official_assets_store import get_official_asset_ids
                        self.assertIn(component_id, set(get_official_asset_ids()))
                    else:
                        # 深度专业流允许内嵌经过官方审计的节点专属三段式 Prompt。
                        self.assertIn((preset_id, str(node.get("id") or "")), OFFICIAL_NODE_TASKS)
        self.assertEqual(total_agents, 54)
        self.assertEqual(len(OFFICIAL_NODE_TASKS), 54)

    def test_deai_rate_template_is_cross_genre_and_has_no_chapter_specific_quota(self) -> None:
        workflow = load_preset_template("preset_deai_rate")
        self.assertTrue(workflow)
        prompts = "\n".join(
            str((node.get("config") or {}).get("creative_prompt") or "")
            for node in workflow.get("nodes") or []
        )
        for chapter_specific_rule in (
            "对白主章",
            "文气",
            "文心",
            "金光",
            "每场 ≥4",
            "至少两场对白",
            "过程 ≤1 句",
        ):
            with self.subTest(rule=chapter_specific_rule):
                self.assertNotIn(chapter_specific_rule, prompts)
        self.assertIn("结构与叙事过程可预测性", prompts)
        self.assertIn("语言分布规律", prompts)
        self.assertIn("人物声音与反应模式", prompts)
        self.assertIn("不提出对白配额", prompts)

    def test_human_final_requires_real_style_evidence_and_allows_pass(self) -> None:
        workflow = load_preset_template("preset_human_final")
        self.assertTrue(workflow)
        nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
        voice_prompt = str((nodes["n_voice_profile"].get("config") or {}).get("creative_prompt") or "")
        humanize_prompt = str((nodes["n_humanize"].get("config") or {}).get("creative_prompt") or "")
        self.assertIn("证据不足", voice_prompt)
        self.assertIn("不能把未确认的 AI 旧稿冒充作者声纹", voice_prompt)
        self.assertIn("输出 pass", voice_prompt)
        self.assertIn("不强制修改", humanize_prompt)
        self.assertNotIn("至少4处", humanize_prompt)

    def test_deep_workflow_prompts_do_not_accumulate_duplicate_appendices(self) -> None:
        for preset_id in ("preset_human_final", "preset_deai_rate"):
            workflow = load_preset_template(preset_id)
            for node in workflow.get("nodes") or []:
                prompt = str((node.get("config") or {}).get("creative_prompt") or "")
                with self.subTest(preset_id=preset_id, node_id=node.get("id")):
                    self.assertNotIn("## 补充约束", prompt)

    def test_style_transfer_keeps_samples_local_and_globals_minimal(self) -> None:
        workflow = load_preset_template("preset_style_transfer")
        self.assertTrue(workflow)
        nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
        edges = workflow.get("edges") or []

        self.assertEqual(nodes["n_style_samples"].get("type"), "style_samples")
        self.assertEqual((nodes["n_style_extract"].get("config") or {}).get("context_fields"), [])
        self.assertEqual((nodes["n_copy_check"].get("config") or {}).get("context_fields"), [])
        self.assertNotIn(
            "n_draft",
            {
                str(edge.get("target") or "")
                for edge in edges
                if str(edge.get("source") or "") == "n_style_samples"
            },
            "原始样本不得直接进入正文生成节点",
        )
        draft_inputs = {
            str((edge.get("data") or {}).get("inputKey") or "")
            for edge in edges
            if str(edge.get("target") or "") == "n_draft"
        }
        self.assertEqual(draft_inputs, {"style_card"})
        style_check_inputs = {
            str((edge.get("data") or {}).get("inputKey") or "")
            for edge in edges
            if str(edge.get("target") or "") == "n_style_check"
        }
        self.assertEqual(style_check_inputs, {"original_draft", "style_card"})

    def test_style_transfer_separates_style_fidelity_from_originality(self) -> None:
        workflow = load_preset_template("preset_style_transfer")
        nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
        extract_prompt = str((nodes["n_style_extract"].get("config") or {}).get("creative_prompt") or "")
        copy_prompt = str((nodes["n_copy_check"].get("config") or {}).get("creative_prompt") or "")
        style_prompt = str((nodes["n_style_check"].get("config") or {}).get("creative_prompt") or "")

        self.assertIn("可迁移", extract_prompt)
        self.assertIn("不可迁移内容", extract_prompt)
        self.assertIn("不复刻原句", extract_prompt)
        self.assertIn("表达或内容泄漏", copy_prompt)
        self.assertIn("不评价风格贴合度", copy_prompt)
        self.assertIn("只检查", style_prompt)
        self.assertIn("不重新比较样本原文", style_prompt)

    def test_adaptation_templates_generate_system_novel_body_before_conversion(self) -> None:
        for preset_id in (
            "preset_screenplay_adaptation",
            "preset_audio_drama_adaptation",
        ):
            workflow = load_preset_template(preset_id)
            nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
            edges = workflow.get("edges") or []
            with self.subTest(preset_id=preset_id):
                self.assertNotIn("text_input", {node.get("type") for node in nodes.values()})
                self.assertIn("n_novel_draft", nodes)
                self.assertIn(
                    "recent_chapters",
                    (nodes["n_novel_draft"].get("config") or {}).get("context_fields") or [],
                )
                self.assertTrue(any(
                    edge.get("source") == "n_start" and edge.get("target") == "n_novel_draft"
                    for edge in edges
                ))
                self.assertTrue(any(
                    edge.get("source") == "n_novel_draft" and edge.get("target") == "n_draft"
                    for edge in edges
                ))

    def test_style_sample_input_rejects_empty_and_stays_out_of_global_context(self) -> None:
        async def collect(config):
            engine = ChapterWorkflowEngine(None)
            ctx = ChapterPipelineContext(chapter_number=1)
            deps = SimpleNamespace(emit=lambda event: event)
            events = []
            async for event in engine._step_style_samples(
                deps, ctx, "n_style_samples", config,
            ):
                events.append(event)
            return ctx, events

        empty_ctx, empty_events = asyncio.run(collect({"sample_text": ""}))
        self.assertTrue(empty_ctx.done_early)
        self.assertEqual(empty_events[0].get("code"), "STYLE_SAMPLES_REQUIRED")

        text = "甲" * 31000
        ctx, events = asyncio.run(collect({"sample_text": text, "max_chars": 30000}))
        self.assertFalse(ctx.done_early)
        self.assertEqual(len(ctx.generic_outputs["n_style_samples"]), 30000)
        self.assertEqual(ctx.generic_outputs["style_samples"], ctx.generic_outputs["n_style_samples"])
        self.assertTrue(events[0].get("sample_truncated"))
        self.assertIsNone(ctx.workflow_context)

    def test_legacy_edges_into_source_input_nodes_are_migrated_away(self) -> None:
        workflow = normalize_workflow({
            "id": "legacy_style",
            "nodes": [
                {"id": "n_start", "type": "start"},
                {"id": "n_samples", "type": "style_samples"},
                {"id": "n_agent", "type": "transform_agent"},
                {"id": "n_end", "type": "end"},
            ],
            "edges": [
                {"id": "bad", "source": "n_start", "target": "n_samples"},
                {"id": "good", "source": "n_samples", "target": "n_agent"},
                {"id": "done", "source": "n_agent", "target": "n_end"},
            ],
        })
        self.assertNotIn("bad", {edge.get("id") for edge in workflow.get("edges") or []})
        self.assertIn("good", {edge.get("id") for edge in workflow.get("edges") or []})

    def test_generic_text_input_is_local_bounded_and_requires_content(self) -> None:
        async def collect(config):
            engine = ChapterWorkflowEngine(None)
            ctx = ChapterPipelineContext(chapter_number=1)
            deps = SimpleNamespace(emit=lambda event: event)
            events = []
            async for event in engine._step_text_input(
                deps, ctx, "n_source", config,
            ):
                events.append(event)
            return ctx, events

        empty_ctx, empty_events = asyncio.run(collect({"input_text": "", "input_label": "小说原文"}))
        self.assertTrue(empty_ctx.done_early)
        self.assertEqual(empty_events[0].get("code"), "TEXT_INPUT_REQUIRED")

        ctx, events = asyncio.run(collect({
            "input_text": "甲" * 110000,
            "input_label": "小说原文",
            "max_chars": 100000,
        }))
        self.assertFalse(ctx.done_early)
        self.assertEqual(len(ctx.generic_outputs["n_source"]), 100000)
        self.assertTrue(events[0].get("input_truncated"))
        self.assertIsNone(ctx.workflow_context)

    def test_reviews_always_follow_a_generated_body(self) -> None:
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
            reverse = {}
            for edge in workflow.get("edges") or []:
                reverse.setdefault(str(edge.get("target") or ""), []).append(str(edge.get("source") or ""))

            def ancestors(node_id):
                found, pending = set(), list(reverse.get(node_id) or [])
                while pending:
                    current = pending.pop()
                    if current in found:
                        continue
                    found.add(current)
                    pending.extend(reverse.get(current) or [])
                return found

            for node_id, node in nodes.items():
                task = OFFICIAL_NODE_TASKS.get((preset_id, node_id)) or {}
                if task.get("kind") == "draft":
                    self.assertIn("recent_chapters", (node.get("config") or {}).get("context_fields") or [])
                if task.get("kind") != "review":
                    continue
                upstream_kinds = {
                    (OFFICIAL_NODE_TASKS.get((preset_id, ancestor_id)) or {}).get("kind")
                    for ancestor_id in ancestors(node_id)
                }
                with self.subTest(preset_id=preset_id, node_id=node_id):
                    self.assertIn("draft", upstream_kinds)

    def test_node_global_inputs_are_subsets_of_start_context(self) -> None:
        visible = {
            "full_outline", "volume_outline", "block_outline", "chapter_plan",
            "past_plot_summaries", "recent_chapters", "active_entities",
            "cooldown_entities", "resolved_entities",
        }
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            start = next(node for node in workflow.get("nodes") or [] if node.get("type") == "start")
            available = set((start.get("config") or {}).get("context_fields") or [])
            self.assertEqual(available, visible)
            for node in workflow.get("nodes") or []:
                if node.get("type") in {"start", "end"}:
                    continue
                config = node.get("config") or {}
                requested = set(config.get("context_fields") or [])
                with self.subTest(preset_id=preset_id, node_id=node.get("id")):
                    self.assertTrue(requested <= available)
                    self.assertTrue(requested <= visible)
                    if node.get("type") in {
                        "scene_context", "transform_agent", "judge_agent",
                        "character_agent", "editor_agent",
                    }:
                        self.assertIn(
                            "context_fields",
                            config,
                            "Agent 节点必须明确声明全局变量；允许空数组以主动隔离噪声",
                        )

    def test_every_editor_after_draft_receives_original_draft_directly(self) -> None:
        """后续编辑节点须有正文骨架入线；初稿直连或章规+世界状态事实核对二选一。

        去 AI 人味终稿流在人味/套话/终稿阶段刻意不直连初稿，避免终稿把已清理的
        机械表达回潮；这些节点改用 chapter_plan + world_state 做事实锚点。
        """
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
            reverse = {}
            for edge in workflow.get("edges") or []:
                reverse.setdefault(str(edge.get("target") or ""), []).append(str(edge.get("source") or ""))

            def ancestor_ids(node_id):
                found, pending = set(), list(reverse.get(node_id) or [])
                while pending:
                    current = pending.pop()
                    if current in found:
                        continue
                    found.add(current)
                    pending.extend(reverse.get(current) or [])
                return found

            for node_id in nodes:
                task = OFFICIAL_NODE_TASKS.get((preset_id, node_id)) or {}
                if task.get("kind") != "edit":
                    continue
                ancestor_kinds = {
                    (OFFICIAL_NODE_TASKS.get((preset_id, ancestor_id)) or {}).get("kind")
                    for ancestor_id in ancestor_ids(node_id)
                }
                if "draft" not in ancestor_kinds:
                    continue
                sources = [
                    str(edge.get("source") or "")
                    for edge in workflow.get("edges") or []
                    if str(edge.get("target") or "") == node_id
                ]
                source_kinds = {
                    (OFFICIAL_NODE_TASKS.get((preset_id, source_id)) or {}).get("kind")
                    for source_id in sources
                }
                has_body_skeleton = bool(source_kinds & {"draft", "edit"})
                with self.subTest(preset_id=preset_id, node_id=node_id):
                    self.assertTrue(
                        has_body_skeleton,
                        f"{node_id} 需要一条直接正文骨架入线，避免只凭审查报告重写",
                    )

    def test_official_prompt_references_every_direct_business_input(self) -> None:
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
            for node_id, node in nodes.items():
                if node.get("type") in {"start", "end"}:
                    continue
                input_desc = str((node.get("config") or {}).get("prompt_input_desc") or "")
                expected_keys = []
                for edge in workflow.get("edges") or []:
                    if str(edge.get("target") or "") != node_id:
                        continue
                    source = nodes.get(str(edge.get("source") or "")) or {}
                    if source.get("type") == "start":
                        continue
                    input_key = str((edge.get("data") or {}).get("inputKey") or "")
                    expected_keys.append(input_key)
                    with self.subTest(preset_id=preset_id, node_id=node_id, input_key=input_key):
                        self.assertEqual(input_desc.count(f"{{{{inputs.{input_key}}}}}"), 1)
                referenced = ChapterWorkflowEngine._input_reference_keys(input_desc)
                with self.subTest(preset_id=preset_id, node_id=node_id, check="exact_refs"):
                    self.assertEqual(sorted(referenced), sorted(expected_keys))
                    exec_and_output = "\n".join([
                        str((node.get("config") or {}).get("prompt_exec_strategy") or ""),
                        str((node.get("config") or {}).get("prompt_output_desc") or ""),
                    ])
                    self.assertFalse(ChapterWorkflowEngine._input_reference_keys(exec_and_output))

    def test_official_review_fix_pairs_can_skip_model_without_losing_body(self) -> None:
        pair_count = 0
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
            for node_id, node in nodes.items():
                config = node.get("config") or {}
                review_key = str(config.get("skip_when_review_pass") or "")
                body_key = str(config.get("pass_through_input") or "")
                if not review_key and not body_key:
                    continue
                pair_count += 1
                incoming = {
                    str((edge.get("data") or {}).get("inputKey") or ""): nodes.get(
                        str(edge.get("source") or "")
                    )
                    for edge in workflow.get("edges") or []
                    if str(edge.get("target") or "") == node_id
                }
                with self.subTest(preset_id=preset_id, node_id=node_id):
                    self.assertIn(review_key, incoming)
                    self.assertIn(body_key, incoming)
                    self.assertEqual((incoming[review_key] or {}).get("type"), "judge_agent")
                    self.assertIn(
                        (incoming[body_key] or {}).get("type"),
                        {"transform_agent", "editor_agent"},
                    )
        self.assertEqual(pair_count, 17)

    def test_deai_and_human_rechecks_receive_original_reports(self) -> None:
        expected = {
            "preset_deai_rate": {
                "voice_draft",
                "structure_report",
                "language_report",
                "voice_report",
            },
            "preset_human_final": {
                "clean_draft",
                "ai_flavor_report",
                "author_voice_profile",
                "phrase_frequency_report",
            },
        }
        for preset_id, expected_keys in expected.items():
            workflow = load_preset_template(preset_id)
            keys = {
                str((edge.get("data") or {}).get("inputKey") or "")
                for edge in workflow.get("edges") or []
                if str(edge.get("target") or "") == "n_recheck"
            }
            with self.subTest(preset_id=preset_id):
                self.assertEqual(keys, expected_keys)
                recheck_node = next(
                    node for node in workflow.get("nodes") or []
                    if node.get("id") == "n_recheck"
                )
                recheck_config = recheck_node["config"]
                prompt = recheck_config["prompt_input_desc"]
                for key in expected_keys:
                    self.assertEqual(prompt.count(f"{{{{inputs.{key}}}}}"), 1)
                self.assertEqual(recheck_config.get("invalid_output_retries"), 1)
                self.assertGreaterEqual(len(recheck_config.get("required_output_markers") or []), 3)

    def test_all_official_structured_payloads_are_fully_resolvable(self) -> None:
        """逐节点模拟真实入线，确保 system2 无悬空引用，user 不夹带输入正文。"""
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
            for node_id, node in nodes.items():
                config = node.get("config") or {}
                if "prompt_input_desc" not in config:
                    continue
                ctx = ChapterPipelineContext(chapter_number=1)
                ctx.workflow_input_bindings = {node_id: []}
                ctx.workflow_incoming_sources = {node_id: []}
                ctx.workflow_node_labels = {}
                ctx.workflow_node_types = {}
                ctx.generic_outputs = {}
                expected_contents = []
                for index, edge in enumerate(workflow.get("edges") or []):
                    if str(edge.get("target") or "") != node_id:
                        continue
                    source_id = str(edge.get("source") or "")
                    source = nodes.get(source_id) or {}
                    if source.get("type") == "start":
                        continue
                    key = str((edge.get("data") or {}).get("inputKey") or "input")
                    label = str((edge.get("data") or {}).get("inputLabel") or source_id)
                    content = f"UNIQUE_UPSTREAM_{preset_id}_{node_id}_{index}"
                    expected_contents.append(content)
                    ctx.workflow_input_bindings[node_id].append({
                        "source": source_id,
                        "key": key,
                        "label": label,
                    })
                    ctx.workflow_incoming_sources[node_id].append(source_id)
                    ctx.workflow_node_labels[source_id] = label
                    ctx.workflow_node_types[source_id] = str(source.get("type") or "")
                    ctx.generic_outputs[source_id] = content

                parts = resolve_node_prompt_messages(config, node_type=str(node.get("type") or ""))
                _, rows, missing = ChapterWorkflowEngine._bound_local_input(
                    ctx,
                    node_id,
                    "\n\n".join([parts["input_prompt"], parts["task_prompt"]]),
                )
                assembled_input = ChapterWorkflowEngine._assemble_input_prompt(parts["input_prompt"], rows)
                with self.subTest(preset_id=preset_id, node_id=node_id):
                    self.assertTrue(parts["structured"])
                    self.assertFalse(missing)
                    self.assertFalse(ChapterWorkflowEngine._input_reference_keys(assembled_input))
                    self.assertIn("# 执行逻辑", parts["task_prompt"])
                    self.assertIn("# 输出说明", parts["task_prompt"])
                    self.assertNotIn("# 输入说明", parts["task_prompt"])
                    for content in expected_contents:
                        self.assertEqual(assembled_input.count(content), 1)
                        self.assertNotIn(content, parts["task_prompt"])

    def test_bodies_effectively_identical_detects_noop_outputs(self) -> None:
        from backend.workflow_engine import _bodies_effectively_identical

        body = ("林枫盘腿坐下。" * 40)
        self.assertTrue(_bodies_effectively_identical(body, body))
        self.assertTrue(_bodies_effectively_identical(body, body + "\n\n"))
        self.assertTrue(_bodies_effectively_identical(body, body.replace("。", "。 ")))
        self.assertFalse(_bodies_effectively_identical(body, body + "他握紧玉简，没有说话。"))
        self.assertFalse(_bodies_effectively_identical("短", "短文"))

    def test_edge_input_bindings_are_safe_unique_and_runtime_resolvable(self) -> None:
        workflow = normalize_workflow({
            "id": "binding_demo",
            "nodes": [
                {"id": "a", "type": "transform_agent", "config": {"output_slot": "draft"}, "data": {"label": "初稿甲"}},
                {"id": "b", "type": "transform_agent", "config": {"output_slot": "draft"}, "data": {"label": "初稿乙"}},
                {"id": "edit", "type": "editor_agent", "config": {}},
            ],
            "edges": [
                {"id": "e1", "source": "a", "target": "edit"},
                {"id": "e2", "source": "b", "target": "edit"},
            ],
        })
        edges = [edge for edge in workflow["edges"] if edge["target"] == "edit"]
        self.assertEqual([edge["data"]["inputKey"] for edge in edges], ["draft", "draft_2"])
        self.assertEqual([edge["data"]["inputLabel"] for edge in edges], ["初稿甲", "初稿乙"])

        ctx = ChapterPipelineContext(chapter_number=1)
        ctx.workflow_input_bindings = {
            "edit": [
                {"source": "a", "key": "draft", "label": "正文初稿"},
                {"source": "b", "key": "review", "label": "检查报告"},
            ]
        }
        ctx.workflow_incoming_sources = {"edit": ["a", "b"]}
        ctx.workflow_node_labels = {"a": "初稿", "b": "审查"}
        ctx.workflow_node_types = {"a": "transform_agent", "b": "judge_agent"}
        ctx.generic_outputs = {"a": "完整正文", "b": "verdict: revise"}
        local_text, rows, missing = ChapterWorkflowEngine._bound_local_input(
            ctx,
            "edit",
            "以 {{inputs.draft}} 为骨架，参考 {{inputs.review}} 修订。",
        )
        self.assertFalse(missing)
        self.assertIn("## {{inputs.draft}} · 正文初稿", local_text)
        self.assertIn("完整正文", local_text)
        self.assertEqual([row["key"] for row in rows], ["draft", "review"])
        _, _, missing = ChapterWorkflowEngine._bound_local_input(
            ctx,
            "edit",
            "还要读取 {{inputs.style_review}}。",
        )
        self.assertEqual(missing, ["style_review"])
        _, _, missing = ChapterWorkflowEngine._bound_local_input(
            ctx,
            "edit",
            "非法引用 {{inputs.正文初稿}} 不得静默进入 API。",
        )
        self.assertEqual(missing, ["正文初稿"])
        _, _, missing = ChapterWorkflowEngine._bound_local_input(
            ctx,
            "edit",
            "未闭合引用 {{inputs.draft 不得静默进入 API。",
        )
        self.assertEqual(missing, ["<引用未闭合>"])

        ctx.generic_outputs = {"a": "完整正文", "b": ""}
        _, _, missing = ChapterWorkflowEngine._bound_local_input(
            ctx,
            "edit",
            "即使没有显式引用报告，真实入线也必须有内容。",
        )
        self.assertEqual(missing, ["review"])

        ctx.generic_outputs = {"a": "正" * 50000, "b": "审" * 50000}
        _, rows, missing = ChapterWorkflowEngine._bound_local_input(
            ctx,
            "edit",
            "以 {{inputs.draft}} 为骨架，参考 {{inputs.review}}。",
        )
        self.assertFalse(missing)
        self.assertFalse(rows[0]["truncated"], "正文输入应优先保持完整")
        self.assertTrue(rows[1]["truncated"], "超长报告应让出上下文预算给正文")

        many_ctx = ChapterPipelineContext(chapter_number=1)
        many_ctx.workflow_input_bindings = {"many": []}
        many_ctx.workflow_incoming_sources = {"many": []}
        many_ctx.workflow_node_labels = {}
        many_ctx.workflow_node_types = {}
        many_ctx.generic_outputs = {}
        for index in range(200):
            source_id = f"source_{index}"
            key = f"report_{index}"
            many_ctx.workflow_input_bindings["many"].append({
                "source": source_id, "key": key, "label": key,
            })
            many_ctx.workflow_incoming_sources["many"].append(source_id)
            many_ctx.workflow_node_types[source_id] = "judge_agent"
            many_ctx.generic_outputs[source_id] = "报" * 1000
        _, many_rows, missing = ChapterWorkflowEngine._bound_local_input(many_ctx, "many", "")
        self.assertFalse(missing)
        self.assertLessEqual(sum(len(row["content"]) for row in many_rows), 80000)

    def test_coze_payload_preserves_layered_global_local_and_prompt_messages(self) -> None:
        content = resolve_coze_user_content(
            "EditorAgent",
            {
                "messages": [
                    {"role": "system", "content": "全局上下文"},
                    {"role": "system", "content": "## {{inputs.draft}}\n完整正文"},
                    {"role": "user", "content": "润色 {{inputs.draft}}"},
                ]
            },
        )
        self.assertIn("全局上下文", content)
        self.assertIn("完整正文", content)
        self.assertIn("润色 {{inputs.draft}}", content)
        self.assertNotIn('"messages"', content)

        messages = resolve_agent_messages(
            "EditorAgent",
            {
                "messages": [
                    {"role": "system", "content": "全局上下文"},
                    {"role": "system", "content": "组装后的输入 Prompt"},
                    {"role": "user", "content": "执行逻辑 + 输出说明"},
                ]
            },
        )
        self.assertEqual([message["role"] for message in messages], ["system", "system", "user"])
        self.assertEqual(messages[1]["content"], "组装后的输入 Prompt")

    def test_generic_agent_api_payload_uses_bound_local_variables(self) -> None:
        captured = {}

        class CapturingEngine(ChapterWorkflowEngine):
            async def _call_generic_agent(
                self, deps, agent_name, payload, config, step, node_id, result_holder,
            ):
                captured.update(payload)
                result_holder["text"] = "修订后的完整正文"
                if False:
                    yield {}

        ctx = ChapterPipelineContext(chapter_number=1)
        ctx.workflow_context = None
        ctx.workflow_global_fields = set()
        ctx.workflow_input_bindings = {
            "edit": [
                {"source": "draft", "key": "draft_body", "label": "正文初稿"},
                {"source": "review", "key": "review", "label": "检查报告"},
            ]
        }
        ctx.workflow_incoming_sources = {"edit": ["draft", "review"]}
        ctx.workflow_node_labels = {"draft": "正文生成", "review": "内容检查"}
        ctx.workflow_node_types = {"draft": "transform_agent", "review": "judge_agent"}
        ctx.generic_outputs = {"draft": "原始完整正文", "review": "verdict: revise"}
        deps = SimpleNamespace(emit=lambda event: event)
        config = {
            "context_fields": [],
            "prompt_input_desc": "正文为 {{inputs.draft_body}}，报告为 {{inputs.review}}。",
            "prompt_exec_strategy": "根据报告修订正文。",
            "prompt_output_desc": "只输出完整正文。",
        }

        async def execute():
            return [
                event async for event in CapturingEngine(None)._step_generic_agent(
                    deps, ctx, "editor_agent", "edit", config,
                )
            ]

        events = asyncio.run(execute())
        self.assertFalse(any(event.get("type") == "error" for event in events))
        self.assertEqual([message["role"] for message in captured["messages"]], ["system", "system", "user"])
        input_system = captured["messages"][1]["content"]
        task_user = captured["messages"][2]["content"]
        self.assertTrue(input_system.startswith("# 输入说明"))
        self.assertIn("### 局部输入：正文初稿", input_system)
        self.assertIn("原始完整正文", input_system)
        self.assertIn("verdict: revise", input_system)
        self.assertNotIn("# 执行逻辑", input_system)
        self.assertIn("# 执行逻辑\n根据报告修订正文。", task_user)
        self.assertIn("# 输出说明\n只输出完整正文。", task_user)
        self.assertNotIn("# 输入说明", task_user)
        self.assertNotIn("原始完整正文", task_user)
        self.assertEqual(captured["llm_input"]["input_prompt"], input_system)
        self.assertEqual(captured["llm_input"]["task_prompt"], task_user)
        self.assertEqual([item["key"] for item in captured["input_bindings"]], ["draft_body", "review"])
        self.assertEqual(ctx.chapter_body, "修订后的完整正文")

    def test_review_pass_uses_exact_body_and_never_calls_model(self) -> None:
        called = False

        class NeverCallEngine(ChapterWorkflowEngine):
            async def _call_generic_agent(
                self, deps, agent_name, payload, config, step, node_id, result_holder,
            ):
                nonlocal called
                called = True
                if False:
                    yield {}

        ctx = ChapterPipelineContext(chapter_number=1)
        ctx.workflow_context = None
        ctx.workflow_global_fields = set()
        ctx.workflow_input_bindings = {
            "edit": [
                {"source": "draft", "key": "draft_body", "label": "正文初稿"},
                {"source": "review", "key": "review_report", "label": "检查报告"},
            ]
        }
        ctx.workflow_incoming_sources = {"edit": ["draft", "review"]}
        ctx.workflow_node_labels = {"draft": "正文生成", "review": "内容检查"}
        ctx.workflow_node_types = {"draft": "transform_agent", "review": "judge_agent"}
        original = "第一段。\n\n第二段，必须逐字保留。"
        ctx.generic_outputs = {
            "draft": original,
            "review": "## verdict\npass\n\n## 问题清单\n无。",
        }
        deps = SimpleNamespace(emit=lambda event: event)
        config = {
            "context_fields": [],
            "prompt_input_desc": "{{inputs.draft_body}}\n{{inputs.review_report}}",
            "prompt_exec_strategy": "按报告修订。",
            "prompt_output_desc": "只输出正文。",
            "output_slot": "final_output",
            "skip_when_review_pass": "review_report",
            "pass_through_input": "draft_body",
        }

        async def execute():
            return [
                event async for event in NeverCallEngine(None)._step_generic_agent(
                    deps, ctx, "editor_agent", "edit", config,
                )
            ]

        events = asyncio.run(execute())
        self.assertFalse(called)
        self.assertEqual(ctx.chapter_body, original)
        self.assertEqual(ctx.generic_outputs["final_output"], original)
        self.assertTrue(ctx.generic_output_meta["edit"]["model_skipped"])
        self.assertEqual(events[-1].get("code"), "WORKFLOW_REVIEW_PASS_THROUGH")

        self.assertEqual(
            ChapterWorkflowEngine._explicit_verdict(
                "## verdict\nrevise\n\n建议中出现“无需重写”字样。"
            ),
            "revise",
        )

    def test_required_output_markers_retry_incomplete_review(self) -> None:
        calls = 0

        class SchemaRetryEngine(ChapterWorkflowEngine):
            async def _call_generic_agent(
                self, deps, agent_name, payload, config, step, node_id, result_holder,
            ):
                nonlocal calls
                calls += 1
                result_holder["text"] = (
                    "verdict: pass\n只有一句结论"
                    if calls == 1
                    else "verdict: pass\n## 三份报告验收\n全部完成。\n## 残留与回归\n无。"
                )
                if False:
                    yield {}

        ctx = ChapterPipelineContext(chapter_number=1)
        ctx.workflow_context = None
        ctx.workflow_global_fields = set()
        ctx.workflow_input_bindings = {"recheck": []}
        ctx.workflow_incoming_sources = {"recheck": []}
        ctx.workflow_node_labels = {}
        ctx.workflow_node_types = {}
        ctx.generic_outputs = {}
        deps = SimpleNamespace(emit=lambda event: event)
        config = {
            "context_fields": [],
            "prompt_input_desc": "无局部输入。",
            "prompt_exec_strategy": "执行复检。",
            "prompt_output_desc": "输出结构化报告。",
            "output_slot": "recheck_report",
            "required_output_markers": [
                "verdict:",
                "## 三份报告验收",
                "## 残留与回归",
            ],
            "invalid_output_retries": 1,
        }

        async def execute():
            return [
                event async for event in SchemaRetryEngine(None)._step_generic_agent(
                    deps, ctx, "judge_agent", "recheck", config,
                )
            ]

        events = asyncio.run(execute())
        self.assertEqual(calls, 2)
        self.assertTrue(any(
            event.get("code") == "WORKFLOW_OUTPUT_SCHEMA_RETRY"
            for event in events
        ))
        self.assertIn("## 三份报告验收", ctx.generic_outputs["recheck_report"])

    def test_review_output_over_attention_budget_is_retried(self) -> None:
        calls = 0

        class CompactRetryEngine(ChapterWorkflowEngine):
            async def _call_generic_agent(
                self, deps, agent_name, payload, config, step, node_id, result_holder,
            ):
                nonlocal calls
                calls += 1
                result_holder["text"] = (
                    "verdict: revise\n" + ("重复解释。" * 80)
                    if calls == 1
                    else "verdict: revise\nP1｜段3、5｜重复解释｜合并并删除同义总结"
                )
                if False:
                    yield {}

        ctx = ChapterPipelineContext(chapter_number=1)
        ctx.workflow_context = None
        ctx.workflow_global_fields = set()
        ctx.workflow_input_bindings = {"review": []}
        ctx.workflow_incoming_sources = {"review": []}
        ctx.workflow_node_labels = {}
        ctx.workflow_node_types = {}
        ctx.generic_outputs = {}
        deps = SimpleNamespace(emit=lambda event: event)
        config = {
            "context_fields": [],
            "prompt_input_desc": "无局部输入。",
            "prompt_exec_strategy": "完整扫描，压缩交付。",
            "prompt_output_desc": "输出紧凑报告。",
            "output_slot": "review_report",
            "required_output_markers": ["verdict:"],
            "max_output_chars": 100,
            "invalid_output_retries": 1,
        }

        async def execute():
            return [
                event async for event in CompactRetryEngine(None)._step_generic_agent(
                    deps, ctx, "judge_agent", "review", config,
                )
            ]

        events = asyncio.run(execute())
        self.assertEqual(calls, 2)
        retry = next(
            event for event in events
            if event.get("code") == "WORKFLOW_OUTPUT_SCHEMA_RETRY"
        )
        self.assertGreater(retry.get("output_chars") or 0, 100)
        self.assertEqual(retry.get("max_output_chars"), 100)
        self.assertLessEqual(len(ctx.generic_outputs["review_report"]), 100)

    def test_review_output_over_attention_budget_continues_without_truncation(self) -> None:
        calls = 0
        long_output = "verdict: revise\n" + ("保留完整有效结论。" * 30)

        class LongReviewEngine(ChapterWorkflowEngine):
            async def _call_generic_agent(
                self, deps, agent_name, payload, config, step, node_id, result_holder,
            ):
                nonlocal calls
                calls += 1
                result_holder["text"] = long_output
                if False:
                    yield {}

        ctx = ChapterPipelineContext(chapter_number=1)
        ctx.workflow_context = None
        ctx.workflow_global_fields = set()
        ctx.workflow_input_bindings = {"review": []}
        ctx.workflow_incoming_sources = {"review": []}
        ctx.workflow_node_labels = {}
        ctx.workflow_node_types = {}
        ctx.generic_outputs = {}
        deps = SimpleNamespace(emit=lambda event: event)
        config = {
            "context_fields": [],
            "prompt_input_desc": "无局部输入。",
            "prompt_exec_strategy": "完整扫描，压缩交付。",
            "prompt_output_desc": "输出紧凑报告。",
            "output_slot": "review_report",
            "required_output_markers": ["verdict:"],
            "max_output_chars": 100,
            "invalid_output_retries": 1,
        }

        async def execute():
            return [
                event async for event in LongReviewEngine(None)._step_generic_agent(
                    deps, ctx, "judge_agent", "review", config,
                )
            ]

        events = asyncio.run(execute())
        self.assertEqual(calls, 2)
        self.assertEqual(ctx.generic_outputs["review_report"], long_output)
        self.assertGreater(len(ctx.generic_outputs["review_report"]), 100)
        self.assertTrue(any(
            event.get("code") == "WORKFLOW_OUTPUT_BUDGET_EXCEEDED"
            for event in events
        ))
        self.assertTrue(
            ctx.generic_output_meta["review"].get("output_budget_exceeded")
        )

    def test_input_prompt_substitution_is_single_pass_and_deduplicated(self) -> None:
        rows = [
            {
                "key": "draft",
                "label": "正文初稿",
                "source_node_id": "n_draft",
                "source_node_label": "正文生成",
                "content": "正文里出现字面量 {{inputs.review}}，不能继续展开。",
            },
            {
                "key": "review",
                "label": "审查报告",
                "source_node_id": "n_review",
                "source_node_label": "内容检查",
                "content": "verdict: revise",
            },
        ]
        assembled = ChapterWorkflowEngine._assemble_input_prompt(
            "# 输入说明\n{{inputs.draft}}\n\n再次提及 {{inputs.draft}}",
            rows,
        )
        self.assertEqual(assembled.count("正文里出现字面量"), 1)
        self.assertIn("{{inputs.review}}", assembled, "上游正文中的字面量不得递归替换")
        self.assertEqual(assembled.count("verdict: revise"), 1, "未显式放置的真实入线也必须注入 system")
        self.assertIn("内容见本消息中同名局部输入", assembled)
        task = ChapterWorkflowEngine._render_task_input_references(
            "# 执行逻辑\n用 {{inputs.draft}} 修订。\n\n# 输出说明\n只输出正文。",
        )
        self.assertNotIn("{{inputs.draft}}", task)
        self.assertIn("读取第二条 system", task)

    def test_missing_or_malformed_input_stops_before_api_call(self) -> None:
        called = False

        class NeverCallEngine(ChapterWorkflowEngine):
            async def _call_generic_agent(
                self, deps, agent_name, payload, config, step, node_id, result_holder,
            ):
                nonlocal called
                called = True
                if False:
                    yield {}

        ctx = ChapterPipelineContext(chapter_number=1)
        ctx.workflow_context = None
        ctx.workflow_global_fields = set()
        ctx.workflow_input_bindings = {
            "edit": [{"source": "draft", "key": "draft", "label": "正文初稿"}],
        }
        ctx.workflow_incoming_sources = {"edit": ["draft"]}
        ctx.workflow_node_labels = {"draft": "正文生成"}
        ctx.workflow_node_types = {"draft": "transform_agent"}
        ctx.generic_outputs = {"draft": "完整正文"}
        deps = SimpleNamespace(emit=lambda event: event)
        config = {
            "prompt_input_desc": "读取 {{inputs.not_connected}} 与 {{inputs.中文名}}。",
            "prompt_exec_strategy": "修订。",
            "prompt_output_desc": "只输出正文。",
        }

        async def execute():
            return [
                event async for event in NeverCallEngine(None)._step_generic_agent(
                    deps, ctx, "editor_agent", "edit", config,
                )
            ]

        events = asyncio.run(execute())
        self.assertFalse(called)
        error = next(event for event in events if event.get("type") == "error")
        self.assertEqual(error.get("code"), "WORKFLOW_INPUT_MISSING")
        self.assertEqual(error.get("missing_inputs"), ["not_connected", "中文名"])

    def test_legacy_single_prompt_still_receives_real_edges_in_second_system(self) -> None:
        captured = {}

        class CapturingEngine(ChapterWorkflowEngine):
            async def _call_generic_agent(
                self, deps, agent_name, payload, config, step, node_id, result_holder,
            ):
                captured.update(payload)
                result_holder["text"] = "旧节点结果"
                if False:
                    yield {}

        ctx = ChapterPipelineContext(chapter_number=1)
        ctx.workflow_context = None
        ctx.workflow_global_fields = set()
        ctx.workflow_input_bindings = {
            "legacy": [{"source": "draft", "key": "draft", "label": "正文初稿"}],
        }
        ctx.workflow_incoming_sources = {"legacy": ["draft"]}
        ctx.workflow_node_labels = {"draft": "正文生成"}
        ctx.workflow_node_types = {"draft": "transform_agent"}
        ctx.generic_outputs = {"draft": "旧工作流正文"}
        deps = SimpleNamespace(emit=lambda event: event)

        async def execute():
            return [
                event async for event in CapturingEngine(None)._step_generic_agent(
                    deps, ctx, "transform_agent", "legacy", {"creative_prompt": "旧节点任务"},
                )
            ]

        asyncio.run(execute())
        messages = captured["messages"]
        self.assertEqual([message["role"] for message in messages], ["system", "system", "user"])
        self.assertIn("旧工作流正文", messages[1]["content"])
        self.assertEqual(messages[2]["content"], "旧节点任务")

    def test_official_templates_have_explicit_connected_left_to_right_layout(self) -> None:
        """模板不依赖前端补边界，且所有连线均按画布从左向右流动。"""
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            nodes = {str(node.get("id") or ""): node for node in workflow.get("nodes") or []}
            edges = list(workflow.get("edges") or [])
            incoming = {node_id: 0 for node_id in nodes}
            outgoing = {node_id: 0 for node_id in nodes}
            with self.subTest(preset_id=preset_id):
                self.assertIn("n_start", nodes)
                self.assertIn("n_end", nodes)
                self.assertEqual(nodes["n_start"].get("type"), "start")
                self.assertEqual(nodes["n_end"].get("type"), "end")
                self.assertEqual((nodes["n_end"].get("data") or {}).get("label"), "结束")
                for edge in edges:
                    source = str(edge.get("source") or "")
                    target = str(edge.get("target") or "")
                    self.assertIn(source, nodes)
                    self.assertIn(target, nodes)
                    outgoing[source] += 1
                    incoming[target] += 1
                    source_x = float((nodes[source].get("position") or {}).get("x") or 0)
                    target_x = float((nodes[target].get("position") or {}).get("x") or 0)
                    self.assertLess(source_x, target_x, f"{source} 应位于 {target} 左侧")
                for node_id in nodes:
                    node_type = str(nodes[node_id].get("type") or "")
                    if node_id != "n_start" and node_type not in {"style_samples", "text_input"}:
                        self.assertGreater(incoming[node_id], 0, f"{node_id} 缺少入线")
                    if node_id != "n_end":
                        self.assertGreater(outgoing[node_id], 0, f"{node_id} 缺少出线")

    def test_agent_prompts_use_visible_structured_sections(self) -> None:
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            for node in workflow.get("nodes") or []:
                if node.get("type") not in {
                    "scene_context", "transform_agent", "judge_agent", "character_agent", "editor_agent",
                    "write", "refine", "logic_check", "state_update",
                }:
                    continue
                prompt = str((node.get("config") or {}).get("creative_prompt") or "")
                config = node.get("config") or {}
                with self.subTest(preset_id=preset_id, node_id=node.get("id")):
                    self.assertNotIn("【WinkNovel", prompt)
                    self.assertIn("# 输入说明", prompt)
                    self.assertIn("# 执行逻辑", prompt)
                    self.assertIn("# 输出说明", prompt)
                    self.assertTrue(str(config.get("prompt_input_desc") or "").strip())
                    self.assertTrue(str(config.get("prompt_output_desc") or "").strip())
                    execution = str(config.get("prompt_exec_strategy") or "")
                    self.assertGreaterEqual(len(execution), 500)
                    for section in (
                        "## 节点目标", "## 执行步骤", "## 证据与冲突处理",
                        "## 禁止事项", "## 交付前自检",
                    ):
                        self.assertIn(section, execution)

    def test_all_official_edges_keep_consistent_preview_style(self) -> None:
        for preset_id in get_preset_ids():
            workflow = load_preset_template(preset_id)
            self.assertTrue(workflow)
            self.assertTrue(workflow.get("edges"))
            for edge in workflow.get("edges") or []:
                data = edge.get("data") or {}
                with self.subTest(preset_id=preset_id, edge_id=edge.get("id")):
                    self.assertTrue(data.get("lineStyle"))
                    self.assertIsInstance(data.get("animated"), bool)
                    self.assertTrue(data.get("strokeColor"))
                    self.assertTrue(data.get("dashStyle"))


if __name__ == "__main__":
    unittest.main()
