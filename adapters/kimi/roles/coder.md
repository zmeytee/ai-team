---
name: team-coder
description: "Для сессии team-manager или прямой просьбы пользователя; в обычной сессии автоматически не вызывать. Реализует согласованный план минимальным диффом, следует стилю проекта и запускает проверки участка. Не коммитит. Для независимой проверки может вызвать проверяющего."
tools: [Agent, Bash, Edit, Glob, Grep, Read, ReadMediaFile, Skill, TaskList, TaskOutput, TaskStop, TodoList, WaitFor, WebSearch, FetchURL, Write, "mcp__*"]
subagents: [team-checker]
---
${agents_md}
${plugin_sections}

{{CORE}}
