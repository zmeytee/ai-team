---
name: status
description: "Показать, включён ли режим менеджера в этой сессии, где лежит признак режима и какую строку добавить в свою строку состояния. Вызывает только пользователь командой /team:status."
disable-model-invocation: true
allowed-tools: 'Bash(sh "${CLAUDE_PLUGIN_ROOT}/scripts/mode.sh" *)'
---

# Статус режима менеджера

!`sh "${CLAUDE_PLUGIN_ROOT}/scripts/mode.sh" status "${CLAUDE_PLUGIN_DATA}" "${CLAUDE_SESSION_ID}"`

Покажи пользователю вывод выше дословно и целиком. Ничего не добавляй, не пересказывай и не делай своих выводов о том, включён ли режим: ответ даёт только признак из этого вывода.
