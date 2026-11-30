import { readFileSync } from "node:fs";

const managerCore = readFileSync(new URL("../../shared/manager.md", import.meta.url), "utf8").trim();
const managerAdapter = readFileSync(new URL("./manager.md", import.meta.url), "utf8").trim();
const managerPrompt = `${managerCore}\n\n${managerAdapter}`;

export default function register(pi) {
  let enabled = true;

  pi.on("before_agent_start", (event) => {
    if (!enabled || process.env.PI_SUBAGENT_CHILD === "1") return;
    event.systemPromptOptions.sections["team-manager"] = managerPrompt;
  });

  pi.registerCommand("team:on", {
    description: "Включить team-manager в текущей Pi-сессии",
    handler: async (_args, ctx) => {
      enabled = true;
      ctx.ui.notify("team-manager включён.", "info");
    },
  });

  pi.registerCommand("team:off", {
    description: "Выключить team-manager в текущей Pi-сессии",
    handler: async (_args, ctx) => {
      enabled = false;
      ctx.ui.notify("team-manager выключен; team-специалисты остаются доступны для явного вызова.", "info");
    },
  });

  pi.registerCommand("team:status", {
    description: "Показать состояние team-manager и каталог журналов",
    handler: async (_args, ctx) => {
      const state = enabled ? "включён" : "выключен";
      ctx.ui.notify(`team-manager ${state}. Журналы: ~/.pi/agent/team/tasks/.`, "info");
    },
  });
}
