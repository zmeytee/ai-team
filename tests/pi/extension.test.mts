import assert from "node:assert/strict";
import test from "node:test";

type TestEvent = { systemPromptOptions: { sections: Record<string, string> } };
type HookResult = { systemPrompt?: string } | void;
type Hook = (event: TestEvent, context: object) => HookResult | Promise<HookResult>;

async function load() {
  const { default: register } = await import("../../adapters/pi/extension.ts");
  const handlers = new Map<string, Hook>();
  const commands: string[] = [];
  const pi = {
    on(name: string, handler: Hook) {
      handlers.set(name, handler);
    },
    registerCommand(name: string) {
      commands.push(name);
    },
  };
  // Заглушка реализует только часть ExtensionAPI, используемую расширением.
  register(pi as unknown as Parameters<typeof register>[0]);
  return { handlers, commands };
}

function event(): TestEvent {
  return {
    systemPromptOptions: {
      sections: { existing: "keep me" },
    },
  };
}

test("загруженный плагин внедряет менеджера в каждый ход родителя без замены system prompt", async () => {
  const { handlers } = await load();
  const current = event();
  const handler = handlers.get("before_agent_start");
  assert.ok(handler);
  const result = await handler(current, {});
  const sections = current.systemPromptOptions.sections;
  assert.equal(sections.existing, "keep me");
  assert.match(sections["team-manager"], /Общий протокол менеджера команды/);
  assert.match(sections["team-manager"], /subagent/);
  assert.match(sections["team-manager"], /~\/\.pi\/agent\/team\/tasks\//);
  assert.equal(result?.systemPrompt, undefined);
  const next = event();
  await handler(next, {});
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
  assert.deepEqual(commands, []);
});

test("ai-team не регистрирует команд в основной Pi-сессии", async () => {
  const { commands } = await load();
  assert.deepEqual(commands, []);
});
