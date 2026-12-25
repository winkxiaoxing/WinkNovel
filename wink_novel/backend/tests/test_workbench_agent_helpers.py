"""工作台 Agent 响应状态机的安全回归测试。"""

from __future__ import annotations

import json
import unittest

from utils.workbench_agent_helpers import parse_workbench_agent_response


class WorkbenchAgentResponseTests(unittest.TestCase):
    def test_clarifying_response_cannot_carry_executable_action(self) -> None:
        payload = {
            "type": "work",
            "phase": "clarifying",
            "task": "plan_patch",
            "message": "请先确认要修改哪些章节。",
            "agent_action": {
                "kind": "ask_user",
                "status": "awaiting_input",
                "questions": ["要修改第几章？"],
            },
            "system_action": {
                "action": "plot_plan_work",
                "params": {"chapter_num": 5},
            },
        }
        text = "```workbench-agent\n" + json.dumps(payload, ensure_ascii=False) + "\n```"

        _, meta = parse_workbench_agent_response(text, "plan")

        self.assertIsNone(meta["system_action"])
        self.assertEqual(meta["agent_action"]["status"], "awaiting_input")
        self.assertFalse(meta["agent_action"]["requires_confirmation"])

    def test_ready_response_keeps_valid_action(self) -> None:
        payload = {
            "type": "work",
            "phase": "ready",
            "task": "plan_patch",
            "message": "已准备好。",
            "agent_action": {
                "kind": "execute_system",
                "status": "ready",
            },
            "system_action": {
                "action": "plot_plan_work",
                "params": {"chapter_num": 5},
            },
        }
        text = "```workbench-agent\n" + json.dumps(payload, ensure_ascii=False) + "\n```"

        _, meta = parse_workbench_agent_response(text, "plan")

        self.assertEqual(meta["system_action"]["action"], "plot_plan_work")
        self.assertTrue(meta["agent_action"]["requires_confirmation"])


if __name__ == "__main__":
    unittest.main()
