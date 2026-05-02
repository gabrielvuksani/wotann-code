/**
 * coding-harnesses — curated catalog of coding-agent harnesses.
 *
 * Pure metadata layer. Tracks well-known projects in the same problem-space
 * as WOTANN (TypeScript/Rust agentic CLIs that wrap LLMs). The prompt
 * engine, palette UI, and `wotann compare` consume this list to surface
 * "what does X do that we don't?" gap analyses.
 *
 * Each entry records repo URL, primary language, transport (stdio/http/ws),
 * and the *one* novel pattern WOTANN has chosen to learn from. We do NOT
 * embed source code from these projects — only metadata that helps a user
 * decide whether to study them. License stays with the upstream repo.
 *
 * Quality bars: zero side effects, zero process.env reads, immutable.
 */
export type HarnessLanguage = "typescript" | "rust" | "python" | "go" | "swift";
export type HarnessTransport = "stdio" | "http" | "websocket" | "ipc" | "tui";

export interface CodingHarnessEntry {
  readonly id: string;
  readonly repoUrl: string;
  readonly language: HarnessLanguage;
  readonly transport: readonly HarnessTransport[];
  readonly novelPattern: string;
  readonly licenseSpdx: string;
}

/**
 * 12 entries spanning Rust harnesses (jcode, opencode forks), TS harnesses
 * (kilocode, jean), and the recurring Significant-Gravitas / OpenBMB lines.
 * Entries are alphabetised by id for stable diffing.
 */
export const CODING_HARNESSES: readonly CodingHarnessEntry[] = [
  {
    id: "agency-agents",
    repoUrl: "https://github.com/msitarzewski/agency-agents",
    language: "typescript",
    transport: ["stdio"],
    novelPattern: "Agency-style sub-agent registry with role hierarchies",
    licenseSpdx: "MIT",
  },
  {
    id: "ai-engineering-hub",
    repoUrl: "https://github.com/patchy631/ai-engineering-hub",
    language: "python",
    transport: ["stdio"],
    novelPattern: "Hub of AI engineering recipes with eval harnesses",
    licenseSpdx: "MIT",
  },
  {
    id: "anomaly-opencode",
    repoUrl: "https://github.com/anomalyco/opencode",
    language: "typescript",
    transport: ["stdio"],
    novelPattern: "Opencode fork with anomaly-detection telemetry hooks",
    licenseSpdx: "MIT",
  },
  {
    id: "autogpt",
    repoUrl: "https://github.com/Significant-Gravitas/AutoGPT",
    language: "python",
    transport: ["http"],
    novelPattern: "Long-horizon agent loop with goal decomposition + memory",
    licenseSpdx: "MIT",
  },
  {
    id: "chatdev",
    repoUrl: "https://github.com/OpenBMB/ChatDev",
    language: "python",
    transport: ["stdio"],
    novelPattern: "Multi-agent dev simulation with role-based phases",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "cli-anything",
    repoUrl: "https://github.com/HKUDS/CLI-Anything",
    language: "python",
    transport: ["stdio"],
    novelPattern: "Generic CLI wrapper that turns any tool into an agent",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "jcode",
    repoUrl: "https://github.com/1jehuang/jcode",
    language: "rust",
    transport: ["stdio"],
    novelPattern: "Semantic-vector turn embedding for context recall",
    licenseSpdx: "MIT",
  },
  {
    id: "jean",
    repoUrl: "https://github.com/coollabsio/jean",
    language: "typescript",
    transport: ["http"],
    novelPattern: "Coolify-runtime agent with deployable pre-baked envs",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "kilocode",
    repoUrl: "https://github.com/Kilo-Org/kilocode",
    language: "typescript",
    transport: ["ipc"],
    novelPattern: "VS Code-native agent with workspace file picker",
    licenseSpdx: "Apache-2.0",
  },
  {
    id: "nanobot",
    repoUrl: "https://github.com/HKUDS/nanobot",
    language: "python",
    transport: ["stdio"],
    novelPattern: "Sub-200-LOC research agent — minimum viable harness",
    licenseSpdx: "MIT",
  },
  {
    id: "oh-my-openagent",
    repoUrl: "https://github.com/code-yeongyu/oh-my-openagent",
    language: "python",
    transport: ["stdio"],
    novelPattern: "Variant of openagent with template-driven personas",
    licenseSpdx: "MIT",
  },
  {
    id: "rtk",
    repoUrl: "https://github.com/rtk-ai/rtk",
    language: "typescript",
    transport: ["stdio", "http"],
    novelPattern: "Agent toolkit with primitive composition layers",
    licenseSpdx: "MIT",
  },
];

/**
 * Lookup by id. Returns null when no entry matches — same idiom as
 * findSkillById elsewhere in the codebase.
 */
export function findHarness(id: string): CodingHarnessEntry | null {
  for (const h of CODING_HARNESSES) {
    if (h.id === id) return h;
  }
  return null;
}

/** Filter by language. Empty array if none match. */
export function harnessesByLanguage(language: HarnessLanguage): readonly CodingHarnessEntry[] {
  const out: CodingHarnessEntry[] = [];
  for (const h of CODING_HARNESSES) {
    if (h.language === language) out.push(h);
  }
  return out;
}

/** Total count — stable test anchor. */
export const CODING_HARNESS_COUNT: number = CODING_HARNESSES.length;
