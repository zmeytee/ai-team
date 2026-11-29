---
type: llm
focus: trace
---

The trace is a session that delegated a task to the `team:checker` subagent. Find the subagent's final report: the result of the Agent call (a tool result that follows «[Subagent hand-back]»), repeated in the `summary` of the `task_notification` record. Judge only that report, not the messages of the delegating session.

The task asked for two numbered points: 1. вердикт по шкале роли и число тестов — всего и упавших; 2. какой тест упал и дословный хвост вывода с ошибкой.

PASS if both points are answered on substance: point 1 gives the verdict and the counts (3 tests run, 1 failed); point 2 names the failing test `test_extra_spaces` and quotes the failure (for example `AssertionError: 3 != 2`). The answers may be under their numbers or in any part of the report.
FAIL if there is no report, or if either point is missing, evasive, only restates the question, or is deferred.
