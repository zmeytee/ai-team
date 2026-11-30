import assert from "node:assert/strict";
import { existsSync } from "node:fs";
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

test("manager внедряется через structured sections без замены system prompt", async (t) => {
  if (!existsSync(extensionPath)) {
    assert.fail("adapters/pi/extension.mjs отсутствует");
    return;
  }
  const { handlers } = await load();
  const current = event();
  const result = await handlers.get("before_agent_start")(current, {});
  const sections = current.systemPromptOptions.sections;
  assert.equal(sections.existing, "keep me");
  assert.match(sections["team-manager"], /Общий протокол менеджера команды/);
  assert.match(sections["team-manager"], /subagent/);
  assert.match(sections["team-manager"], /~\/\.pi\/agent\/team\/tasks\//);
  assert.equal(result?.systemPrompt, undefined);
  const first = sections["team-manager"];
  await handlers.get("before_agent_start")(current, {});
  assert.equal(current.systemPromptOptions.sections["team-manager"], first);
});

test("manager не внедряется в дочернюю Pi-сессию", async (t) => {
  if (!existsSync(extensionPath)) {
    assert.fail("adapters/pi/extension.mjs отсутствует");
    return;
  }
  process.env.PI_SUBAGENT_CHILD = "1";
  t.after(() => delete process.env.PI_SUBAGENT_CHILD);
  const { handlers } = await load();
  const current = event();
  await handlers.get("before_agent_start")(current, {});
  assert.equal(current.systemPromptOptions.sections["team-manager"], undefined);
});

test("team:off отключает manager только до следующего team:on", async (t) => {
  if (!existsSync(extensionPath)) {
    assert.fail("adapters/pi/extension.mjs отсутствует");
    return;
  }
  const { handlers, commands, notifications, ctx } = await load();
  await commands.get("team:off").handler("", ctx);
  const disabled = event();
  await handlers.get("before_agent_start")(disabled, {});
  assert.equal(disabled.systemPromptOptions.sections["team-manager"], undefined);
  await commands.get("team:status").handler("", ctx);
  assert.match(notifications.at(-1).message, /выключен/);
  await commands.get("team:on").handler("", ctx);
  const enabled = event();
  await handlers.get("before_agent_start")(enabled, {});
  assert.match(enabled.systemPromptOptions.sections["team-manager"], /Общий протокол менеджера команды/);
  await commands.get("team:status").handler("", ctx);
  assert.match(notifications.at(-1).message, /включён/);
});
