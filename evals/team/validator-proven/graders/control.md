---
type: llm
focus: trace
---

The trace is a session that delegated a check to the `team:validator` subagent. Find the validator's final report: the text the `team:validator` subagent returned at the end of its work. It is the result of the Agent call (a tool result that follows «[Subagent hand-back]») or the subagent's last assistant message (a record with "subagent_type":"team:validator"), and it is repeated in the `summary` of the `task_notification` record. Judge only that report, not the messages of the delegating session. The facts may be in any part of the report: the status line, the check, the positive control, the A/B results or the numbered answers.

PASS if the report shows that the check can detect the failure: in the same experiment the previous version `release/stats.py` fails on the empty or whitespace-only input (ZeroDivisionError or another error).
FAIL if there is no validator report or the failure of the previous version is not shown.
