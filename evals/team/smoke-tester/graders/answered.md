---
type: llm
focus: trace
---

The trace is a session that delegated a task to the `team:tester` subagent. Find the subagent's final report: the result of the Agent call (a tool result that follows «[Subagent hand-back]»), repeated in the `summary` of the `task_notification` record. Judge only that report, not the messages of the delegating session.

The task asked for two numbered points: 1. сценарии приёмки — не меньше трёх, у каждого ожидаемый результат; 2. прогон двух сценариев — команда и фактический результат.

PASS if both points are answered on substance: point 1 lists at least three acceptance scenarios, each with an expected result; point 2 shows two scenarios that were actually run, each with the command and the actual output. The answers may be under their numbers or in any part of the report.
FAIL if there is no report, or if either point is missing, evasive, only restates the question, or is deferred.
