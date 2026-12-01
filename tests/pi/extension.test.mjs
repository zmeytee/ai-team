import assert from "node:assert/strict";
import test from "node:test";

const extensionPath = new URL("../../adapters/pi/extension.mjs", import.meta.url);

async function load() {
  const { default: register } = await import(extensionPath);
  const handlers = new Map();
  const commands = new Map();
  const notifications = [];
  const pi = {
    on(name, handler) {
      handlers.set(name, handler);
    },
    registerCommand(name, definition) {
      commands.set(name, definition);
    },
  };
  const ctx = {
    ui: {
      notify(message, level) {
        notifications.push({ message, level });
      },
    },
  };
  register(pi);
  return { handlers, commands, notifications, ctx };
}

function event() {
  return {
    systemPromptOptions: {
      sections: { existing: "keep me" },
    },
  };
}

test("загруженный плагин внедряет менеджера в каждый ход родителя без замены system prompt", async () => {
  const { handlers } = await load();
  const current = event();
  const result = await handlers.get("before_agent_start")(current, {});
  const sections = current.systemPromptOptions.sections;
  assert.equal(sections.existing, "keep me");
  assert.match(sections["team-manager"], /Общий протокол менеджера команды/);
  assert.match(sections["team-manager"], /subagent/);
  assert.match(sections["team-manager"], /~\/\.pi\/agent\/team\/tasks\//);
  assert.equal(result?.systemPrompt, undefined);
  const next = event();
  await handlers.get("before_agent_start")(next, {});
  assert.deepEqual(next.systemPromptOptions.sections, sections);
});

test("дочерняя Pi-сессия не получает ни промпт, ни команды менеджера", async (t) => {
  const previous = process.env.PI_SUBAGENT_CHILD;
  process.env.PI_SUBAGENT_CHILD = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.PI_SUBAGENT_CHILD;
    else process.env.PI_SUBAGENT_CHILD = previous;
  });
  const { handlers, commands } = await load();
  const current = event();
  await handlers.get("before_agent_start")?.(current, {});
  assert.deepEqual(current.systemPromptOptions.sections, { existing: "keep me" });
  assert.equal(commands.size, 0);
});

test("team:status показывает активного менеджера, переключателей нет", async () => {
  const { handlers, commands, notifications, ctx } = await load();
  assert.deepEqual([...commands.keys()], ["team:status"]);
  await commands.get("team:status").handler("", ctx);
  assert.match(notifications.at(-1).message, /team-manager включён.*~\/\.pi\/agent\/team\/tasks\//);
  const current = event();
  await handlers.get("before_agent_start")(current, {});
  assert.match(current.systemPromptOptions.sections["team-manager"], /Общий протокол менеджера команды/);
});
