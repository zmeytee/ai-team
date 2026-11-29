#!/usr/bin/env python3
"""Подключает агенты team к Kimi и управляет менеджером по умолчанию для новых сессий."""
import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GENERATED = ROOT / "agents" / "kimi"
OLD_GENERATED = ROOT / "plugins" / "team" / "kimi" / "agents"
KIMI_HOME = Path(os.environ.get("KIMI_CODE_HOME") or "~/.kimi-code").expanduser()
AGENTS_HOME = KIMI_HOME / "agents"


def ensure_link(source, destination, check):
    if destination.is_symlink():
        current = destination.readlink()
        if current == source:
            return "ok" if check else "unchanged"
        if current.parent == OLD_GENERATED and current.name == source.name:
            if check:
                return "outdated"
            destination.unlink()
        else:
            raise ValueError(f"другая ссылка уже существует: {destination}")
    if destination.exists():
        raise ValueError(f"файл уже существует и не будет перезаписан: {destination}")
    if check:
        return "missing"
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.symlink_to(source)
    return "created"


def disable_default(check):
    source = (GENERATED / "agent.md").resolve()
    destination = AGENTS_HOME / "agent.md"
    if destination.is_symlink():
        if destination.readlink() not in [source, OLD_GENERATED / "agent.md"]:
            raise ValueError(f"другая ссылка уже существует и не будет удалена: {destination}")
        if check:
            return False
        destination.unlink()
        print(f"REMOVED {destination}")
        return False
    if destination.exists():
        raise ValueError(f"файл уже существует и не будет удалён: {destination}")
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="только проверить установку")
    parser.add_argument("--disable-default", action="store_true", help="вернуть встроенного основного агента для новых сессий")
    args = parser.parse_args()
    try:
        if args.disable_default:
            already_disabled = disable_default(args.check)
            if args.check and not already_disabled:
                print(f"OVERRIDE PRESENT {AGENTS_HOME / 'agent.md'}")
                return 1
            print("Менеджер по умолчанию отключён; роли team-* оставлены для явного запуска")
            return 0
        missing = False
        for source in sorted(GENERATED.glob("*.md")):
            if not source.is_file():
                raise ValueError(f"нет сгенерированного файла: {source}; сначала запустите tools/build-team.py")
            destination = AGENTS_HOME / source.name
            state = ensure_link(source.resolve(), destination, args.check)
            if state in ["missing", "outdated"]:
                missing = True
                print(f"{state.upper()} {destination}")
            elif state == "created":
                print(f"LINK {destination} -> {source}")
            elif state == "updated":
                print(f"UPDATED {destination} -> {source}")
        if missing:
            return 1
    except (OSError, ValueError) as error:
        print(f"install-team-kimi: {error}", file=sys.stderr)
        return 2
    print("team-manager включён по умолчанию для новых сессий Kimi Code и Desktop")
    print("Вернуть встроенного основного агента: python3 -I tools/install-team-kimi.py --disable-default")
    return 0


if __name__ == "__main__":
    sys.exit(main())
