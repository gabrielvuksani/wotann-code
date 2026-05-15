/**
 * WOTANN curated skills registry — Tier 12 batch D.
 *
 * Surfaces 10 high-value skills ported from OpenClaw (Apache-2) into
 * `.wotann/skills/`. The prompt engine queries this registry to recommend
 * skills based on user intent / file context / triggers.
 *
 * Each entry is a pure data record. The actual SKILL.md / .md file lives
 * under `.wotann/skills/<id>.md` and is loaded on demand via the existing
 * `SkillRegistry` (see `loader.ts`). This file is the discovery surface —
 * a stable identifier-to-metadata mapping that the prompt engine, palette
 * UI, and CLI all share.
 *
 * Pure data only. No process.env reads, no fs reads, no network. Callers
 * inject those concerns via the existing loader.
 */

/**
 * Coarse category for skill grouping in the palette / docs.
 *
 * `quality` covers code review, refactor, simplification.
 * `debugging` covers bug-finding workflows.
 * `security` covers OWASP and secret handling.
 * `performance` covers profiling and optimization.
 * `testing` covers test design and coverage.
 * `architecture` covers API and system design.
 * `database` covers schema migrations.
 * `operations` covers runbooks (incident response, deployments).
 * `research` covers multi-source investigation.
 */
export type WotannSkillCategory =
  | "quality"
  | "debugging"
  | "security"
  | "performance"
  | "testing"
  | "architecture"
  | "database"
  | "operations"
  | "research"
  | "document-creation";

/**
 * One skill entry. The `file` field is relative to the project root so
 * loaders can resolve `<projectDir>/<file>` directly.
 *
 * `triggers` are short phrase fragments the user might say which suggest
 * the skill should be considered. They are not regexes — they are matched
 * case-insensitively as substrings.
 *
 * The shape is immutable: callers MUST treat each entry as readonly. Use
 * `withSkill` / `withCategory` helpers below to build derived data.
 */
export interface WotannSkillEntry {
  readonly id: string;
  readonly file: string;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly category: WotannSkillCategory;
}

const SKILLS_BASE_DIR = ".wotann/skills" as const;

/**
 * The 10 curated skills shipped with WOTANN. Order is intentional: the
 * most-frequently-needed entries come first so palette UIs that show a
 * top-N list pick the highest-value defaults.
 */
export const WOTANN_SKILLS: readonly WotannSkillEntry[] = [
  {
    id: "research-deep",
    file: `${SKILLS_BASE_DIR}/research-deep.md`,
    description:
      "Comprehensive multi-source research with cross-checking, citation tracking, and synthesis",
    triggers: [
      "research",
      "investigate the landscape",
      "compare options",
      "what does the evidence",
      "literature review",
      "gather sources",
    ],
    category: "research",
  },
  {
    id: "code-review",
    file: `${SKILLS_BASE_DIR}/code-review.md`,
    description: "Multi-pass code review with severity-tiered findings (CRITICAL/HIGH/MEDIUM/LOW)",
    triggers: [
      "review this code",
      "review this pr",
      "review the pr",
      "review the diff",
      "review my pr",
      "review my code",
      "look over my code",
      "code review",
      "pr review",
    ],
    category: "quality",
  },
  {
    id: "debug-systematic",
    file: `${SKILLS_BASE_DIR}/debug-systematic.md`,
    description: "Hypothesis-driven systematic debugging with evidence ledger and bisection",
    triggers: [
      "debug",
      "why does this fail",
      "find the bug",
      "investigate failure",
      "test failing",
      "unexpected behavior",
    ],
    category: "debugging",
  },
  {
    id: "refactor-safe",
    file: `${SKILLS_BASE_DIR}/refactor-safe.md`,
    description:
      "Refactor with tests-first safety net, semantic preservation, and incremental verification",
    triggers: [
      "refactor",
      "restructure",
      "extract",
      "rename across files",
      "split this module",
      "clean up structure",
    ],
    category: "quality",
  },
  {
    id: "security-audit",
    file: `${SKILLS_BASE_DIR}/security-audit.md`,
    description:
      "OWASP-aligned security audit covering injection, auth, secrets, crypto, and supply chain",
    triggers: [
      "security audit",
      "owasp",
      "audit auth",
      "check for vulnerabilities",
      "security review",
      "pentest",
    ],
    category: "security",
  },
  {
    id: "performance-profile",
    file: `${SKILLS_BASE_DIR}/performance-profile.md`,
    description:
      "Performance profiling with measure-first methodology, hot-path isolation, and regression gates",
    triggers: [
      "profile performance",
      "make it faster",
      "optimize",
      "slow endpoint",
      "p99 latency",
      "memory leak",
      "cpu hot",
    ],
    category: "performance",
  },
  {
    id: "api-design",
    file: `${SKILLS_BASE_DIR}/api-design.md`,
    description:
      "API design principles for REST, GraphQL, and RPC with versioning, error model, and contract testing",
    triggers: [
      "design api",
      "api endpoint",
      "rest design",
      "graphql schema",
      "openapi",
      "rpc contract",
    ],
    category: "architecture",
  },
  {
    id: "test-coverage",
    file: `${SKILLS_BASE_DIR}/test-coverage.md`,
    description:
      "Comprehensive test coverage with unit/integration/e2e layering and meaningful assertions",
    triggers: [
      "write tests",
      "add tests",
      "test coverage",
      "tdd",
      "missing tests",
      "regression test",
    ],
    category: "testing",
  },
  {
    id: "database-migration",
    file: `${SKILLS_BASE_DIR}/database-migration.md`,
    description:
      "Safe database migration with backwards-compat, expand-contract, and rollback procedures",
    triggers: [
      "database migration",
      "schema change",
      "alter table",
      "rename column",
      "drop column",
      "backfill",
      "expand contract",
    ],
    category: "database",
  },
  {
    id: "incident-response",
    file: `${SKILLS_BASE_DIR}/incident-response.md`,
    description:
      "Production incident response runbook with severity, comms, mitigation, and postmortem",
    triggers: [
      "incident",
      "production down",
      "outage",
      "site is down",
      "users affected",
      "postmortem",
      "page on-call",
    ],
    category: "operations",
  },
  // ── Anthropic-imports (Port A) ─────────────────────────────────────
  // Honest scaffolds — see skills/anthropic-imports/*.md for status.
  // Each entry resolves to skills/anthropic-imports/<id>.md (top-level
  // skills dir, NOT .wotann/skills) so the loader can distinguish
  // imported scaffolds from project-local skills.
  {
    id: "docx-create",
    file: "skills/anthropic-imports/docx-create.md",
    description:
      "Scaffold: create Microsoft Word (.docx) documents from structured content. Imported from anthropics/skills (status: scaffold; not yet wired)",
    triggers: [
      "create a word doc",
      "create a docx",
      "generate a word document",
      "export to docx",
      "write a microsoft word document",
    ],
    category: "document-creation",
  },
  {
    id: "pdf-create",
    file: "skills/anthropic-imports/pdf-create.md",
    description:
      "Scaffold: create PDF documents from structured content. Imported from anthropics/skills (status: scaffold; not yet wired)",
    triggers: [
      "create a pdf",
      "generate a pdf",
      "export to pdf",
      "render a pdf report",
      "save as pdf",
    ],
    category: "document-creation",
  },
  {
    id: "pptx-create",
    file: "skills/anthropic-imports/pptx-create.md",
    description:
      "Scaffold: create PowerPoint (.pptx) presentations from structured content. Imported from anthropics/skills (status: scaffold; not yet wired)",
    triggers: [
      "create a powerpoint",
      "generate a pptx",
      "build slides",
      "render a presentation",
      "export to powerpoint",
    ],
    category: "document-creation",
  },
  {
    id: "xlsx-create",
    file: "skills/anthropic-imports/xlsx-create.md",
    description:
      "Scaffold: create Excel (.xlsx) workbooks from tabular data. Imported from anthropics/skills (status: scaffold; not yet wired)",
    triggers: [
      "create an excel",
      "generate a xlsx",
      "export to excel",
      "build a spreadsheet",
      "save as xlsx",
    ],
    category: "document-creation",
  },
  // ── User-facing eval / testing skills (Port G) ─────────────────────
  // Surface the promptfoo-style harness + provider matrix + missing-tests
  // analyzer to the prompt engine so triggers like "evaluate this prompt"
  // route through the right runtime path.
  {
    id: "evaluate-prompt",
    file: "skills/evaluate-prompt.md",
    description:
      "Run a prompt across N providers with promptfoo-style assertions and produce a JSON report",
    triggers: [
      "evaluate this prompt",
      "test this prompt across providers",
      "check the prompt against assertions",
      "run prompt evals",
      "run an eval matrix",
    ],
    category: "testing",
  },
  {
    id: "compare-providers",
    file: "skills/compare-providers.md",
    description:
      "Side-by-side provider comparison with cost, latency, and assertion-pass deltas to pick a winner",
    triggers: [
      "compare providers",
      "which provider is best",
      "benchmark providers",
      "provider matrix",
      "cost vs quality",
    ],
    category: "research",
  },
  {
    id: "find-missing-tests",
    file: "skills/find-missing-tests.md",
    description:
      "Identify untested or under-tested code paths and propose targeted tests by blast-radius priority",
    triggers: [
      "find missing tests",
      "what is untested",
      "coverage gaps",
      "which functions need tests",
      "prioritize tests",
    ],
    category: "testing",
  },
  // ── User-facing skill catalog ports (Port: skill catalog) ─────────
  // Eight new skills inspired by curated 3rd-party agent-skill catalogs.
  // Each is a real SKILL.md under skills/ — markdown only, no code.
  // Categories reuse the existing WotannSkillCategory union.
  {
    id: "scientific-method",
    file: "skills/scientific-method.md",
    description:
      "Hypothesis-driven debugging with an evidence ledger and falsification-first investigation",
    triggers: [
      "use the scientific method",
      "hypothesis driven",
      "falsify the hypothesis",
      "evidence ledger",
      "scientific debugging",
    ],
    category: "debugging",
  },
  {
    id: "typescript-deep",
    file: "skills/typescript-deep.md",
    description:
      "Pocock-style deep TypeScript: branded types, discriminated unions, exhaustiveness checks",
    triggers: [
      "branded types",
      "discriminated union",
      "type-level programming",
      "make invalid states unrepresentable",
      "advanced typescript",
    ],
    category: "quality",
  },
  {
    id: "system-design-interview",
    file: "skills/system-design-interview.md",
    description:
      "System-design interview walkthrough with strict step order: clarify, estimate, contract, model, scale",
    triggers: [
      "system design interview",
      "design at scale",
      "url shortener design",
      "twitter feed design",
      "ride share dispatch",
    ],
    category: "architecture",
  },
  {
    id: "code-review-deep",
    file: "skills/code-review-deep.md",
    description:
      "Six-dimension code review pass: correctness, security, performance, readability, testing, ops risk",
    triggers: [
      "deep code review",
      "thorough review",
      "comprehensive review",
      "high stakes review",
      "review checklist",
    ],
    category: "quality",
  },
  {
    id: "refactor-safely",
    file: "skills/refactor-safely.md",
    description:
      "Refactor with tests-first safety net, one-transformation commits, and verification chain after each step",
    triggers: [
      "refactor safely",
      "safe refactor",
      "tests first refactor",
      "step sized refactor",
      "reversible refactor",
    ],
    category: "quality",
  },
  {
    id: "incident-postmortem",
    file: "skills/incident-postmortem.md",
    description:
      "Blameless postmortem template with timeline, impact, root cause, contributing factors, action items",
    triggers: [
      "write a postmortem",
      "blameless postmortem",
      "incident retrospective",
      "post incident review",
      "rca writeup",
    ],
    category: "operations",
  },
  {
    id: "api-design-rest",
    file: "skills/api-design-rest.md",
    description:
      "REST API design checklist: resources, status codes, pagination, versioning, idempotency, rate limits",
    triggers: [
      "design a rest api",
      "rest endpoint design",
      "rest pagination",
      "rest versioning",
      "rest idempotency",
    ],
    category: "architecture",
  },
  {
    id: "generator-critic-loop",
    file: "skills/generator-critic-loop.md",
    description:
      "Two-role generator-critic iteration with rubric scoring and budgeted refinement for high-stakes outputs",
    triggers: [
      "generator critic loop",
      "rubric scoring",
      "iterative refinement",
      "draft and critique",
      "high stakes output",
    ],
    category: "research",
  },
  // ── User-facing skill ports (exhaustive port pass) ─────────────────
  // Six new skills produced by the exhaustive port pass over the URL
  // list. Each is a real SKILL.md under skills/ — markdown only, no
  // code. Categories reuse the existing union; no new category needed.
  {
    id: "refactor-with-tests",
    file: "skills/refactor-with-tests.md",
    description:
      "Refactor with characterization tests written FIRST to lock current behavior before any structural change",
    triggers: [
      "refactor with tests",
      "characterization tests",
      "lock current behavior",
      "tests before refactor",
      "weak coverage refactor",
    ],
    category: "quality",
  },
  {
    id: "debug-hypothesis-tree",
    file: "skills/debug-hypothesis-tree.md",
    description:
      "Multi-hypothesis breadth-first tree debugging — expand 3-5 hypotheses one level, then prune by evidence",
    triggers: [
      "hypothesis tree",
      "breadth first debug",
      "multiple possible causes",
      "competing hypotheses",
      "prune by evidence",
    ],
    category: "debugging",
  },
  {
    id: "security-recon-checklist",
    file: "skills/security-recon-checklist.md",
    description:
      "Defender-side security reconnaissance checklist for your OWN systems — surface, metadata, TLS, IOC",
    triggers: [
      "security recon checklist",
      "audit my surface",
      "review my dns",
      "tls posture audit",
      "header hygiene",
    ],
    category: "security",
  },
  {
    id: "design-doc-template",
    file: "skills/design-doc-template.md",
    description:
      "Lightweight design-doc template with 8 sections — context, goals, alternatives, decision, risks, rollout",
    triggers: [
      "design doc template",
      "write a design doc",
      "architecture memo",
      "rfc template",
      "alternatives considered",
    ],
    category: "architecture",
  },
  {
    id: "postmortem-template",
    file: "skills/postmortem-template.md",
    description:
      "Blameless postmortem template focused on system gaps — timeline, five-whys, action items with owners",
    triggers: [
      "postmortem template",
      "blameless postmortem",
      "five whys",
      "incident writeup",
      "outage retrospective",
    ],
    category: "operations",
  },
  {
    id: "command-block-replay",
    file: "skills/command-block-replay.md",
    description:
      "Warp-style command-block replay — addressable command/output blocks with status and replay export",
    triggers: [
      "command block replay",
      "replay session",
      "warp blocks",
      "export terminal blocks",
      "block based history",
    ],
    category: "operations",
  },
  // ── External skill imports (mattpocock + addyosmani + openai/.curated)
  // High-leverage SKILL.md files that cover documented WOTANN gaps:
  // - triage: issue-tracker triage state machine + AGENT-BRIEF format
  // - incremental-implementation: vertical-slice / contract-first /
  //   rationalization-vs-reality decoder
  // - security-threat-model: architecture-grade trust-boundary / asset /
  //   abuse-path enumeration with strict deliverable contract
  {
    id: "triage",
    file: "skills/wotann-imports/triage.md",
    description:
      "Issue-tracker triage state machine (needs-triage → needs-info → ready-for-agent → ready-for-human → wontfix) with AGENT-BRIEF.md handoff format and OUT-OF-SCOPE corpus",
    triggers: [
      "triage this issue",
      "triage backlog",
      "needs triage",
      "agent brief",
      "out of scope",
      "is this ready for an agent",
    ],
    category: "operations",
  },
  {
    id: "incremental-implementation",
    file: "skills/wotann-imports/incremental-implementation.md",
    description:
      "Vertical-slice contract-first incremental implementation discipline with rationalization-vs-reality decoder. Counters the agentic failure mode 'writes 500 lines then breaks build'",
    triggers: [
      "incremental implementation",
      "vertical slice",
      "contract first",
      "implement step by step",
      "smallest change that works",
      "rationalization vs reality",
    ],
    category: "quality",
  },
  {
    id: "security-threat-model",
    file: "skills/wotann-imports/security-threat-model.md",
    description:
      "Architecture-grade threat model: enumerate trust boundaries, assets, attacker capabilities, abuse paths, mitigations — anchored to repo evidence with explicit assumptions",
    triggers: [
      "threat model",
      "trust boundaries",
      "attacker capabilities",
      "abuse paths",
      "security architecture review",
      "stride threat",
    ],
    category: "security",
  },
];

/**
 * Lookup a skill by id. Returns null when no skill matches — callers
 * should treat unknown ids as a non-fatal "no match" condition rather
 * than throwing, so user typos don't abort prompt construction.
 */
export function findSkillById(id: string): WotannSkillEntry | null {
  for (const skill of WOTANN_SKILLS) {
    if (skill.id === id) return skill;
  }
  return null;
}

/**
 * All skills in the given category. Returns an empty array (not null) so
 * callers can iterate without null-checks.
 */
export function skillsByCategory(category: WotannSkillCategory): readonly WotannSkillEntry[] {
  const out: WotannSkillEntry[] = [];
  for (const skill of WOTANN_SKILLS) {
    if (skill.category === category) out.push(skill);
  }
  return out;
}

/**
 * Match a free-form user input against the trigger phrases of every
 * skill. Returns at most `limit` candidates ordered by trigger-match
 * count (descending), with stable tie-breaking by id (ascending).
 *
 * The input is lowercased and matched as substrings — this is
 * intentionally simple. For richer matching the prompt engine should
 * use the SkillRegistry from `loader.ts` which adds path globs and
 * always-active flags.
 */
export function matchSkillsByTrigger(
  input: string,
  limit: number = 3,
): readonly WotannSkillEntry[] {
  if (input.length === 0 || limit <= 0) return [];
  const haystack = input.toLowerCase();
  const scored: { readonly skill: WotannSkillEntry; readonly score: number }[] = [];

  for (const skill of WOTANN_SKILLS) {
    let matches = 0;
    for (const trigger of skill.triggers) {
      if (haystack.includes(trigger.toLowerCase())) matches += 1;
    }
    if (matches > 0) scored.push({ skill, score: matches });
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return a.skill.id.localeCompare(b.skill.id);
  });

  return scored.slice(0, limit).map((s) => s.skill);
}

/**
 * The set of all distinct categories represented by the registry. Useful
 * for palette UIs that group skills by section.
 */
export function listCategories(): readonly WotannSkillCategory[] {
  const seen = new Set<WotannSkillCategory>();
  for (const skill of WOTANN_SKILLS) {
    seen.add(skill.category);
  }
  return [...seen].sort();
}

/**
 * Total count of registered skills. Stable across releases unless a
 * skill is intentionally added/removed; callers can use this for a
 * lightweight registry-version check in tests.
 */
export const WOTANN_SKILL_COUNT: number = WOTANN_SKILLS.length;
