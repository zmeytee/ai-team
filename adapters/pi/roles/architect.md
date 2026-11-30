---
name: team-architect
description: Исследует текущую механику, сравнивает архитектурные варианты и предлагает план реализации. Только чтение.
advertise: true
excludeTools: edit, write
inheritProjectContext: true
inheritGlobalContext: true
inheritSkills: true
defaultContext: fresh
systemPromptMode: replace
async: true
allowNestedSubagents: true
allowedAgents: team-explorer
maxSubagentDepth: 2
---
{{CORE}}
