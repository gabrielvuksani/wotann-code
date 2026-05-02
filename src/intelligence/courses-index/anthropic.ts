/**
 * Anthropic courses index —
 * https://github.com/anthropics/courses metadata only.
 *
 * WHAT
 *   Typed catalog of Anthropic's official courses (Prompt Engineering,
 *   MCP, Evaluations, Agents) with topic + difficulty metadata. Used
 *   by WOTANN's onboarding + skill-discovery to point users at
 *   primary educational sources rather than reimplementing curricula.
 *
 * WHY
 *   When users hit gaps in their understanding (eval, prompt eng,
 *   tool-use, MCP), the right answer is "go read the official course".
 *   This index makes that lookup typed and offline-available.
 *
 * QUALITY BARS
 *   QB #6  honest stubs — `findCourse` returns `null` when no match.
 *   QB #7  zero module-level state.
 */

// ── Types ─────────────────────────────────────────────────

export type CourseDifficulty = "intro" | "intermediate" | "advanced";
export type CourseTopic =
  | "prompt-engineering"
  | "mcp"
  | "evaluations"
  | "agents"
  | "tool-use"
  | "real-world-prompting";

export interface Course {
  readonly slug: string;
  readonly title: string;
  readonly topic: CourseTopic;
  readonly difficulty: CourseDifficulty;
  readonly summary: string;
  readonly url: string;
}

// ── Catalog ───────────────────────────────────────────────

export const ANTHROPIC_COURSES: readonly Course[] = [
  {
    slug: "anthropic-api-fundamentals",
    title: "Anthropic API Fundamentals",
    topic: "prompt-engineering",
    difficulty: "intro",
    summary:
      "API setup, message structure, parameters, streaming, multimodal inputs, and the basics of working with Claude.",
    url: "https://github.com/anthropics/courses/tree/master/anthropic_api_fundamentals",
  },
  {
    slug: "prompt-engineering-interactive-tutorial",
    title: "Prompt Engineering Interactive Tutorial",
    topic: "prompt-engineering",
    difficulty: "intro",
    summary:
      "Hands-on Jupyter tutorial covering structure, role prompting, examples, chain-of-thought, and edge cases.",
    url: "https://github.com/anthropics/courses/tree/master/prompt_engineering_interactive_tutorial",
  },
  {
    slug: "real-world-prompting",
    title: "Real World Prompting",
    topic: "real-world-prompting",
    difficulty: "intermediate",
    summary:
      "Production prompting techniques: chat-based prompting, summarization, classification, evaluation, and complex use cases.",
    url: "https://github.com/anthropics/courses/tree/master/real_world_prompting",
  },
  {
    slug: "prompt-evaluations",
    title: "Prompt Evaluations",
    topic: "evaluations",
    difficulty: "intermediate",
    summary:
      "Building evaluations for prompts: golden datasets, model-graded rubrics, regression testing, statistical methods.",
    url: "https://github.com/anthropics/courses/tree/master/prompt_evaluations",
  },
  {
    slug: "tool-use",
    title: "Tool Use with Claude",
    topic: "tool-use",
    difficulty: "intermediate",
    summary:
      "Tool definitions, parallel tool calls, tool-use loops, JSON schema, and practical patterns for agents.",
    url: "https://github.com/anthropics/courses/tree/master/tool_use",
  },
  {
    slug: "model-context-protocol",
    title: "Introduction to Model Context Protocol",
    topic: "mcp",
    difficulty: "intermediate",
    summary:
      "MCP server/client architecture, building servers in Python, stdio + SSE transport, and integrating with Claude.",
    url: "https://github.com/anthropics/courses/tree/master/model_context_protocol",
  },
  {
    slug: "building-with-claude-agents",
    title: "Building with Claude — Agents",
    topic: "agents",
    difficulty: "advanced",
    summary:
      "Agent architectures: ReAct loops, planning, multi-agent orchestration, autonomous coding patterns.",
    url: "https://github.com/anthropics/courses/tree/master/building_with_claude",
  },
];

// ── Lookups ───────────────────────────────────────────────

/** Find a course by exact slug match. Returns `null` if unknown. */
export function findCourse(slug: string): Course | null {
  if (typeof slug !== "string" || slug.length === 0) return null;
  const found = ANTHROPIC_COURSES.find((c) => c.slug === slug);
  return found ?? null;
}

/** All courses for a topic. */
export function coursesByTopic(t: CourseTopic): readonly Course[] {
  return ANTHROPIC_COURSES.filter((c) => c.topic === t);
}

/** All courses at or below a difficulty level. */
export function coursesUpToDifficulty(d: CourseDifficulty): readonly Course[] {
  const order: Record<CourseDifficulty, number> = {
    intro: 0,
    intermediate: 1,
    advanced: 2,
  };
  const cap = order[d];
  return ANTHROPIC_COURSES.filter((c) => order[c.difficulty] <= cap);
}

/** Recommend a learning order: intro -> intermediate -> advanced, stable within. */
export function recommendedOrder(): readonly Course[] {
  const order: Record<CourseDifficulty, number> = {
    intro: 0,
    intermediate: 1,
    advanced: 2,
  };
  return [...ANTHROPIC_COURSES].sort((a, b) => order[a.difficulty] - order[b.difficulty]);
}
