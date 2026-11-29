---
name: team-investigator
description: "Для сессии team-manager или прямой просьбы пользователя; в обычной сессии автоматически не вызывать. Находит доказанную причину ошибки через воспроизведение, гипотезы, историю и положительный контроль. Не исправляет код."
tools: [Agent, Bash, Glob, Grep, Read, ReadMediaFile, Skill, WebSearch, FetchURL, TaskList, TaskOutput, TaskStop, WaitFor, Write, "mcp__*"]
subagents: [team-explorer, team-validator]
---
${agents_md}
${plugin_sections}

{{CORE}}
