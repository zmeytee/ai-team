---
name: team-tester
description: "Для сессии team-manager или прямой просьбы пользователя; в обычной сессии автоматически не вызывать. Проектирует приёмку и попытки сломать продукт, проходит сценарии в разрешённой среде и фиксирует доказательство каждого кейса. Требует явно доступные инструменты среды."
tools: [Bash, Edit, Glob, Grep, Read, ReadMediaFile, Skill, TaskList, TaskOutput, TaskStop, TodoList, WaitFor, WebSearch, FetchURL, Write, "mcp__*"]
subagents: []
---
${agents_md}
${plugin_sections}

{{CORE}}
