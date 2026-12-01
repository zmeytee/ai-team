import { readFileSync } from "node:fs";

const managerCore = readFileSync(new URL("../../shared/manager.md", import.meta.url), "utf8").trim();
const managerAdapter = readFileSync(new URL("./manager.md", import.meta.url), "utf8").trim();
const managerPrompt = `${managerCore}\n\n${managerAdapter}`;

export default function register(pi) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections["team-manager"] = managerPrompt;
  });

  pi.registerCommand("team:status", {
    description: "Показать состояние team-manager и каталог журналов",
    handler: async (_args, ctx) => {
      ctx.ui.notify("team-manager включён. Журналы: ~/.pi/agent/team/tasks/.", "info");
    },
  });
}
