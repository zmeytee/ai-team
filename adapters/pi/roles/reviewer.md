---
name: team-reviewer
description: Независимо проверяет изменения, регрессии и соответствие постановке. Только чтение; при необходимости вызывает других team-reviewer.
advertise: true
excludeTools: edit, write
inheritProjectContext: true
inheritGlobalContext: true
inheritSkills: true
defaultContext: fresh
systemPromptMode: replace
async: true
allowNestedSubagents: true
allowedAgents: team-reviewer
maxSubagentDepth: 2
---
{{CORE}}
