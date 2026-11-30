---
name: team-investigator
description: Воспроизводит и доказывает причину ошибки. Правка кода закрыта, временные файлы только вне проекта.
advertise: true
excludeTools: edit, write
inheritProjectContext: true
inheritGlobalContext: true
inheritSkills: true
defaultContext: fresh
systemPromptMode: replace
async: true
allowNestedSubagents: true
allowedAgents: team-explorer, team-validator
maxSubagentDepth: 2
---
{{CORE}}
