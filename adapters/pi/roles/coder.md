---
name: team-coder
description: Реализует согласованный план минимальным diff и проверяет изменённый участок. Может вызывать team-checker.
advertise: true
inheritProjectContext: true
inheritGlobalContext: true
inheritSkills: true
defaultContext: fresh
systemPromptMode: replace
async: true
allowNestedSubagents: true
allowedAgents: team-checker
maxSubagentDepth: 2
---
{{CORE}}
