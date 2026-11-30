#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GENERATED = resolve(ROOT, "agents/kimi");
const OLD_GENERATED = resolve(ROOT, "plugins/team/kimi/agents");
const KIMI_HOME = resolve(process.env.KIMI_CODE_HOME || `${homedir()}/.kimi-code`);
const AGENTS_HOME = resolve(KIMI_HOME, "agents");

function ensureLink(source, destination, check) {
  if (lstatSync(destination, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const current = readlinkSync(destination);
    if (current === source) return check ? "ok" : "unchanged";
    if (dirname(current) === OLD_GENERATED && current.split("/").pop() === source.split("/").pop()) {
      if (check) return "outdated";
      unlinkSync(destination);
    } else {
      throw new Error(`другая ссылка уже существует: ${destination}`);
    }
  }
  if (existsSync(destination)) throw new Error(`файл уже существует и не будет перезаписан: ${destination}`);
  if (check) return "missing";
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(source, destination);
  return "created";
}

function disableDefault(check) {
  const source = realpathSync(resolve(GENERATED, "agent.md"));
  const destination = resolve(AGENTS_HOME, "agent.md");
  if (lstatSync(destination, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const current = readlinkSync(destination);
    if (![source, resolve(OLD_GENERATED, "agent.md")].includes(current)) {
      throw new Error(`другая ссылка уже существует и не будет удалена: ${destination}`);
    }
    if (check) return false;
    unlinkSync(destination);
    console.log(`REMOVED ${destination}`);
    return false;
  }
  if (existsSync(destination)) throw new Error(`файл уже существует и не будет удалён: ${destination}`);
  return true;
}

export function main() {
  const check = process.argv.includes("--check");
  try {
    if (process.argv.includes("--disable-default")) {
      const alreadyDisabled = disableDefault(check);
      if (check && !alreadyDisabled) {
        console.log(`OVERRIDE PRESENT ${resolve(AGENTS_HOME, "agent.md")}`);
        return 1;
      }
      console.log("Менеджер по умолчанию отключён; роли team-* оставлены для явного запуска");
      return 0;
    }
    let missing = false;
    for (const name of readdirSync(GENERATED).filter(name => name.endsWith(".md")).sort()) {
      const sourcePath = resolve(GENERATED, name);
      if (!existsSync(sourcePath)) throw new Error(`нет сгенерированного файла: ${sourcePath}; сначала запустите tools/build-team.mjs`);
      const destination = resolve(AGENTS_HOME, name);
      const state = ensureLink(realpathSync(sourcePath), destination, check);
      if (["missing", "outdated"].includes(state)) {
        missing = true;
        console.log(`${state.toUpperCase()} ${destination}`);
      } else if (state === "created") {
        console.log(`LINK ${destination} -> ${sourcePath}`);
      } else if (state === "updated") {
        console.log(`UPDATED ${destination} -> ${sourcePath}`);
      }
    }
    if (missing) return 1;
  } catch (error) {
    console.error(`install-team-kimi: ${error.message}`);
    return 2;
  }
  console.log("team-manager включён по умолчанию для новых сессий Kimi Code и Desktop");
  console.log("Вернуть встроенного основного агента: node tools/install-team-kimi.mjs --disable-default");
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
