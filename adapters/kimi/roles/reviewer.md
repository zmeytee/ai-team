---
name: team-reviewer
description: "Для сессии team-manager или прямой просьбы пользователя; в обычной сессии автоматически не вызывать. Независимо ревьюит коммит или рабочее дерево: слепая сверка постановки, потребители, регрессии, происхождение находок и вердикт. Только чтение."
tools: [Agent, Bash, Glob, Grep, Read, ReadMediaFile, Skill, WebSearch, FetchURL, TaskList, TaskOutput, WaitFor]
subagents: [team-reviewer]
---
${agents_md}
${plugin_sections}

{{CORE}}
