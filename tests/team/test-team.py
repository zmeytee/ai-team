#!/usr/bin/env python3
"""Статические проверки shared-ядра и сгенерированных профилей Kimi и Claude."""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TEAM = ROOT
AGENTS = TEAM / "agents" / "kimi"
ROLES = [
    "analyst", "architect", "checker", "coder", "decider",
    "explorer", "investigator", "reviewer", "tester", "validator",
]
FAILURES = []
COUNT = 0


def check(label, condition):
    global COUNT
    COUNT += 1
    if condition:
        print(f"PASS  {label}")
    else:
        FAILURES.append(label)
        print(f"FAIL  {label}")


def read(path):
    return path.read_text(encoding="utf-8")


def frontmatter(text):
    check("файл начинается с frontmatter", text.startswith("---\n"))
    return text.split("---", 2)[1]


def main():
    build = subprocess.run(
        [sys.executable, "-I", str(ROOT / "tools" / "build-team.py"), "--check"],
        cwd=ROOT, capture_output=True, text=True, timeout=30,
    )
    check("генератор --check: сгенерированные файлы актуальны", build.returncode == 0)
    if build.returncode != 0:
        print(build.stdout, build.stderr)

    with tempfile.TemporaryDirectory() as temp_dir:
        temp_root = Path(temp_dir)
        shutil.copytree(TEAM, temp_root, dirs_exist_ok=True)
        temp_build = temp_root / "tools" / "build-team.py"
        temp_build.parent.mkdir(exist_ok=True)
        shutil.copy2(ROOT / "tools" / "build-team.py", temp_build)
        unexpected = [
            "agents/claude/obsolete.md",
            "agents/kimi/obsolete.md",
            "skills/on/obsolete.md",
            "skills/role/obsolete.md",
        ]
        for relative in unexpected:
            (temp_root / relative).write_text("obsolete\n", encoding="utf-8")
        build = subprocess.run(
            [sys.executable, "-I", str(temp_build), "--check"],
            cwd=temp_root, capture_output=True, text=True, timeout=30,
        )
        check("генератор --check: отклоняет неожиданные .md", build.returncode == 1)
        for relative in unexpected:
            check(f"генератор --check: сообщает {relative}", f"UNEXPECTED {relative}" in build.stdout)

    kimi_manifest = json.loads(read(TEAM / "kimi.plugin.json"))
    claude_manifest = json.loads(read(TEAM / ".claude-plugin" / "plugin.json"))
    check("манифест Kimi называется team", kimi_manifest["name"] == "team")
    check("версии манифестов Kimi и Claude совпадают", kimi_manifest["version"] == claude_manifest["version"])
    check("Kimi читает только сгенерированный каталог", kimi_manifest["agents"] == "./agents/kimi/")
    check("Claude перечисляет роли по файлам без подкаталогов в имени", len(claude_manifest.get("agents", [])) == 10)
    check("Kimi не добавляет systemPrompt", "systemPrompt" not in kimi_manifest and "systemPromptPath" not in kimi_manifest)
    check("Kimi не добавляет sessionStart", "sessionStart" not in kimi_manifest)

    expected = {"agent.md", "team-manager.md"} | {f"team-{role}.md" for role in ROLES}
    actual = {path.name for path in AGENTS.glob("*.md")}
    check("ровно менеджер и десять ролей", actual == expected)

    banned = ["${CLAUDE_", "SendMessage", "team-watch", "team-wait", "NotebookEdit", "/Users/", "subagent_type: \"team:"]
    for role in ROLES:
        path = AGENTS / f"team-{role}.md"
        text = read(path)
        meta = frontmatter(text)
        check(f"{role}: имя team-{role}", f"name: team-{role}\n" in meta)
        expected_subagents = {
            "architect": "[team-explorer]",
            "coder": "[team-checker]",
            "investigator": "[team-explorer, team-validator]",
            "reviewer": "[team-reviewer]",
        }.get(role, "[]")
        check(f"{role}: разрешённые вложенные роли {expected_subagents}", f"subagents: {expected_subagents}" in meta)
        if expected_subagents != "[]":
            check(f"{role}: есть Agent для вложенной делегации", "Agent," in meta)
        check(f"{role}: обычная сессия не вызывает автоматически", "в обычной сессии автоматически не вызывать" in meta)
        check(f"{role}: есть Skill для memory-kimi", "Skill" in meta)
        check(f"{role}: проектные инструкции подключены", "${agents_md}" in text)
        check(f"{role}: инструкции плагинов подключены", "${plugin_sections}" in text)
        check(f"{role}: нет Claude-специфичной механики", all(value not in text for value in banned))

    for role in ["architect", "checker", "decider", "explorer", "reviewer"]:
        light_agent = read(AGENTS / f"team-{role}.md")
        check(f"{role}: не разворачивает весь MCP-каталог", '"mcp__*"' not in frontmatter(light_agent))

    manager = read(AGENTS / "team-manager.md")
    manager_meta = frontmatter(manager)
    delegation = manager_meta.split("subagents:", 1)[1]
    listed = [line.strip()[2:] for line in delegation.splitlines() if line.strip().startswith("- ")]
    expected_agents = [f"team-{role}" for role in ROLES]
    check("менеджер: список ровно из team-специалистов", sorted(listed) == sorted(expected_agents))
    check("менеджер: нет встроенных coder/explore/plan", all(name not in listed for name in ["coder", "explore", "plan"]))
    check("менеджер: сохраняет базовые правила Kimi", "${base_prompt}" in manager)
    check("менеджер: использует resume", "`resume`" in manager)
    check("менеджер: ведёт TEAM-LOG", "TEAM-LOG.md" in manager)
    check("менеджер: ведёт DECISIONS", "DECISIONS.md" in manager)
    check("менеджер: ведёт STATE", "STATE.md" in manager)
    check("менеджер: журналы вне рабочего дерева", "вне рабочего дерева" in manager)
    check("менеджер: не вызывается как субагент", "Не использовать как субагента" in manager_meta)

    default_agent = read(AGENTS / "agent.md")
    default_meta = frontmatter(default_agent)
    check("по умолчанию: профиль называется agent", "name: agent\n" in default_meta)
    check("по умолчанию: разрешён override основного агента", "override: true" in default_meta)
    check("по умолчанию: сохранены только team-специалисты", all(f"  - team-{role}\n" in default_meta for role in ROLES))
    check("по умолчанию: нет встроенных coder/explore/plan в списке", all(f"  - {name}\n" not in default_meta for name in ["coder", "explore", "plan"]))
    check("по умолчанию: описан глобальный запуск", "основным агентом по умолчанию" in default_agent)
    check("по умолчанию: не предлагается профильный workspace", "профильный workspace" not in default_agent)
    shared_manager = read(TEAM / "shared" / "manager.md")
    check("простая задача: допускается работа без субагентов", "отвечай сам без субагентов" in shared_manager)
    check("простая задача: не строится цепочка ролей", "если нужен один специалист, не строй цепочку" in shared_manager)
    check("менеджер: нет обязательной делегации", "Обязательной делегации нет" in shared_manager)
    check("менеджер: работает с общей информацией", "отвечать на общие вопросы" in shared_manager)
    check("менеджер: выполняет минимальный поиск", "минимальный поиск по файлам и истории" in shared_manager)
    check("менеджер: выполняет собственный анализ", "небольшой самостоятельный анализ" in shared_manager)
    check("менеджер: делегирует по пользе", "Делегируй по пользе, а не по должности" in shared_manager)
    check("менеджер: один владелец записи в дереве", "только один активный владелец записи кода" in shared_manager)
    check("менеджер: второй кодер в том же дереве запрещён", "Не запускай второго кодера в том же дереве" in shared_manager)
    shared_coder = read(TEAM / "shared" / "roles" / "coder.md")
    check("кодер: не работает параллельно с другим исполнителем", "Если код уже правит другой исполнитель" in shared_coder)
    for role in ["architect", "coder", "investigator", "reviewer"]:
        shared_role = read(TEAM / "shared" / "roles" / f"{role}.md")
        check(f"{role}: правила вложенной делегации в общем ядре", "## Вложенная делегация" in shared_role)
        kimi_role = read(AGENTS / f"team-{role}.md")
        claude_role = read(TEAM / "agents" / "claude" / f"{role}.md")
        check(f"{role}: одинаковые вложенные правила у Kimi и Claude", "## Вложенная делегация" in kimi_role and "## Вложенная делегация" in claude_role)

    claude_agents = TEAM / "agents" / "claude"
    expected_claude = {f"{role}.md" for role in ROLES}
    actual_claude = {path.name for path in claude_agents.glob("*.md")}
    check("Claude: ровно десять ролей из shared-ядра", actual_claude == expected_claude)
    expected_manifest_paths = [f"./agents/claude/{role}.md" for role in ROLES]
    check("Claude: манифест содержит точные пути ролей", sorted(claude_manifest["agents"]) == sorted(expected_manifest_paths))
    for role in ROLES:
        text = read(claude_agents / f"{role}.md")
        meta = frontmatter(text)
        check(f"Claude {role}: имя без префикса", f"name: {role}\n" in meta)
        check(f"Claude {role}: описание содержит /team:on", "/team:on" in meta)
        check(f"Claude {role}: подключает role-common", 'skills: ["team:role-common"]' in meta)
        check(f"Claude {role}: есть общая отчётность", "## Общий отчёт" in text)
        check(f"Claude {role}: есть фоновая механика Claude", "## Фоновая работа в Claude Code" in text)
        check(f"Claude {role}: нет неподставленных маркеров", "{{" not in text and "}}" not in text)
        if role in ["analyst", "architect", "checker", "decider", "explorer", "reviewer"]:
            check(f"Claude {role}: запрещены Edit/Write/NotebookEdit", "disallowedTools: [Edit, Write, NotebookEdit]" in meta)
        elif role in ["investigator", "validator"]:
            check(f"Claude {role}: запрещены Edit/NotebookEdit", "disallowedTools: [Edit, NotebookEdit]" in meta)
        else:
            check(f"Claude {role}: нет disallowedTools", "disallowedTools:" not in meta)

    claude_on = read(TEAM / "skills" / "on" / "SKILL.md")
    check("Claude on: использует общее ядро менеджера", "Обязательной делегации нет" in claude_on)
    check("оба менеджера: один владелец записи", "только один активный владелец записи кода" in manager and "только один активный владелец записи кода" in claude_on)
    check("Claude on: содержит team-идентификаторы", "`team:reviewer`" in claude_on and "`team:explorer`" in claude_on)
    check("Claude on: использует SendMessage", "SendMessage" in claude_on)
    check("Claude on: использует Claude plugin data", "${CLAUDE_PLUGIN_DATA}" in claude_on)
    check("Claude on: ведёт TEAM-LOG", "TEAM-LOG.md" in claude_on)
    check("Claude on: ведёт DECISIONS", "DECISIONS.md" in claude_on)
    check("Claude on: ведёт STATE", "STATE.md" in claude_on)
    check("Claude on: не использует Kimi resume", "Agent(resume=" not in claude_on)
    claude_role = read(TEAM / "skills" / "role" / "SKILL.md")
    check("Claude role: делегация необязательна", "Делегация необязательна" in claude_role)
    check("Claude role: reviewer допускается как чек-лист", "reviewer" in claude_role)
    check("Claude role: читает сгенерированных агентов", "${CLAUDE_PLUGIN_ROOT}/agents/$ARGUMENTS.md" in claude_role)

    print(f"ИТОГ: {COUNT - len(FAILURES)} PASS, {len(FAILURES)} FAIL")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    sys.exit(main())
