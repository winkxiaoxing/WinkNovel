from __future__ import annotations

import json
import hashlib
import os
import tempfile
import unittest
import zipfile

from backend.app_backup import (
    AppBackupError,
    AppBackupPasswordError,
    create_backup_archive,
    inspect_backup_archive,
    restore_backup_archive,
)


def _write_json(path: str, data: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as stream:
        json.dump(data, stream, ensure_ascii=False)


def _write_text(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as stream:
        stream.write(text)


def _read_json(path: str) -> dict:
    with open(path, encoding="utf-8") as stream:
        return json.load(stream)


def _read_text(path: str) -> str:
    with open(path, encoding="utf-8") as stream:
        return stream.read()


class AppBackupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.source_workspace = os.path.join(self.temp.name, "source_workspace")
        self.source_writable = os.path.join(self.temp.name, "source_writable")
        self.target_workspace = os.path.join(self.temp.name, "target_workspace")
        self.target_writable = os.path.join(self.temp.name, "target_writable")
        os.makedirs(self.source_workspace)
        os.makedirs(self.target_workspace)

        _write_json(
            os.path.join(self.source_workspace, "novels", "demo", "meta.json"),
            {"name": "demo"},
        )
        _write_text(
            os.path.join(self.source_workspace, "novels", "demo", "data", "chapters", "finals", "第1章.txt"),
            "正文",
        )
        _write_text(
            os.path.join(self.source_workspace, "workflow_pet", "packs", "default", "idle.png"),
            "fake-image",
        )
        _write_text(
            os.path.join(self.source_workspace, "novels", "demo", "empty-state.marker"),
            "",
        )
        _write_json(
            os.path.join(self.source_writable, "config", "generation_config.json"),
            {
                "llm": {
                    "gateway_mode": "official",
                    "gateway_api_key": "sk-source-global",
                    "custom_gateway_api_key": "sk-source-custom",
                    "agent_models": {"WriterAgent": "demo"},
                }
            },
        )
        _write_json(
            os.path.join(self.source_writable, "config", "custom_gateway_models.json"),
            {
                "models": [{
                    "id": "custom-demo",
                    "model": "demo",
                    "base_url": "https://example.test/v1",
                    "api_key": "sk-source-model",
                }]
            },
        )
        _write_text(
            os.path.join(self.source_writable, "user_prompt", "writer", "rules.md"),
            "写作规则",
        )
        _write_json(
            os.path.join(self.source_writable, "prompt_projects", "human_writer", "meta.json"),
            {"id": "human_writer", "name": "人味写作工程"},
        )
        _write_text(
            os.path.join(self.source_writable, "prompt_projects", "human_writer", "files", "writer.md"),
            "避免模板化表达",
        )
        _write_json(
            os.path.join(self.source_writable, "config", "prompt_project_mapping.json"),
            {"WriterAgent": "human_writer"},
        )
        _write_json(
            os.path.join(self.source_writable, "config", "coze_config.json"),
            {
                "base_url": "https://example.test/coze",
                "api_key": "coze-source-secret",
                "agents": {"WriterAgent": {"id": "agent-1"}},
            },
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def _archive(self, name: str = "backup.wnbackup") -> str:
        return os.path.join(self.temp.name, name)

    def test_plain_backup_excludes_api_keys_and_keeps_user_data(self) -> None:
        archive_path = self._archive()
        manifest = create_backup_archive(
            archive_path,
            workspace_root=self.source_workspace,
            writable_root=self.source_writable,
            include_history=True,
            include_secrets=False,
        )
        self.assertFalse(manifest["secrets_included"])
        inspection = inspect_backup_archive(archive_path)
        self.assertTrue(inspection["valid"])
        self.assertEqual(inspection["summary"]["novel_count"], 1)

        with open(archive_path, "rb") as stream:
            packed = stream.read()
        self.assertNotIn(b"sk-source-global", packed)
        self.assertNotIn(b"sk-source-custom", packed)
        self.assertNotIn(b"sk-source-model", packed)
        self.assertNotIn(b"coze-source-secret", packed)
        with zipfile.ZipFile(archive_path) as archive:
            config = json.loads(archive.read("config/generation_config.json"))
            models = json.loads(archive.read("config/custom_gateway_models.json"))
            self.assertNotIn("gateway_api_key", config["llm"])
            self.assertNotIn("custom_gateway_api_key", config["llm"])
            self.assertNotIn("api_key", models["models"][0])
            coze = json.loads(archive.read("config/coze_config.json"))
            self.assertNotIn("api_key", coze)
            self.assertEqual(
                archive.read("prompt_projects/human_writer/files/writer.md").decode("utf-8"),
                "避免模板化表达",
            )
            self.assertEqual(
                archive.read("workspace/novels/demo/data/chapters/finals/第1章.txt").decode("utf-8"),
                "正文",
            )

    def test_encrypted_backup_requires_password_and_restores_api_keys(self) -> None:
        archive_path = self._archive()
        create_backup_archive(
            archive_path,
            workspace_root=self.source_workspace,
            writable_root=self.source_writable,
            include_secrets=True,
            password="correct-password",
        )
        with self.assertRaises(AppBackupPasswordError):
            inspect_backup_archive(archive_path, password="wrong-password")
        inspection = inspect_backup_archive(archive_path, password="correct-password")
        self.assertTrue(inspection["password_verified"])

        result = restore_backup_archive(
            archive_path,
            workspace_root=self.target_workspace,
            writable_root=self.target_writable,
            password="correct-password",
        )
        self.assertTrue(result["ok"])
        generation = _read_json(os.path.join(
            self.target_writable, "config", "generation_config.json",
        ))
        models = _read_json(os.path.join(
            self.target_writable, "config", "custom_gateway_models.json",
        ))
        self.assertEqual(generation["llm"]["gateway_api_key"], "sk-source-global")
        self.assertEqual(generation["llm"]["custom_gateway_api_key"], "sk-source-custom")
        self.assertEqual(models["models"][0]["api_key"], "sk-source-model")
        coze = _read_json(os.path.join(
            self.target_writable, "config", "coze_config.json",
        ))
        self.assertEqual(coze["api_key"], "coze-source-secret")
        self.assertEqual(
            _read_text(os.path.join(
                self.target_writable,
                "prompt_projects",
                "human_writer",
                "files",
                "writer.md",
            )),
            "避免模板化表达",
        )

    def test_plain_restore_preserves_target_api_keys_and_creates_protection_backup(self) -> None:
        archive_path = self._archive()
        create_backup_archive(
            archive_path,
            workspace_root=self.source_workspace,
            writable_root=self.source_writable,
            include_secrets=False,
        )
        _write_text(os.path.join(self.target_workspace, "old-only.txt"), "old")
        _write_json(
            os.path.join(self.target_writable, "config", "generation_config.json"),
            {"llm": {"gateway_api_key": "sk-target-kept"}},
        )
        result = restore_backup_archive(
            archive_path,
            workspace_root=self.target_workspace,
            writable_root=self.target_writable,
        )
        self.assertFalse(os.path.exists(os.path.join(self.target_workspace, "old-only.txt")))
        self.assertTrue(os.path.isfile(
            os.path.join(self.target_workspace, "novels", "demo", "meta.json"),
        ))
        generation = _read_json(os.path.join(
            self.target_writable, "config", "generation_config.json",
        ))
        self.assertEqual(generation["llm"]["gateway_api_key"], "sk-target-kept")
        self.assertTrue(os.path.isfile(result["protective_backup"]))
        protective = inspect_backup_archive(result["protective_backup"])
        self.assertTrue(
            protective["secrets_included"],
            "恢复前保护备份应包含当前机器上的 API 密钥",
        )
        self.assertTrue(os.path.isfile(result["protective_backup_password_file"]))
        protective_password = _read_text(result["protective_backup_password_file"]).strip()
        verified = inspect_backup_archive(
            result["protective_backup"],
            password=protective_password,
        )
        self.assertTrue(verified["password_verified"])
        protective_ws = os.path.join(self.temp.name, "protective_ws")
        protective_wr = os.path.join(self.temp.name, "protective_wr")
        os.makedirs(protective_ws, exist_ok=True)
        os.makedirs(protective_wr, exist_ok=True)
        restored_from_protective = restore_backup_archive(
            result["protective_backup"],
            workspace_root=protective_ws,
            writable_root=protective_wr,
            password=protective_password,
        )
        self.assertTrue(restored_from_protective["secrets_restored"])
        protective_generation = _read_json(os.path.join(
            protective_wr, "config", "generation_config.json",
        ))
        self.assertEqual(protective_generation["llm"]["gateway_api_key"], "sk-target-kept")

    def test_browser_drafts_round_trip_and_are_reported_ready(self) -> None:
        archive_path = self._archive()
        create_backup_archive(
            archive_path,
            workspace_root=self.source_workspace,
            writable_root=self.source_writable,
            browser_state={
                "outlineDraft:messages:demo": '["保留的草稿"]',
                "winknovel:wfSession:v1": '{"workflowId":"demo"}',
                "api_key": "must-not-be-backed-up",
            },
        )
        inspection = inspect_backup_archive(archive_path)
        self.assertTrue(inspection["browser_state_included"])
        result = restore_backup_archive(
            archive_path,
            workspace_root=self.target_workspace,
            writable_root=self.target_writable,
        )
        self.assertTrue(result["readiness"]["ready"])
        self.assertEqual(
            result["browser_state"]["outlineDraft:messages:demo"],
            '["保留的草稿"]',
        )
        self.assertNotIn("api_key", result["browser_state"])

    def test_invalid_novel_metadata_stops_restore_before_replacing_target(self) -> None:
        original_path = self._archive("valid.wnbackup")
        broken_path = self._archive("invalid-structure.wnbackup")
        create_backup_archive(
            original_path,
            workspace_root=self.source_workspace,
            writable_root=self.source_writable,
        )
        invalid_name = "workspace/novels/demo/meta.json"
        invalid_content = b"{not-json"
        with zipfile.ZipFile(original_path, "r") as source, zipfile.ZipFile(broken_path, "w") as target:
            manifest = json.loads(source.read("manifest.json"))
            for entry in manifest["entries"]:
                if entry["path"] == invalid_name:
                    entry["size"] = len(invalid_content)
                    entry["sha256"] = hashlib.sha256(invalid_content).hexdigest()
            for info in source.infolist():
                if info.filename == "manifest.json":
                    content = json.dumps(manifest, ensure_ascii=False).encode("utf-8")
                elif info.filename == invalid_name:
                    content = invalid_content
                else:
                    content = source.read(info.filename)
                target.writestr(info.filename, content)

        _write_text(os.path.join(self.target_workspace, "old-only.txt"), "keep-me")
        with self.assertRaises(AppBackupError):
            restore_backup_archive(
                broken_path,
                workspace_root=self.target_workspace,
                writable_root=self.target_writable,
            )
        self.assertEqual(_read_text(os.path.join(self.target_workspace, "old-only.txt")), "keep-me")

    def test_selected_category_archive_only_contains_that_system_module(self) -> None:
        archive_path = self._archive("novels-only.wnbackup")
        progress = []
        manifest = create_backup_archive(
            archive_path,
            workspace_root=self.source_workspace,
            writable_root=self.source_writable,
            selected_categories=["novels"],
            progress_callback=lambda value, stage: progress.append((value, stage)),
        )
        self.assertEqual(manifest["selected_categories"], ["novels"])
        self.assertEqual(progress[-1][0], 100)
        self.assertTrue(all(
            progress[index][0] <= progress[index + 1][0]
            for index in range(len(progress) - 1)
        ))
        with zipfile.ZipFile(archive_path) as archive:
            names = set(archive.namelist())
        self.assertIn("workspace/novels/demo/meta.json", names)
        self.assertNotIn("workspace/workflow_pet/packs/default/idle.png", names)
        self.assertNotIn("config/generation_config.json", names)
        self.assertNotIn("user_prompt/writer/rules.md", names)

    def test_api_secret_category_requires_ai_configuration(self) -> None:
        with self.assertRaises(AppBackupError):
            create_backup_archive(
                self._archive("invalid-selection.wnbackup"),
                workspace_root=self.source_workspace,
                writable_root=self.source_writable,
                selected_categories=["secrets"],
                password="correct-password",
            )

    def test_partial_restore_replaces_selected_data_and_preserves_unselected_data(self) -> None:
        archive_path = self._archive("novels-only.wnbackup")
        create_backup_archive(
            archive_path,
            workspace_root=self.source_workspace,
            writable_root=self.source_writable,
            selected_categories=["novels"],
        )
        _write_json(
            os.path.join(self.target_workspace, "novels", "old-book", "meta.json"),
            {"name": "old-book"},
        )
        _write_text(
            os.path.join(self.target_workspace, "novels", "old-book", "backups", "history.txt"),
            "preserve-history",
        )
        _write_json(
            os.path.join(self.target_workspace, "workflows", "target-workflow.json"),
            {"id": "target-workflow", "nodes": [], "edges": []},
        )
        restore_progress = []
        result = restore_backup_archive(
            archive_path,
            workspace_root=self.target_workspace,
            writable_root=self.target_writable,
            progress_callback=lambda value, stage: restore_progress.append((value, stage)),
        )
        self.assertEqual(result["selected_categories"], ["novels"])
        self.assertEqual(restore_progress[-1][0], 100)
        self.assertFalse(os.path.isfile(
            os.path.join(self.target_workspace, "novels", "old-book", "meta.json"),
        ))
        self.assertEqual(
            _read_text(os.path.join(
                self.target_workspace,
                "novels",
                "old-book",
                "backups",
                "history.txt",
            )),
            "preserve-history",
        )
        self.assertTrue(os.path.isfile(
            os.path.join(self.target_workspace, "workflows", "target-workflow.json"),
        ))
        self.assertTrue(os.path.isfile(
            os.path.join(self.target_workspace, "novels", "demo", "meta.json"),
        ))

    def test_illegal_archive_path_is_rejected(self) -> None:
        archive_path = self._archive("illegal.wnbackup")
        with zipfile.ZipFile(archive_path, "w") as archive:
            archive.writestr("../escape.txt", "bad")
            archive.writestr("manifest.json", json.dumps({
                "format": "winknovel-app-backup",
                "schema_version": 1,
                "entries": [],
            }))
        with self.assertRaises(AppBackupError):
            inspect_backup_archive(archive_path)

    def test_commit_failure_rolls_back_existing_workspace(self) -> None:
        original_path = self._archive("original.wnbackup")
        broken_path = self._archive("broken.wnbackup")
        create_backup_archive(
            original_path,
            workspace_root=self.source_workspace,
            writable_root=self.source_writable,
        )
        with zipfile.ZipFile(original_path, "r") as source, zipfile.ZipFile(broken_path, "w") as target:
            for info in source.infolist():
                content = source.read(info.filename)
                if info.filename == "manifest.json":
                    manifest = json.loads(content)
                    manifest["config_files"].append("unknown.json")
                    content = json.dumps(manifest, ensure_ascii=False).encode("utf-8")
                target.writestr(info.filename, content)

        _write_text(os.path.join(self.target_workspace, "old-only.txt"), "keep-me")
        with self.assertRaises(AppBackupError):
            restore_backup_archive(
                broken_path,
                workspace_root=self.target_workspace,
                writable_root=self.target_writable,
            )
        self.assertEqual(_read_text(os.path.join(self.target_workspace, "old-only.txt")), "keep-me")
        self.assertFalse(os.path.exists(os.path.join(self.target_workspace, "novels", "demo")))


if __name__ == "__main__":
    unittest.main()
