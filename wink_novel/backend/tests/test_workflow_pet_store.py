from __future__ import annotations

import base64
import json
import os
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

from backend import workflow_pet_store as store


def _data_url(payload: bytes, mime: str = "image/png") -> str:
    encoded = base64.b64encode(payload).decode("ascii")
    return f"data:{mime};base64,{encoded}"


class WorkflowPetStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.previous_workspace = store.WORKSPACE_ROOT
        store.WORKSPACE_ROOT = self.temp.name
        store._LAST_UPDATED_AT_MS = 0

    def tearDown(self) -> None:
        store.WORKSPACE_ROOT = self.previous_workspace
        self.temp.cleanup()

    @property
    def config_path(self) -> str:
        return os.path.join(self.temp.name, "workflow_pet", "config.json")

    def test_repeated_get_does_not_rewrite_config(self) -> None:
        first = store.export_workflow_pet()
        first_mtime = os.stat(self.config_path).st_mtime_ns
        time.sleep(0.01)
        second = store.export_workflow_pet()
        second_mtime = os.stat(self.config_path).st_mtime_ns

        self.assertEqual(first_mtime, second_mtime)
        self.assertEqual(first["activity_preferences"], second["activity_preferences"])
        self.assertTrue(second["activity_preferences"]["allow_walk"])
        self.assertFalse(second["activity_preferences"]["position_locked"])
        self.assertFalse(second["activity_preferences"]["reduced_motion"])

    def test_activity_preferences_are_normalized_and_persisted(self) -> None:
        result = store.save_workflow_pet_config({
            "activity_preferences": {
                "allow_walk": "false",
                "position_locked": "true",
                "speed": 99,
                "reduced_motion": "true",
                "wander_interval_sec": 999,
            }
        })
        prefs = result["activity_preferences"]
        self.assertEqual(prefs["speed"], 2.5)
        self.assertFalse(prefs["allow_walk"])
        self.assertTrue(prefs["position_locked"])
        self.assertTrue(prefs["reduced_motion"])
        self.assertEqual(prefs["wander_interval_sec"], 180)
        self.assertNotIn("show_bubble", prefs)
        self.assertNotIn("bubble_duration_sec", prefs)

        with open(self.config_path, "r", encoding="utf-8") as file:
            persisted = json.load(file)
        self.assertEqual(persisted["activity_preferences"], prefs)
        self.assertNotIn("desktop_preferences", persisted)
        leftovers = [name for name in os.listdir(os.path.dirname(self.config_path)) if name.endswith(".tmp")]
        self.assertEqual(leftovers, [])

    def test_legacy_desktop_preferences_migrate_to_activity(self) -> None:
        result = store.save_workflow_pet_config({
            "desktop_preferences": {
                "allow_walk": False,
                "position_locked": True,
                "speed": 1.35,
            }
        })
        prefs = result["activity_preferences"]
        self.assertFalse(prefs["allow_walk"])
        self.assertTrue(prefs["position_locked"])
        self.assertEqual(prefs["speed"], 1.35)

    def test_high_frequency_updates_have_distinct_millisecond_versions(self) -> None:
        store.export_workflow_pet()

        def save(index: int) -> int:
            state = store.PET_STATES[index % len(store.PET_STATES)]
            response = store.save_workflow_pet_image(state, _data_url(f"frame-{index}".encode("ascii")))
            active = next(pack for pack in response["packs"] if pack["is_active"])
            return active["updated_at"]

        with ThreadPoolExecutor(max_workers=8) as executor:
            versions = list(executor.map(save, range(18)))

        self.assertEqual(len(set(versions)), len(versions))
        self.assertTrue(all(version >= 1_000_000_000_000 for version in versions))
        with open(self.config_path, "r", encoding="utf-8") as file:
            json.load(file)

    def test_batch_validation_is_all_or_nothing(self) -> None:
        # 批量接口保留 legacy packs 事务目录；单图 idle 已迁移到 pets/prototype。
        store.save_workflow_pet_images_batch({"idle": _data_url(b"original")})
        idle_path = os.path.join(self.temp.name, "workflow_pet", "packs", "default", "idle.png")
        with open(idle_path, "rb") as file:
            original = file.read()

        with self.assertRaises(ValueError):
            store.save_workflow_pet_images_batch({
                "idle": _data_url(b"replacement"),
                "thinking": "not-a-data-url",
            })

        with open(idle_path, "rb") as file:
            self.assertEqual(file.read(), original)

    def test_batch_commit_and_config_failure_rollback(self) -> None:
        store.save_workflow_pet_images_batch({"idle": _data_url(b"original")})
        idle_path = os.path.join(self.temp.name, "workflow_pet", "packs", "default", "idle.png")

        with mock.patch.object(store, "_write_config", side_effect=OSError("simulated disk failure")):
            with self.assertRaises(OSError):
                store.save_workflow_pet_images_batch({"idle": _data_url(b"replacement")})
        with open(idle_path, "rb") as file:
            self.assertEqual(file.read(), b"original")

        payload = {state: _data_url(f"{state}-image".encode("ascii")) for state in store.PET_STATES}
        result = store.save_workflow_pet_images_batch(payload, require_all_states=True)
        self.assertEqual(next(pack for pack in result["packs"] if pack["is_active"])["ready_count"], 4)
        pack_root = os.path.dirname(idle_path)
        self.assertFalse(any(name.startswith((".txn-", ".backup-", ".failed-")) for name in os.listdir(os.path.dirname(pack_root))))

    def test_interrupted_directory_swap_restores_the_last_backup(self) -> None:
        packs_root = os.path.join(self.temp.name, "workflow_pet", "packs")
        backup = os.path.join(packs_root, f".backup-default-{'a' * 32}")
        os.makedirs(backup, exist_ok=True)
        with open(os.path.join(backup, "idle.png"), "wb") as file:
            file.write(b"last-committed")

        result = store.export_workflow_pet()
        # 恢复完成后，加载流程会把旧 packs 目录迁入新的 actionframes 目录。
        restored = os.path.join(
            self.temp.name, "workflow_pet", "pets", "actionframes", "default", "idle.png",
        )
        self.assertTrue(os.path.isfile(restored))
        self.assertEqual(
            result["images"]["idle"].split("?", 1)[0],
            "/api/workflow-pet/images/pets/actionframes/default/idle.png",
        )
        self.assertFalse(os.path.exists(backup))

    def test_precommit_journal_rolls_back_swapped_images_after_crash(self) -> None:
        store.save_workflow_pet_images_batch({"idle": _data_url(b"last-committed")})
        packs_root = os.path.join(self.temp.name, "workflow_pet", "packs")
        target = os.path.join(packs_root, "default")
        transaction_id = "b" * 32
        backup = os.path.join(packs_root, f".backup-default-{transaction_id}")
        journal = os.path.join(packs_root, f".journal-default-{transaction_id}.json")
        os.replace(target, backup)
        os.makedirs(target)
        with open(os.path.join(target, "idle.png"), "wb") as file:
            file.write(b"uncommitted-new-image")
        with open(self.config_path, "r", encoding="utf-8") as file:
            old_config = json.load(file)
        old_version = old_config["packs"]["default"]["updated_at"]
        with open(journal, "w", encoding="utf-8") as file:
            json.dump({
                "pack_id": "default",
                "transaction_id": transaction_id,
                "updated_at": old_version + 10,
                "target_existed": True,
            }, file)

        store.export_workflow_pet()
        with open(os.path.join(target, "idle.png"), "rb") as file:
            self.assertEqual(file.read(), b"last-committed")
        self.assertFalse(os.path.exists(backup))
        self.assertFalse(os.path.exists(journal))

    def test_committed_journal_keeps_new_images_and_discards_backup(self) -> None:
        store.save_workflow_pet_images_batch({"idle": _data_url(b"old-image")})
        packs_root = os.path.join(self.temp.name, "workflow_pet", "packs")
        target = os.path.join(packs_root, "default")
        transaction_id = "c" * 32
        backup = os.path.join(packs_root, f".backup-default-{transaction_id}")
        journal = os.path.join(packs_root, f".journal-default-{transaction_id}.json")
        os.replace(target, backup)
        os.makedirs(target)
        with open(os.path.join(target, "idle.png"), "wb") as file:
            file.write(b"committed-new-image")
        with open(self.config_path, "r", encoding="utf-8") as file:
            config = json.load(file)
        version = int(config["packs"]["default"]["updated_at"]) + 10
        config["packs"]["default"]["updated_at"] = version
        with open(self.config_path, "w", encoding="utf-8") as file:
            json.dump(config, file)
        with open(journal, "w", encoding="utf-8") as file:
            json.dump({
                "pack_id": "default",
                "transaction_id": transaction_id,
                "updated_at": version,
                "target_existed": True,
            }, file)

        store.export_workflow_pet()
        with open(os.path.join(target, "idle.png"), "rb") as file:
            self.assertEqual(file.read(), b"committed-new-image")
        self.assertFalse(os.path.exists(backup))
        self.assertFalse(os.path.exists(journal))

    def test_animation_playback_settings_update_without_rewriting_asset(self) -> None:
        store.export_workflow_pet()
        store.save_workflow_pet_animation(
            "idle",
            _data_url(b"sprite-strip"),
            columns=6,
            frames=6,
            fps=6,
            loop=True,
        )
        asset_path = os.path.join(
            self.temp.name,
            "workflow_pet",
            "pets",
            "actionframes",
            "default",
            "idle_animation.png",
        )
        before = os.stat(asset_path).st_mtime_ns
        result = store.update_workflow_pet_animation_settings(
            "default",
            "idle",
            fps=10,
            loop=False,
        )
        after = os.stat(asset_path).st_mtime_ns
        animation = result["animations"]["idle"]
        self.assertEqual(before, after)
        self.assertEqual(animation["fps"], 10)
        self.assertFalse(animation["loop"])

    def test_rise_fall_playback_settings_update_legacy_climb(self) -> None:
        """旧 climb 映射到上移/下移时，改一侧 FPS 应物化为独立条目，不拖累另一侧。"""
        store.export_workflow_pet()
        store.save_workflow_pet_animation(
            "climb",
            _data_url(b"climb-strip"),
            columns=8,
            frames=8,
            fps=2,
            loop=True,
        )
        rise_result = store.update_workflow_pet_animation_settings(
            "default", "rise", fps=9, loop=True,
        )
        self.assertEqual(rise_result["animations"]["rise"]["fps"], 9)
        self.assertEqual(rise_result["animations"]["fall"]["fps"], 2)
        fall_result = store.update_workflow_pet_animation_settings(
            "default", "fall", fps=4, loop=False,
        )
        self.assertEqual(fall_result["animations"]["rise"]["fps"], 9)
        self.assertEqual(fall_result["animations"]["fall"]["fps"], 4)
        self.assertFalse(fall_result["animations"]["fall"]["loop"])
        raw = store.load_workflow_pet()
        anims = ((raw.get("packs") or {}).get("default") or {}).get("animations") or {}
        self.assertEqual(anims["climb"]["fps"], 2)
        self.assertEqual(anims["rise"]["fps"], 9)
        self.assertEqual(anims["fall"]["fps"], 4)
        self.assertTrue(anims["rise"]["file"].endswith("rise_animation.png"))
        self.assertTrue(anims["fall"]["file"].endswith("fall_animation.png"))

    def test_autonomous_action_animation_is_exported(self) -> None:
        store.export_workflow_pet()
        result = store.save_workflow_pet_animation(
            "walk",
            _data_url(b"walk-strip"),
            columns=4,
            frames=4,
            fps=8,
            loop=True,
        )
        self.assertEqual(result["animations"]["walk"]["frames"], 4)
        relative = result["animations"]["walk"]["file"].split("/api/workflow-pet/images/", 1)[1].split("?", 1)[0]
        self.assertTrue(store.image_path(relative).endswith("walk_animation.png"))

    def test_duplicate_pack_copies_images_and_animation_metadata(self) -> None:
        store.export_workflow_pet()
        store.save_workflow_pet_image("idle", _data_url(b"original-idle"))
        store.save_workflow_pet_animation(
            "walk", _data_url(b"original-walk"), columns=4, frames=4, fps=8, loop=True,
        )
        result = store.duplicate_pet_pack("default", "安全副本")
        duplicate = next(pack for pack in result["packs"] if pack["name"] == "安全副本")
        self.assertNotEqual(duplicate["id"], "default")
        self.assertIn("idle", duplicate["images"])
        self.assertIn("walk", duplicate["animations"])
        original = os.path.join(self.temp.name, "workflow_pet", "pets", "prototype", "default.png")
        copied = os.path.join(self.temp.name, "workflow_pet", "pets", "prototype", f"{duplicate['id']}.png")
        with open(original, "rb") as source, open(copied, "rb") as target:
            self.assertEqual(source.read(), target.read())

    def test_animation_source_and_split_frames_are_served(self) -> None:
        """调整裁切依赖 source；预览依赖 packs 下分隔单帧。"""
        store.export_workflow_pet()
        tiny_png = (
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
            b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
            b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        result = store.save_workflow_pet_animation(
            "walk",
            _data_url(tiny_png),
            source_data_url=_data_url(tiny_png),
            frame_data_urls=[_data_url(tiny_png), _data_url(tiny_png), _data_url(tiny_png), _data_url(tiny_png)],
            crops=[{"x": 0, "y": 0.2, "w": 1, "h": 0.8}] * 4,
            columns=4,
            frames=4,
            fps=8,
            loop=True,
        )
        animation = result["animations"]["walk"]
        self.assertEqual(len(animation["crops"]), 4)
        self.assertEqual(len(animation["frame_files"]), 4)
        source_rel = animation["source_file"].split("/api/workflow-pet/images/", 1)[1].split("?", 1)[0]
        self.assertTrue(source_rel.endswith("walk_animation_source.png"))
        self.assertIsNotNone(store.image_path(source_rel))
        frame_rel = animation["frame_files"][0].split("/api/workflow-pet/images/", 1)[1].split("?", 1)[0]
        self.assertTrue(frame_rel.endswith("walk_frame_01.png"))
        self.assertIsNotNone(store.image_path(frame_rel))
        frame_path = os.path.join(self.temp.name, "workflow_pet", "packs", "default", "walk_frame_01.png")
        self.assertTrue(os.path.isfile(frame_path))

    def test_image_path_serves_four_mood_states(self) -> None:
        """四态精简后 busy/done 必须能通过素材 URL 读取（回归：旧正则只认六态别名）。"""
        store.export_workflow_pet()
        for state in ("idle", "busy", "done", "error"):
            result = store.save_workflow_pet_image(state, _data_url(f"{state}-bytes".encode("utf-8")))
            relative = result["images"][state].split("/api/workflow-pet/images/", 1)[1].split("?", 1)[0]
            path = store.image_path(relative)
            self.assertIsNotNone(path, state)
            expected_name = "default.png" if state == "idle" else f"{state}.png"
            self.assertTrue(path.endswith(expected_name), path)
            asset = store.read_image_asset(relative)
            self.assertIsNotNone(asset, state)
            self.assertEqual(asset[1], "image/png")

    def test_pet_pack_bundle_export_import_roundtrip(self) -> None:
        store.export_workflow_pet()
        tiny_png = (
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
            b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
            b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        store.save_workflow_pet_image("idle", _data_url(tiny_png))
        store.save_workflow_pet_animation(
            "walk",
            _data_url(tiny_png),
            source_data_url=_data_url(tiny_png),
            frame_data_urls=[_data_url(tiny_png)] * 4,
            crops=[{"x": 0, "y": 0.1, "w": 1, "h": 0.8}] * 4,
            columns=4,
            frames=4,
            fps=8,
            loop=True,
        )
        store.update_workflow_pet_animation_settings("default", "walk", direction="left")
        # 写入 content_box（导出样例字段），确认往返保留。
        cfg = store.load_workflow_pet()
        cfg["packs"]["default"]["animations"]["walk"]["content_box"] = {
            "x": 0.1, "y": 0.2, "w": 0.7, "h": 0.6,
        }
        store._write_config(cfg)

        bundle = store.export_pet_packs_bundle(["default"])
        self.assertEqual(bundle["format"], "wink-desktop-pet-packs")
        self.assertEqual(bundle["version"], 1)
        self.assertEqual(bundle["packCount"], 1)
        pack = bundle["packs"][0]
        self.assertEqual(pack["source_id"], "default")
        self.assertEqual(pack["images"]["idle"], "file:idle.png")
        self.assertIn("idle.png", pack["files"])
        self.assertEqual(pack["animations"]["walk"]["direction"], "left")
        self.assertEqual(pack["animations"]["walk"]["content_box"]["w"], 0.7)
        self.assertEqual(len(pack["animations"]["walk"]["frame_files"]), 4)

        imported = store.import_pet_packs_bundle(bundle)
        summary = imported["import_summary"]
        self.assertEqual(summary["imported_count"], 1)
        new_id = summary["imported"][0]["id"]
        self.assertNotEqual(new_id, "default")
        created = next(row for row in imported["packs"] if row["id"] == new_id)
        self.assertIn("idle", created["images"])
        self.assertIn("walk", created["animations"])
        self.assertEqual(created["animations"]["walk"]["frames"], 4)
        raw = store.load_workflow_pet()
        walk_meta = ((raw.get("packs") or {}).get(new_id) or {}).get("animations", {}).get("walk") or {}
        self.assertEqual(walk_meta.get("direction"), "left")
        self.assertEqual(walk_meta.get("content_box", {}).get("h"), 0.6)
        self.assertTrue(os.path.isfile(os.path.join(
            self.temp.name, "workflow_pet", "pets", "prototype", f"{new_id}.png",
        )))
        self.assertTrue(os.path.isfile(os.path.join(
            self.temp.name, "workflow_pet", "packs", new_id, "walk_frame_01.png",
        )))

    def test_pet_pack_bundle_rejects_wrong_format(self) -> None:
        with self.assertRaises(ValueError):
            store.import_pet_packs_bundle({"format": "other", "version": 1, "packs": []})


if __name__ == "__main__":
    unittest.main()
