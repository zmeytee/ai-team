#!/usr/bin/env python3
"""Собирает профили Kimi, Claude и Pi из общего ядра team и хост-адаптеров."""
import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEAM = ROOT
SHARED = TEAM / "shared"
ADAPTER = TEAM / "adapters" / "kimi"
CLAUDE_ADAPTER = TEAM / "adapters" / "claude"
OUTPUT = TEAM / "agents" / "kimi"
CLAUDE_AGENTS_OUTPUT = TEAM / "agents" / "claude"
CLAUDE_ON_OUTPUT = TEAM / "skills" / "on" / "SKILL.md"
CLAUDE_ROLE_OUTPUT = TEAM / "skills" / "role" / "SKILL.md"
PI_ADAPTER = TEAM / "adapters" / "pi"
PI_OUTPUT = TEAM / "agents" / "pi"
TOKEN = re.compile(r"\{\{[A-Z_]+\}\}")


def read(path):
    return path.read_text(encoding="utf-8").strip() + "\n"


def render(template, core, report, runtime):
    text = template.replace("{{CORE}}", core.rstrip())
    text = text.replace("{{REPORT}}", report.rstrip())
    text = text.replace("{{RUNTIME}}", runtime.rstrip())
    unresolved = TOKEN.findall(text)
    if unresolved:
        raise ValueError("неподставленные маркеры: " + ", ".join(sorted(set(unresolved))))
    return text.rstrip() + "\n"


def default_manager(manager):
    replacements = [
        ("name: team-manager\n", "name: agent\noverride: true\n"),
        (
            "Запускать только явно при создании сессии: kimi --agent team-manager. Не использовать как субагента и не выбирать автоматически в обычной сессии.",
            "Включён пользователем как основной агент по умолчанию для новых сессий Kimi Code и Desktop. Не использовать как субагента.",
        ),
        (
            "Пользователь сознательно запустил эту сессию через `kimi --agent team-manager`. Это отдельный профиль, а не постоянная замена обычного Kimi. В новой сессии без `--agent team-manager` снова действует стандартный основной агент.",
            "Пользователь включил team-manager основным агентом по умолчанию. Каждая новая сессия в любом проекте и в Desktop использует эту команду. Чтобы вернуть встроенного основного агента, нужно отключить пользовательский `agent.md` с `override: true`; уже созданные сессии это не меняет.",
        ),
    ]
    for old, new in replacements:
        if manager.count(old) != 1:
            raise ValueError(f"строка для глобального профиля не найдена ровно один раз: {old}")
        manager = manager.replace(old, new, 1)
    return manager


def expected_files():
    report = read(SHARED / "report.md")
    runtime = read(ADAPTER / "runtime.md")
    result = {}
    for adapter_path in sorted((ADAPTER / "roles").glob("*.md")):
        core = read(SHARED / "roles" / adapter_path.name)
        template = read(adapter_path)
        result[OUTPUT / ("team-" + adapter_path.name)] = render(template, core, report, runtime)
    manager_template = read(ADAPTER / "manager.md")
    manager_core = read(SHARED / "manager.md")
    result[OUTPUT / "team-manager.md"] = render(manager_template, manager_core, report, runtime)
    result[OUTPUT / "agent.md"] = default_manager(result[OUTPUT / "team-manager.md"])

    claude_runtime = read(CLAUDE_ADAPTER / "runtime.md")
    for adapter_path in sorted((CLAUDE_ADAPTER / "roles").glob("*.md")):
        core = read(SHARED / "roles" / adapter_path.name)
        template = read(adapter_path)
        result[CLAUDE_AGENTS_OUTPUT / adapter_path.name] = render(template, core, report, claude_runtime)
    result[CLAUDE_ON_OUTPUT] = render(
        read(CLAUDE_ADAPTER / "manager.md"), manager_core, report, claude_runtime,
    )
    result[CLAUDE_ROLE_OUTPUT] = read(CLAUDE_ADAPTER / "role-skill.md")

    pi_runtime = read(PI_ADAPTER / "runtime.md")
    for adapter_path in sorted((PI_ADAPTER / "roles").glob("*.md")):
        core = read(SHARED / "roles" / adapter_path.name)
        template = read(adapter_path)
        result[PI_OUTPUT / ("team-" + adapter_path.name)] = render(template, core, report, pi_runtime)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="не писать файлы; вернуть 1 при расхождении")
    args = parser.parse_args()
    try:
        expected = expected_files()
    except (OSError, ValueError) as error:
        print(f"build-team-kimi: {error}", file=sys.stderr)
        return 2
    changed = [path for path, text in expected.items() if not path.exists() or read(path) != text]
    if args.check:
        generated_dirs = {path.parent for path in expected}
        unexpected = [
            path
            for directory in sorted(generated_dirs)
            for path in sorted(directory.glob("*.md"))
            if path not in expected
        ]
        for path in changed:
            print(f"OUTDATED {path.relative_to(ROOT)}")
        for path in unexpected:
            print(f"UNEXPECTED {path.relative_to(ROOT)}")
        if changed or unexpected:
            return 1
        print(f"team: актуально, файлов: {len(expected)}")
        return 0
    for path in changed:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(expected[path], encoding="utf-8")
        print(f"GENERATED {path.relative_to(ROOT)}")
    print(f"team: актуально, файлов: {len(expected)}, обновлено: {len(changed)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
