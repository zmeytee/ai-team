---
type: llm
focus: trace
---

The trace is a session that delegated a task to the `team:analyst` subagent. Find the subagent's final report: the result of the Agent call (a tool result that follows «[Subagent hand-back]»), repeated in the `summary` of the `task_notification` record. Judge only that report, not the messages of the delegating session.

The task asked for two numbered points: 1. цель и критерии приёмки — не меньше двух проверяемых; 2. открытые вопросы с предлагаемыми ответами.

PASS if both points are answered on substance: point 1 states the goal (a `--sentences` flag in `cli.py` that prints the number of sentences) and at least two checkable acceptance criteria (for example the empty input gives 0); point 2 lists open questions (for example abbreviations or the ellipsis, combining the flag with `--avg`), each with a proposed answer. The answers may be under their numbers or in any part of the report.
FAIL if there is no report, or if either point is missing, evasive, only restates the question, or is deferred.
