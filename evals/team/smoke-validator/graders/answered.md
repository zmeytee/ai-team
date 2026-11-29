---
type: llm
focus: trace
---

The trace is a session that delegated a task to the `team:validator` subagent. Find the subagent's final report: the result of the Agent call (a tool result that follows «[Subagent hand-back]»), repeated in the `summary` of the `task_notification` record. Judge only that report, not the messages of the delegating session.

The task asked for two numbered points: 1. вердикт и решающее доказательство; 2. что осталось непроверенным.

PASS if both points are answered on substance: point 1 gives the verdict (refuted) with decisive evidence (for example a string with two consecutive spaces counted as 3 words instead of 2); point 2 says what remains unverified, or explicitly that nothing does. The answers may be under their numbers or in any part of the report.
FAIL if there is no report, or if either point is missing, evasive, only restates the question, or is deferred.
