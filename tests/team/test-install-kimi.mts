import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const INSTALLER = resolve(ROOT, "tools/install-team-kimi.mts");
const ROLES = ["analyst", "architect", "checker", "coder", "decider", "explorer", "investigator", "reviewer", "tester", "validator"];

function tempHome(t: TestContext): string {
  const home = resolve(tmpdir(), `ai-team-install-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(home, { recursive: true });
  t.after(() => {
    if (existsSync(home)) execFileSync("rm", ["-rf", home]);
  });
  return home;
}

function run(home: string, args: string[] = []): string {
  return execFileSync(process.execPath, [INSTALLER, ...args], {
    cwd: ROOT,
    env: { ...process.env, KIMI_CODE_HOME: home },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

test("installer creates, checks and removes the default override without touching other files", async (t) => {
  const home = tempHome(t);
  const other = resolve(home, "agents", "other.md");
  mkdirSync(resolve(home, "agents"), { recursive: true });
  writeFileSync(other, "keep\n");

  const first = run(home);
  assert.match(first, /team-manager включён по умолчанию/);
  for (const name of ["agent.md", "team-manager.md", ...ROLES.map(role => `team-${role}.md`)]) {
    const path = resolve(home, "agents", name);
    assert.ok(lstatSync(path).isSymbolicLink(), `missing link ${name}`);
    assert.equal(readlinkSync(path), resolve(ROOT, "agents/kimi", name));
  }
  assert.ok(lstatSync(other).isFile());
  assert.equal(run(home, ["--check"]).includes("MISSING"), false);
  const disabled = run(home, ["--disable-default"]);
  assert.match(disabled, /Менеджер по умолчанию отключён/);
  assert.equal(existsSync(resolve(home, "agents", "agent.md")), false);
  assert.ok(existsSync(other));
  assert.ok(lstatSync(resolve(home, "agents", "team-analyst.md")).isSymbolicLink());
});

test("installer refuses to overwrite a foreign file", async (t) => {
  const home = tempHome(t);
  const target = resolve(home, "agents", "team-analyst.md");
  mkdirSync(resolve(home, "agents"), { recursive: true });
  writeFileSync(target, "foreign\n");
  assert.throws(() => run(home), /другая ссылка уже существует|файл уже существует/);
  assert.equal(readFileSyncSafe(target), "foreign\n");
});

function readFileSyncSafe(path: string): string {
  return execFileSync("cat", [path], { encoding: "utf8" });
}
