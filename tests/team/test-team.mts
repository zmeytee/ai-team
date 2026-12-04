import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TEAM = resolve(ROOT);
const AGENTS = resolve(TEAM, "agents/kimi");
const ROLES = ["analyst", "architect", "checker", "coder", "decider", "explorer", "investigator", "reviewer", "tester", "validator"];
const read = (path: string) => readFileSync(path, "utf8");

function check(label: string, condition: unknown): void {
  assert.ok(condition, label);
}

function frontmatter(text: string): string {
  check("файл начинается с frontmatter", text.startsWith("---\n"));
  return text.split("---", 2)[1];
}

test("generator and both host layouts are current", () => {
  const result = spawnSync(process.execPath, [resolve(ROOT, "tools/build-team.mts"), "--check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  check("генератор --check: сгенерированные файлы актуальны", result.status === 0);
});

test("generator reports stale and unexpected generated markdown", (t) => {
  const temp = spawnSync("mktemp", ["-d"], { encoding: "utf8" }).stdout.trim();
  t.after(() => { spawnSync("rm", ["-rf", temp]); });
  const tempTeam = temp;
  const tempBuild = resolve(temp, "tools/build-team.mts");
  mkdirSync(resolve(temp, "tools"), { recursive: true });
  cpSync(TEAM, tempTeam, { recursive: true });
  cpSync(resolve(ROOT, "tools/build-team.mts"), tempBuild);
  const unexpected = [
    "agents/claude/obsolete.md",
    "agents/kimi/obsolete.md",
    "skills/on/obsolete.md",
    "skills/role/obsolete.md",
  ];
  for (const relative of unexpected) writeFileSync(resolve(temp, relative), "obsolete\n");
  const stale = "agents/kimi/team-manager.md";
  writeFileSync(resolve(temp, stale), "stale\n");
  const result = spawnSync(process.execPath, [tempBuild, "--check"], { cwd: temp, encoding: "utf8" });
  check("генератор --check: отклоняет устаревшие и неожиданные .md", result.status === 1);
  check("генератор --check: называет устаревший путь", result.stdout.includes(`OUTDATED ${stale}`));
  for (const relative of unexpected) check(`генератор --check: сообщает ${relative}`, result.stdout.includes(`UNEXPECTED ${relative}`));
});

test("manifests and generated agent sets are correct", () => {
  const kimiManifest: { name: string; version: string; agents: string } = JSON.parse(read(resolve(TEAM, "kimi.plugin.json")));
  const claudeManifest: { version: string; agents: string[] } = JSON.parse(read(resolve(TEAM, ".claude-plugin/plugin.json")));
  check("манифест Kimi называется team", kimiManifest.name === "team");
  check("версии манифестов Kimi и Claude совпадают", kimiManifest.version === claudeManifest.version);
  check("Kimi читает только сгенерированный каталог", kimiManifest.agents === "./agents/kimi/");
  check("Claude перечисляет роли по файлам без подкаталогов в имени", claudeManifest.agents.length === ROLES.length);
  check("Kimi не добавляет systemPrompt", !("systemPrompt" in kimiManifest) && !("systemPromptPath" in kimiManifest));
  check("Kimi не добавляет sessionStart", !("sessionStart" in kimiManifest));

  const expected = new Set(["agent.md", "team-manager.md", ...ROLES.map(role => "team-" + role + ".md")]);
  const actual = new Set(readdirSync(AGENTS).filter(name => name.endsWith(".md")));
  check("ровно менеджер и десять ролей", actual.size === expected.size && [...expected].every(name => actual.has(name)));

  const banned = ["${CLAUDE_", "SendMessage", "team-watch", "team-wait", "NotebookEdit", "/Users/", "subagent_type: \"team:"];
  for (const role of ROLES) {
    const path = resolve(AGENTS, `team-${role}.md`);
    const text = read(path);
    const meta = frontmatter(text);
    check(`${role}: имя team-${role}`, meta.includes(`name: team-${role}\n`));
    const nested: Partial<Record<string, string>> = {
      architect: "[team-explorer]",
      coder: "[team-checker]",
      investigator: "[team-explorer, team-validator]",
      reviewer: "[team-reviewer]",
    };
    const expectedSubagents = nested[role] || "[]";
    check(`${role}: разрешённые вложенные роли ${expectedSubagents}`, meta.includes(`subagents: ${expectedSubagents}`));
    if (expectedSubagents !== "[]") check(`${role}: есть Agent для вложенной делегации`, meta.includes("Agent,"));
    check(`${role}: обычная сессия не вызывает автоматически`, meta.includes("в обычной сессии автоматически не вызывать"));
    check(`${role}: есть Skill для memory-kimi`, meta.includes("Skill"));
    check(`${role}: проектные инструкции подключены`, text.includes("${agents_md}"));
    check(`${role}: инструкции плагинов подключены`, text.includes("${plugin_sections}"));
    check(`${role}: нет Claude-специфичной механики`, banned.every(value => !text.includes(value)));
  }

  for (const role of ["architect", "checker", "decider", "explorer", "reviewer"]) {
    const agent = read(resolve(AGENTS, `team-${role}.md`));
    check(`${role}: не разворачивает весь MCP-каталог`, !frontmatter(agent).includes('"mcp__*"'));
  }

  const manager = read(resolve(AGENTS, "team-manager.md"));
  const managerMeta = frontmatter(manager);
  const delegation = managerMeta.split("subagents:")[1];
  const listed = delegation.split("\n").filter(line => line.trim().startsWith("- ")).map(line => line.trim().slice(2));
  const expectedAgents = ROLES.map(role => `team-${role}`);
  check("менеджер: список ровно из team-специалистов", listed.slice().sort().join(",") === expectedAgents.slice().sort().join(","));
  check("менеджер: нет встроенных coder/explore/plan", ["coder", "explore", "plan"].every(name => !listed.includes(name)));
  check("менеджер: сохраняет базовые правила Kimi", manager.includes("${base_prompt}"));
  check("менеджер: использует resume", manager.includes("`resume`"));
  check("менеджер: ведёт TEAM-LOG", manager.includes("TEAM-LOG.md"));
  check("менеджер: ведёт DECISIONS", manager.includes("DECISIONS.md"));
  check("менеджер: ведёт STATE", manager.includes("STATE.md"));
  check("менеджер: журналы вне рабочего дерева", manager.includes("вне рабочего дерева"));
  check("менеджер: не вызывается как субагент", managerMeta.includes("Не использовать как субагента"));

  const defaultAgent = read(resolve(AGENTS, "agent.md"));
  const defaultMeta = frontmatter(defaultAgent);
  check("по умолчанию: профиль называется agent", defaultMeta.includes("name: agent\n"));
  check("по умолчанию: разрешён override основного агента", defaultMeta.includes("override: true"));
  check("по умолчанию: сохранены только team-специалисты", ROLES.every(role => defaultMeta.includes(`  - team-${role}\n`)));
  check("по умолчанию: нет встроенных coder/explore/plan", ["coder", "explore", "plan"].every(name => !defaultMeta.includes(`  - ${name}\n`)));
  check("по умолчанию: описан глобальный запуск", defaultAgent.includes("основным агентом по умолчанию"));
  check("по умолчанию: не предлагается профильный workspace", !defaultAgent.includes("профильный workspace"));

  const sharedManager = read(resolve(TEAM, "shared/manager.md"));
  const piManager = read(resolve(TEAM, "adapters/pi/manager.md"));
  check("простая задача: допускается работа без субагентов", sharedManager.includes("отвечай сам без субагентов"));
  check("простая задача: не строится цепочка ролей", sharedManager.includes("если нужен один специалист, не строй цепочку"));
  check("менеджер: обязательная делегация реализации и исследования", sharedManager.includes("Для проектной реализации и поиска причины делегация обязательна"));
  check("менеджер: работает с общей информацией", sharedManager.includes("отвечать на общие вопросы"));
  check("менеджер: выполняет минимальный поиск", sharedManager.includes("минимальный поиск по файлам и истории"));
  const explorerRules = [
    "работа `team-explorer`: поручай её сразу, не начиная поиск сам. Сам закрывай только вопрос, которому хватает одного-двух вызовов",
    "открывать файлы и небольшой дифф, названные в задании",
    "не больше двух вызовов (любых: `rg`, `git`, чтение файла; служебные — дата, создание каталога, запись журнала — не в счёт)",
    "третий вызов по тому же вопросу без `team-explorer` не делай — остановись и поручи вопрос ему целиком",
    "не выходя за те же два вызова",
    "вопросам о коде и истории названного выше вида: их менеджер не выполняет сам",
  ];
  const piExplorerRules = [
    "отдавай `team-explorer` сразу",
    "Сам отвечай, только если хватает двух вызовов (любых `bash` и `read`: `rg`, `git`, чтение файла; служебные — дата, создание каталога, запись журнала — не в счёт)",
    "третий вызов по тому же вопросу без `team-explorer` не делай — поручи вопрос ему целиком",
    "это не вопрос вида «где реализовано» и хватает одного-двух вызовов) и включи их в задание; иначе поручай поиск `team-explorer`",
  ];
  check("менеджер: вопрос о коде и истории поручается разведчику сразу, третий свой вызов по нему запрещён", explorerRules.every(rule => sharedManager.includes(rule)) && piExplorerRules.every(rule => piManager.includes(rule)));
  check("менеджер: выполняет собственный анализ", sharedManager.includes("небольшой самостоятельный анализ"));
  check("менеджер: делегирует по пользе", sharedManager.includes("Делегируй по пользе, а не по должности"));
  check("менеджер: один владелец записи в дереве", sharedManager.includes("только один активный владелец записи кода"));
  check("менеджер: второй кодер в том же дереве запрещён", sharedManager.includes("Не запускай второго кодера в том же дереве"));

  const sharedCoder = read(resolve(TEAM, "shared/roles/coder.md"));
  check("кодер: не работает параллельно с другим исполнителем", sharedCoder.includes("Если код уже правит другой исполнитель"));
  assert.doesNotMatch(sharedCoder, /параллельно другой исполнитель может работать рядом/, "кодер противоречит правилу одного писателя");
  for (const role of ["architect", "coder", "investigator", "reviewer"]) {
    const sharedRole = read(resolve(TEAM, "shared/roles", `${role}.md`));
    check(`${role}: правила вложенной делегации в общем ядре`, sharedRole.includes("## Вложенная делегация"));
    const kimiRole = read(resolve(AGENTS, `team-${role}.md`));
    const claudeRole = read(resolve(TEAM, "agents/claude", `${role}.md`));
    check(`${role}: одинаковые вложенные правила у Kimi и Claude`, kimiRole.includes("## Вложенная делегация") && claudeRole.includes("## Вложенная делегация"));
  }

  const claudeAgents = resolve(TEAM, "agents/claude");
  const expectedClaude = new Set(ROLES.map(role => role + ".md"));
  const actualClaude = new Set(readdirSync(claudeAgents).filter(name => name.endsWith(".md")));
  check("Claude: ровно десять ролей из shared-ядра", actualClaude.size === expectedClaude.size && [...expectedClaude].every(name => actualClaude.has(name)));
  const expectedManifestPaths = ROLES.map(role => `./agents/claude/${role}.md`);
  check("Claude: манифест содержит точные пути ролей", claudeManifest.agents.slice().sort().join(",") === expectedManifestPaths.slice().sort().join(","));
  for (const role of ROLES) {
    const text = read(resolve(claudeAgents, `${role}.md`));
    const meta = frontmatter(text);
    check(`Claude ${role}: имя без префикса`, meta.includes(`name: ${role}\n`));
    check(`Claude ${role}: описание содержит /team:on`, meta.includes("/team:on"));
    check(`Claude ${role}: подключает role-common`, meta.includes('skills: ["team:role-common"]'));
    check(`Claude ${role}: есть общая отчётность`, text.includes("## Общий отчёт"));
    check(`Claude ${role}: есть фоновая механика Claude`, text.includes("## Фоновая работа в Claude Code"));
    check(`Claude ${role}: нет неподставленных маркеров`, !text.includes("{{") && !text.includes("}}"));
    if (["analyst", "architect", "checker", "decider", "explorer", "reviewer"].includes(role)) {
      check(`Claude ${role}: запрещены Edit/Write/NotebookEdit`, meta.includes("disallowedTools: [Edit, Write, NotebookEdit]"));
    } else if (["investigator", "validator"].includes(role)) {
      check(`Claude ${role}: запрещены Edit/NotebookEdit`, meta.includes("disallowedTools: [Edit, NotebookEdit]"));
    } else {
      check(`Claude ${role}: нет disallowedTools`, !meta.includes("disallowedTools:"));
    }
  }

  const claudeOn = read(resolve(TEAM, "skills/on/SKILL.md"));
  check("Claude on: использует общее ядро менеджера", claudeOn.includes("Для проектной реализации и поиска причины делегация обязательна"));
  check("оба менеджера: один владелец записи", manager.includes("только один активный владелец записи кода") && claudeOn.includes("только один активный владелец записи кода"));
  assert.doesNotMatch(claudeOn, /параллельные — только на непересекающихся файлах/, "Claude не должен разрешать двух кодеров в одном дереве");
  check("Claude on: содержит team-идентификаторы", claudeOn.includes("`team:reviewer`") && claudeOn.includes("`team:explorer`"));
  check("Claude on: использует SendMessage", claudeOn.includes("SendMessage"));
  check("Claude on: использует Claude plugin data", claudeOn.includes("${CLAUDE_PLUGIN_DATA}"));
  check("Claude on: ведёт TEAM-LOG", claudeOn.includes("TEAM-LOG.md"));
  check("Claude on: ведёт DECISIONS", claudeOn.includes("DECISIONS.md"));
  check("Claude on: ведёт STATE", claudeOn.includes("STATE.md"));
  check("Claude on: не использует Kimi resume", !claudeOn.includes("Agent(resume="));
  const claudeRole = read(resolve(TEAM, "skills/role/SKILL.md"));
  check("Claude role: делегация необязательна", claudeRole.includes("Делегация необязательна"));
  check("Claude role: reviewer допускается как чек-лист", claudeRole.includes("reviewer"));
  check("Claude role: читает сгенерированных агентов", claudeRole.includes("${CLAUDE_PLUGIN_ROOT}/agents/$ARGUMENTS.md"));
});
