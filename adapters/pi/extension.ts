import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const managerCore = readFileSync(new URL("../../shared/manager.md", import.meta.url), "utf8").trim();
const managerAdapter = readFileSync(new URL("./manager.md", import.meta.url), "utf8").trim();
const managerPrompt = `${managerCore}\n\n${managerAdapter}`;

export default function register(pi: ExtensionAPI): void {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections["team-manager"] = managerPrompt;
  });
}
