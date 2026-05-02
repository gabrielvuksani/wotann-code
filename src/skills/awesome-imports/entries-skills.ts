/**
 * First half of the awesome-imports catalog: skill / agent reference
 * repos. Pure data; no side effects. Imported by `entries.ts` which
 * concatenates with `entries-domains.ts` to form the full registry.
 *
 * Split exists to keep each file under the 250-LOC ceiling.
 */

import type { AwesomeEntry } from "./types.js";

export const ENTRIES_SKILLS: readonly AwesomeEntry[] = [
  // ── skills-catalog ────────────────────────────────────────────
  {
    repo: "hesreallyhim/awesome-claude-code",
    category: "skills-catalog",
    description: "Curated Claude Code skills, plugins, and prompts catalog",
    url: "https://github.com/hesreallyhim/awesome-claude-code",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
  {
    repo: "VoltAgent/awesome-agent-skills",
    category: "skills-catalog",
    description: "1100+ agent skill specs across domains",
    url: "https://github.com/VoltAgent/awesome-agent-skills",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
  {
    repo: "vercel-labs/agent-skills",
    category: "skills-catalog",
    description: "Vercel Labs collection of production agent skills",
    url: "https://github.com/vercel-labs/agent-skills",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
  {
    repo: "github/awesome-copilot",
    category: "skills-catalog",
    description: "GitHub Copilot prompts, instructions, and chat-mode patterns",
    url: "https://github.com/github/awesome-copilot",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
  {
    repo: "affaan-m/everything-claude-code",
    category: "skills-catalog",
    description: "Everything-and-the-kitchen-sink Claude Code reference",
    url: "https://github.com/affaan-m/everything-claude-code",
    license: null,
    lastChecked: "2026-05-01",
  },
  {
    repo: "sickn33/antigravity-awesome-skills",
    category: "skills-catalog",
    description: "Antigravity-themed agent-skill catalog with novel composition patterns",
    url: "https://github.com/sickn33/antigravity-awesome-skills",
    license: null,
    lastChecked: "2026-05-01",
  },

  // ── typescript ────────────────────────────────────────────────
  {
    repo: "mattpocock/skills",
    category: "typescript",
    description:
      "Matt Pocock's TypeScript skill set — type-level patterns, branded types, generics",
    url: "https://github.com/mattpocock/skills",
    license: "MIT",
    lastChecked: "2026-05-01",
  },

  // ── engineering ───────────────────────────────────────────────
  {
    repo: "forrestchang/andrej-karpathy-skills",
    category: "engineering",
    description: "Karpathy-flavored engineering discipline guidelines packaged as skills",
    url: "https://github.com/forrestchang/andrej-karpathy-skills",
    license: null,
    lastChecked: "2026-05-01",
  },
  {
    repo: "patchy631/ai-engineering-hub",
    category: "engineering",
    description: "AI engineering hub — recipes, evaluations, and production patterns",
    url: "https://github.com/patchy631/ai-engineering-hub",
    license: "Apache-2.0",
    lastChecked: "2026-05-01",
  },
  {
    repo: "rasbt/LLMs-from-scratch",
    category: "engineering",
    description:
      "Build a GPT from scratch — pedagogy-first reference for understanding transformers",
    url: "https://github.com/rasbt/LLMs-from-scratch",
    license: "Apache-2.0",
    lastChecked: "2026-05-01",
  },

  // ── scientific ────────────────────────────────────────────────
  {
    repo: "K-Dense-AI/scientific-agent-skills",
    category: "scientific",
    description: "Scientific-method-aligned agent skills (literature, hypothesis, replication)",
    url: "https://github.com/K-Dense-AI/scientific-agent-skills",
    license: "MIT",
    lastChecked: "2026-05-01",
  },

  // ── agents ────────────────────────────────────────────────────
  {
    repo: "wshobson/agents",
    category: "agents",
    description: "wshobson sub-agent collection — focused single-purpose agents",
    url: "https://github.com/wshobson/agents",
    license: "MIT",
    lastChecked: "2026-05-01",
  },
  {
    repo: "msitarzewski/agency-agents",
    category: "agents",
    description: "Agency-style agents for ops, marketing, and ops automation",
    url: "https://github.com/msitarzewski/agency-agents",
    license: null,
    lastChecked: "2026-05-01",
  },
  {
    repo: "Shubhamsaboo/awesome-llm-apps",
    category: "agents",
    description: "Catalog of LLM apps, agents, and reference implementations",
    url: "https://github.com/Shubhamsaboo/awesome-llm-apps",
    license: "Apache-2.0",
    lastChecked: "2026-05-01",
  },

  // ── courses ───────────────────────────────────────────────────
  {
    repo: "anthropics/courses",
    category: "courses",
    description: "Anthropic MOOCs — prompt engineering, AI fluency, real-world AI",
    url: "https://github.com/anthropics/courses",
    license: "MIT",
    lastChecked: "2026-05-01",
  },

  // ── system-prompts ────────────────────────────────────────────
  {
    repo: "x1xhlol/system-prompts-and-models-of-ai-tools",
    category: "system-prompts",
    description: "Reverse-engineered system prompts and model configs for major AI tools",
    url: "https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools",
    license: null,
    lastChecked: "2026-05-01",
  },
];
