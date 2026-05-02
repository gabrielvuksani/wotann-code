/**
 * bot-frameworks — curated catalog of conversational-bot frameworks.
 *
 * Distinct from coding-harnesses: this list covers chatbot/IM platforms
 * (BotBuilder, AstrBot) where the deliverable is a deployed bot, not a
 * coding agent. Used by the channels module to recommend known-good
 * adapters rather than rolling our own.
 *
 * Pure metadata only. License attribution stays with upstream.
 */
export type BotPlatform =
  | "discord"
  | "telegram"
  | "slack"
  | "teams"
  | "imessage"
  | "wechat"
  | "matrix"
  | "qq"
  | "generic";

export interface BotFrameworkEntry {
  readonly id: string;
  readonly repoUrl: string;
  readonly platforms: readonly BotPlatform[];
  readonly novelPattern: string;
  readonly licenseSpdx: string;
}

export const BOT_FRAMEWORKS: readonly BotFrameworkEntry[] = [
  {
    id: "astrbot",
    repoUrl: "https://github.com/AstrBotDevs/AstrBot",
    platforms: ["telegram", "discord", "qq", "wechat"],
    novelPattern: "Multi-platform bot with plugin marketplace and LLM router",
    licenseSpdx: "AGPL-3.0",
  },
  {
    id: "botbuilder-samples",
    repoUrl: "https://github.com/microsoft/BotBuilder-Samples",
    platforms: ["teams", "slack", "generic"],
    novelPattern: "Microsoft Bot Framework v4 sample patterns (turn-context, dialogs)",
    licenseSpdx: "MIT",
  },
  {
    id: "n8n",
    repoUrl: "https://github.com/n8n-io/n8n",
    platforms: ["telegram", "discord", "slack", "generic"],
    novelPattern: "Node-based automation flow with credential vault",
    licenseSpdx: "Sustainable-Use-1.0",
  },
  {
    id: "n8n-templates",
    repoUrl: "https://github.com/enescingoz/awesome-n8n-templates",
    platforms: ["generic"],
    novelPattern: "Curated n8n flow templates by domain — copy-paste starter pack",
    licenseSpdx: "MIT",
  },
  {
    id: "openviking",
    repoUrl: "https://github.com/volcengine/OpenViking",
    platforms: ["generic"],
    novelPattern: "Volcano Engine bot platform with Doubao integration",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "vercel-agent-browser",
    repoUrl: "https://github.com/vercel-labs/agent-browser",
    platforms: ["generic"],
    novelPattern: "Sandboxed browser tool for bot agents (chrome via WS)",
    licenseSpdx: "MIT",
  },
  {
    id: "vercel-agent-skills",
    repoUrl: "https://github.com/vercel-labs/agent-skills",
    platforms: ["generic"],
    novelPattern: "Lightweight skill manifests aimed at edge runtimes",
    licenseSpdx: "MIT",
  },
];

export function findBotFramework(id: string): BotFrameworkEntry | null {
  for (const f of BOT_FRAMEWORKS) {
    if (f.id === id) return f;
  }
  return null;
}

export function frameworksByPlatform(p: BotPlatform): readonly BotFrameworkEntry[] {
  const out: BotFrameworkEntry[] = [];
  for (const f of BOT_FRAMEWORKS) {
    if (f.platforms.includes(p)) out.push(f);
  }
  return out;
}

export const BOT_FRAMEWORK_COUNT: number = BOT_FRAMEWORKS.length;
