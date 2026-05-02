/**
 * skill-catalog-index — static index of curated 3rd-party skill repos.
 *
 * Intelligence layer surface: when the user asks "where do I find skills
 * for X" or the prompt engine needs to suggest external skill libraries,
 * this module returns metadata pointers (NO content vendoring).
 *
 * Design rules:
 *   - Pure data (no fs, no network, no process.env reads — QB #13).
 *   - Immutable: every entry is `readonly`; lookup helpers return new
 *     arrays.
 *   - Metadata only: we never embed skill content. The `url` is the
 *     source of truth; users opt-in to fetch.
 *   - Stable identity: each entry has a stable `id` callers can use as
 *     a primary key.
 */

/** Coarse category for skill grouping in palettes / docs. */
export type CatalogCategory =
  | "general"
  | "agent-skills"
  | "claude-code"
  | "scientific"
  | "telemetry-evals"
  | "prompts"
  | "antigravity"
  | "system-prompts"
  | "anthropic";

/** One catalog entry. */
export interface CatalogEntry {
  readonly id: string;
  readonly repo: string;
  readonly url: string;
  readonly description: string;
  readonly category: CatalogCategory;
  /** Approximate count of skills/items for sizing. `null` = unknown. */
  readonly itemCountApprox: number | null;
}

/**
 * Curated catalog of 3rd-party skill / prompt / agent libraries that
 * pair well with WOTANN. Order is intentional — most-broadly-useful
 * entries come first.
 */
export const SKILL_CATALOG: readonly CatalogEntry[] = [
  {
    id: "voltagent-awesome-agent-skills",
    repo: "VoltAgent/awesome-agent-skills",
    url: "https://github.com/VoltAgent/awesome-agent-skills",
    description:
      "1100+ curated agent skills across categories: backend, infra, security, AI/ML, design, ops, frontend, mobile.",
    category: "agent-skills",
    itemCountApprox: 1100,
  },
  {
    id: "anthropic-skills",
    repo: "anthropics/skills",
    url: "https://github.com/anthropics/skills",
    description:
      "Anthropic's official document-skills (.docx, .pdf, .pptx, .xlsx) and other reference skills.",
    category: "anthropic",
    itemCountApprox: 4,
  },
  {
    id: "wshobson-agents",
    repo: "wshobson/agents",
    url: "https://github.com/wshobson/agents",
    description: "Curated sub-agent collection covering domain experts and review agents.",
    category: "agent-skills",
    itemCountApprox: 60,
  },
  {
    id: "awesome-claude-code",
    repo: "hesreallyhim/awesome-claude-code",
    url: "https://github.com/hesreallyhim/awesome-claude-code",
    description: "Curated Claude Code skills, templates, tools, and example workflows.",
    category: "claude-code",
    itemCountApprox: 200,
  },
  {
    id: "mattpocock-skills",
    repo: "mattpocock/skills",
    url: "https://github.com/mattpocock/skills",
    description: "Matt Pocock's TypeScript-flavored skill library.",
    category: "general",
    itemCountApprox: 30,
  },
  {
    id: "antigravity-awesome-skills",
    repo: "sickn33/antigravity-awesome-skills",
    url: "https://github.com/sickn33/antigravity-awesome-skills",
    description: "Antigravity-themed skill catalog with workflow + design templates.",
    category: "antigravity",
    itemCountApprox: 80,
  },
  {
    id: "scientific-agent-skills",
    repo: "K-Dense-AI/scientific-agent-skills",
    url: "https://github.com/K-Dense-AI/scientific-agent-skills",
    description:
      "Scientific-research-focused skills: paper analysis, dataset curation, reproducibility, citation.",
    category: "scientific",
    itemCountApprox: 40,
  },
  {
    id: "karpathy-skills",
    repo: "forrestchang/andrej-karpathy-skills",
    url: "https://github.com/forrestchang/andrej-karpathy-skills",
    description:
      "Karpathy guidelines codified as skills: think-before-speak, error budgets, scope discipline.",
    category: "general",
    itemCountApprox: 4,
  },
  {
    id: "promptfoo",
    repo: "promptfoo/promptfoo",
    url: "https://github.com/promptfoo/promptfoo",
    description:
      "LLM evaluation matrix + redteam plugins + golden-file regression. Pairs with src/evals/prompt-eval.ts.",
    category: "telemetry-evals",
    itemCountApprox: null,
  },
  {
    id: "ragaai-catalyst",
    repo: "raga-ai-hub/RagaAI-Catalyst",
    url: "https://github.com/raga-ai-hub/RagaAI-Catalyst",
    description:
      "Telemetry + eval observability: trace LLM evaluation runs, aggregate scores. Pairs with src/telemetry/eval-observability.ts.",
    category: "telemetry-evals",
    itemCountApprox: null,
  },
  {
    id: "prompt-engineering-guide",
    repo: "dair-ai/Prompt-Engineering-Guide",
    url: "https://github.com/dair-ai/Prompt-Engineering-Guide",
    description: "Comprehensive prompt-engineering techniques corpus.",
    category: "prompts",
    itemCountApprox: null,
  },
  {
    id: "system-prompts-and-models",
    repo: "x1xhlol/system-prompts-and-models-of-ai-tools",
    url: "https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools",
    description:
      "Indexed system-prompts of major AI tools. Already consumed by src/intelligence/prompt-corpus.ts.",
    category: "system-prompts",
    itemCountApprox: null,
  },
];

/** Lookup an entry by id; returns null when no match. */
export function findCatalogEntryById(id: string): CatalogEntry | null {
  for (const entry of SKILL_CATALOG) {
    if (entry.id === id) return entry;
  }
  return null;
}

/** All entries in the given category. */
export function catalogByCategory(category: CatalogCategory): readonly CatalogEntry[] {
  const out: CatalogEntry[] = [];
  for (const entry of SKILL_CATALOG) {
    if (entry.category === category) out.push(entry);
  }
  return out;
}

/** Total entry count — a registry-version sanity check. */
export const SKILL_CATALOG_COUNT: number = SKILL_CATALOG.length;

/** All distinct categories represented. */
export function listCatalogCategories(): readonly CatalogCategory[] {
  const seen = new Set<CatalogCategory>();
  for (const entry of SKILL_CATALOG) {
    seen.add(entry.category);
  }
  return [...seen].sort();
}

/**
 * Free-form text search across `description` + `repo`. Returns up to
 * `limit` matches ranked by simple substring-count score. Search is
 * case-insensitive.
 */
export function searchCatalog(query: string, limit: number = 5): readonly CatalogEntry[] {
  if (query.length === 0 || limit <= 0) return [];
  const needle = query.toLowerCase();
  const scored: { readonly entry: CatalogEntry; readonly score: number }[] = [];
  for (const entry of SKILL_CATALOG) {
    const haystack = `${entry.description} ${entry.repo}`.toLowerCase();
    let count = 0;
    let from = 0;
    while (true) {
      const idx = haystack.indexOf(needle, from);
      if (idx === -1) break;
      count += 1;
      from = idx + needle.length;
    }
    if (count > 0) scored.push({ entry, score: count });
  }
  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return a.entry.id.localeCompare(b.entry.id);
  });
  return scored.slice(0, limit).map((s) => s.entry);
}
