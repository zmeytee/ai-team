#!/usr/bin/env python3
import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ROLES = [
    "analyst", "architect", "checker", "coder", "decider",
    "explorer", "investigator", "reviewer", "tester", "validator",
]
READ_ONLY = {"analyst", "architect", "checker", "decider", "explorer", "investigator", "reviewer", "validator"}
NESTED = {
    "architect": "team-explorer",
    "coder": "team-checker",
    "investigator": "team-explorer, team-validator",
    "reviewer": "team-reviewer",
}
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


def main():
    manifest_path = ROOT / "package.json"
    check("Pi: package.json существует", manifest_path.exists())
    manifest = json.loads(read(manifest_path)) if manifest_path.exists() else {}
    check("Pi: пакет называется ai-team", manifest.get("name") == "ai-team")
    check("Pi: подключён manager extension", manifest.get("pi", {}).get("extensions") == ["./adapters/pi/extension.mjs"])
    check("Pi: подключены team-роли", manifest.get("pi-subagents", {}).get("agents") == ["./agents/pi"])
    check("Pi: runtime pi-subagents является зависимостью", "pi-subagents" in manifest.get("dependencies", {}))
    claude_manifest = json.loads(read(ROOT / ".claude-plugin" / "plugin.json"))
    kimi_manifest = json.loads(read(ROOT / "kimi.plugin.json"))
    check("Pi: версии всех манифестов совпадают", manifest.get("version") == claude_manifest.get("version") == kimi_manifest.get("version"))

    spec = importlib.util.spec_from_file_location("build_team", ROOT / "tools" / "build-team.py")
    build = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(build)
    expected = build.expected_files()

    for role in ROLES:
        path = ROOT / "agents" / "pi" / f"team-{role}.md"
        check(f"{role}: профиль генерируется", path in expected)
        text = expected.get(path, "")
        check(f"{role}: имя team-{role}", f"name: team-{role}\n" in text)
        check(f"{role}: рекламируется менеджеру", "advertise: true" in text)
        check(f"{role}: получает инструкции проекта", "inheritProjectContext: true" in text)
        check(f"{role}: получает глобальный контекст", "inheritGlobalContext: true" in text)
        check(f"{role}: получает skills", "inheritSkills: true" in text)
        check(f"{role}: изолированный fresh-контекст", "defaultContext: fresh" in text)
        check(f"{role}: replace prompt", "systemPromptMode: replace" in text)
        check(f"{role}: фоновый запуск по умолчанию", "async: true" in text)
        expected_body = build.render(
            "{{CORE}}",
            read(ROOT / "shared" / "roles" / f"{role}.md"),
            read(ROOT / "shared" / "report.md"),
            read(ROOT / "adapters" / "pi" / "runtime.md"),
        )
        check(f"{role}: общий текст роли включён после render", expected_body.strip() in text)
        check(f"{role}: общий отчёт включён", read(ROOT / "shared" / "report.md").strip() in text)
        check(f"{role}: Pi runtime включён", "Фоновая работа в Pi" in text)
        check(f"{role}: нет маркеров", "{{" not in text and "}}" not in text)
        check(f"{role}: нет механики других хостов", all(value not in text for value in ["Kimi", "Claude", "SendMessage", "${CLAUDE_"]))
        if role in READ_ONLY:
            check(f"{role}: edit/write закрыты", "excludeTools: edit, write" in text)
        if role in NESTED:
            check(f"{role}: разрешена вложенная делегация", "allowNestedSubagents: true" in text)
            check(f"{role}: вложенные роли {NESTED[role]}", f"allowedAgents: {NESTED[role]}" in text)
            check(f"{role}: разрешён один вложенный уровень", "maxSubagentDepth: 2" in text)
        else:
            check(f"{role}: нет разрешения вложенной делегации", "allowNestedSubagents: true" not in text)

    manager = ROOT / "adapters" / "pi" / "manager.md"
    check("Pi: manager adapter существует", manager.exists())
    manager_text = read(manager) if manager.exists() else ""
    check("Pi: manager содержит subagent", "subagent" in manager_text)
    check("Pi: manager знает loader", "subagents_enable" in manager_text)
    check("Pi: manager знает resume", "resume" in manager_text)
    check("Pi: журналы вне проекта", "~/.pi/agent/team/tasks/" in manager_text)

    extension = ROOT / "adapters" / "pi" / "extension.mjs"
    check("Pi: manager extension существует", extension.exists())
    extension_text = read(extension) if extension.exists() else ""
    check("Pi: extension использует structured sections", "systemPromptOptions.sections" in extension_text)
    check("Pi: extension не внедряет manager в дочерние сессии", "PI_SUBAGENT_CHILD" in extension_text)
    check("Pi: есть team:on/off/status", all(f'"{command}"' in extension_text for command in ["team:on", "team:off", "team:status"]))

    print(f"ИТОГ: {COUNT - len(FAILURES)} PASS, {len(FAILURES)} FAIL")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    sys.exit(main())
