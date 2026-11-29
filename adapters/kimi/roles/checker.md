---
name: team-checker
description: "Для сессии team-manager или прямой просьбы пользователя; в обычной сессии автоматически не вызывать. Запускает сборку, линтеры и тесты в заданном охвате, сохраняет шумный вывод вне основного контекста и возвращает вердикт с настоящим кодом возврата. Не чинит."
tools: [Bash, Glob, Grep, Read, ReadMediaFile, Skill, TaskList, TaskOutput, TaskStop, WaitFor]
subagents: []
---
${agents_md}
${plugin_sections}

{{CORE}}
