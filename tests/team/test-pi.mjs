import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import test from "node:test";
import { expectedFiles, render } from "../../tools/build-team.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ROLES = ["analyst", "architect", "checker", "coder", "decider", "explorer", "investigator", "reviewer", "tester", "validator"];
const READ_ONLY = new Set(["analyst", "architect", "checker", "decider", "explorer", "investigator", "reviewer", "validator"]);
const NESTED = {
  architect: "team-explorer",
  coder: "team-checker",
  investigator: "team-explorer, team-validator",
  reviewer: "team-reviewer",
};
const read = path => readFileSync(path, "utf8");

test("Pi package and generated profiles preserve the complete contract", () => {
  const manifestPath = resolve(ROOT, "package.json");
  assert.ok(existsSync(manifestPath));
  const manifest = JSON.parse(read(manifestPath));
  assert.equal(manifest.name, "ai-team");
  assert.deepEqual(manifest.pi.extensions, ["./adapters/pi/extension.mjs"]);
  assert.deepEqual(manifest["pi-subagents"].agents, ["./agents/pi"]);
  assert.ok(manifest.dependencies["pi-subagents"]);
  const claude = JSON.parse(read(resolve(ROOT, ".claude-plugin/plugin.json")));
  const kimi = JSON.parse(read(resolve(ROOT, "kimi.plugin.json")));
  assert.equal(manifest.version, claude.version);
  assert.equal(manifest.version, kimi.version);

  const expected = expectedFiles();
  for (const role of ROLES) {
    const path = resolve(ROOT, "agents/pi", `team-${role}.md`);
    assert.ok(expected.has(path), `${role}: profile is not generated`);
    const text = expected.get(path);
    assert.ok(text.includes(`name: team-${role}\n`), `${role}: wrong name`);
    assert.ok(text.includes("advertise: true"), `${role}: not advertised`);
    assert.ok(text.includes("inheritProjectContext: true"), `${role}: missing project context`);
    assert.ok(text.includes("inheritGlobalContext: true"), `${role}: missing global context`);
    assert.ok(text.includes("inheritSkills: true"), `${role}: missing skills`);
    assert.ok(text.includes("defaultContext: fresh"), `${role}: not fresh`);
    assert.ok(text.includes("systemPromptMode: replace"), `${role}: not replace`);
    assert.ok(text.includes("async: true"), `${role}: not async`);
    const body = render("{{CORE}}", read(resolve(ROOT, "shared/roles", `${role}.md`)), read(resolve(ROOT, "shared/report.md")), read(resolve(ROOT, "adapters/pi/runtime.md")));
    assert.ok(text.includes(body.trim()), `${role}: rendered body missing`);
    assert.ok(text.includes(read(resolve(ROOT, "shared/report.md")).trim()), `${role}: report missing`);
    assert.ok(text.includes("Фоновая работа в Pi"), `${role}: runtime missing`);
    assert.equal(text.includes("{{"), false, `${role}: unresolved marker`);
    assert.equal(text.includes("}}"), false, `${role}: unresolved marker`);
    for (const value of ["Kimi", "Claude", "SendMessage", "${CLAUDE_"]) {
      assert.equal(text.includes(value), false, `${role}: host-specific value ${value}`);
    }
    if (READ_ONLY.has(role)) assert.ok(text.includes("excludeTools: edit, write"), `${role}: edit/write allowed`);
    if (NESTED[role]) {
      assert.ok(text.includes("allowNestedSubagents: true"), `${role}: nested disabled`);
      assert.ok(text.includes(`allowedAgents: ${NESTED[role]}`), `${role}: wrong nested allowlist`);
      assert.ok(text.includes("maxSubagentDepth: 2"), `${role}: wrong nesting depth`);
    } else {
      assert.equal(text.includes("allowNestedSubagents: true"), false, `${role}: unexpected nesting`);
    }
  }

  const managerPath = resolve(ROOT, "adapters/pi/manager.md");
  assert.ok(existsSync(managerPath));
  const manager = read(managerPath);
  assert.ok(manager.includes("subagent"));
  assert.ok(manager.includes("subagents_enable"));
  assert.ok(manager.includes("resume"));
  assert.ok(manager.includes("~/.pi/agent/team/tasks/"));

  const extensionPath = resolve(ROOT, "adapters/pi/extension.mjs");
  assert.ok(existsSync(extensionPath));
  const extension = read(extensionPath);
  assert.ok(extension.includes("systemPromptOptions.sections"));
  assert.ok(extension.includes("PI_SUBAGENT_CHILD"));
  for (const command of ["team:on", "team:off", "team:status"]) assert.ok(extension.includes(`"${command}"`));
});
