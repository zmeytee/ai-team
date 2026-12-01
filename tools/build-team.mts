#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHARED = resolve(ROOT, "shared");
const ADAPTER = resolve(ROOT, "adapters/kimi");
const CLAUDE_ADAPTER = resolve(ROOT, "adapters/claude");
const OUTPUT = resolve(ROOT, "agents/kimi");
const CLAUDE_AGENTS_OUTPUT = resolve(ROOT, "agents/claude");
const CLAUDE_ON_OUTPUT = resolve(ROOT, "skills/on/SKILL.md");
const CLAUDE_ROLE_OUTPUT = resolve(ROOT, "skills/role/SKILL.md");
const PI_ADAPTER = resolve(ROOT, "adapters/pi");
const PI_OUTPUT = resolve(ROOT, "agents/pi");
const TOKEN = /\{\{[A-Z_]+\}\}/g;

function read(path: string): string {
  return readFileSync(path, "utf8").trim() + "\n";
}

export function render(template: string, core: string, report: string, runtime: string): string {
  let text = template.replace("{{CORE}}", core.trim());
  text = text.replace("{{REPORT}}", report.trim());
  text = text.replace("{{RUNTIME}}", runtime.trim());
  const unresolved = text.match(TOKEN);
  if (unresolved) throw new Error(`неподставленные маркеры: ${[...new Set(unresolved)].sort().join(", ")}`);
  return text.trim() + "\n";
}

function countOccurrences(text: string, value: string): number {
  let count = 0;
  let offset = 0;
  while (text.indexOf(value, offset) !== -1) {
    count += 1;
    offset = text.indexOf(value, offset) + value.length;
  }
  return count;
}

export function defaultManager(source: string): string {
  let manager = source;
  const replacements = [
    ["name: team-manager\n", "name: agent\noverride: true\n"],
    [
      "Запускать только явно при создании сессии: kimi --agent team-manager. Не использовать как субагента и не выбирать автоматически в обычной сессии.",
      "Включён пользователем как основной агент по умолчанию для новых сессий Kimi Code и Desktop. Не использовать как субагента.",
    ],
    [
      "Пользователь сознательно запустил эту сессию через `kimi --agent team-manager`. Это отдельный профиль, а не постоянная замена обычного Kimi. В новой сессии без `--agent team-manager` снова действует стандартный основной агент.",
      "Пользователь включил team-manager основным агентом по умолчанию. Каждая новая сессия в любом проекте и в Desktop использует эту команду. Чтобы вернуть встроенного основного агента, нужно отключить пользовательский `agent.md` с `override: true`; уже созданные сессии это не меняет.",
    ],
  ];
  for (const [oldText, newText] of replacements) {
    if (countOccurrences(manager, oldText) !== 1) {
      throw new Error(`строка для глобального профиля не найдена ровно один раз: ${oldText}`);
    }
    manager = manager.replace(oldText, newText);
  }
  return manager;
}

export function expectedFiles() {
  const report = read(resolve(SHARED, "report.md"));
  const runtime = read(resolve(ADAPTER, "runtime.md"));
  const result = new Map<string, string>();
  for (const name of readdirSync(resolve(ADAPTER, "roles")).filter(name => name.endsWith(".md")).sort()) {
    const core = read(resolve(SHARED, "roles", name));
    const template = read(resolve(ADAPTER, "roles", name));
    result.set(resolve(OUTPUT, `team-${name}`), render(template, core, report, runtime));
  }
  const managerTemplate = read(resolve(ADAPTER, "manager.md"));
  const managerCore = read(resolve(SHARED, "manager.md"));
  const manager = render(managerTemplate, managerCore, report, runtime);
  result.set(resolve(OUTPUT, "team-manager.md"), manager);
  result.set(resolve(OUTPUT, "agent.md"), defaultManager(manager));

  const claudeRuntime = read(resolve(CLAUDE_ADAPTER, "runtime.md"));
  for (const name of readdirSync(resolve(CLAUDE_ADAPTER, "roles")).filter(name => name.endsWith(".md")).sort()) {
    const core = read(resolve(SHARED, "roles", name));
    const template = read(resolve(CLAUDE_ADAPTER, "roles", name));
    result.set(resolve(CLAUDE_AGENTS_OUTPUT, name), render(template, core, report, claudeRuntime));
  }
  result.set(CLAUDE_ON_OUTPUT, render(read(resolve(CLAUDE_ADAPTER, "manager.md")), managerCore, report, claudeRuntime));
  result.set(CLAUDE_ROLE_OUTPUT, read(resolve(CLAUDE_ADAPTER, "role-skill.md")));

  const piRuntime = read(resolve(PI_ADAPTER, "runtime.md"));
  for (const name of readdirSync(resolve(PI_ADAPTER, "roles")).filter(name => name.endsWith(".md")).sort()) {
    const core = read(resolve(SHARED, "roles", name));
    const template = read(resolve(PI_ADAPTER, "roles", name));
    result.set(resolve(PI_OUTPUT, `team-${name}`), render(template, core, report, piRuntime));
  }
  return result;
}

export function main() {
  const check = process.argv.includes("--check");
  let expected;
  try {
    expected = expectedFiles();
  } catch (error) {
    console.error(`build-team-kimi: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  const changed = [...expected].filter(([path, text]) => !existsSync(path) || read(path) !== text);
  if (check) {
    const generatedDirs = new Set([...expected.keys()].map(path => dirname(path)));
    const unexpected = [...generatedDirs].sort().flatMap(directory =>
      readdirSync(directory)
        .filter(name => name.endsWith(".md"))
        .map(name => resolve(directory, name))
        .filter(path => !expected.has(path)),
    );
    for (const [path] of changed) console.log(`OUTDATED ${relative(ROOT, path)}`);
    for (const path of unexpected) console.log(`UNEXPECTED ${relative(ROOT, path)}`);
    if (changed.length || unexpected.length) return 1;
    console.log(`team: актуально, файлов: ${expected.size}`);
    return 0;
  }
  for (const [path, text] of changed) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, "utf8");
    console.log(`GENERATED ${relative(ROOT, path)}`);
  }
  console.log(`team: актуально, файлов: ${expected.size}, обновлено: ${changed.length}`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
