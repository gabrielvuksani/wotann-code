/**
 * Devika engineer-plan — port of stitionai/devika
 * (https://github.com/stitionai/devika) autonomous-engineer planning shape.
 *
 * WHAT
 *   A pure function that, given a project goal and an injected LLM,
 *   produces a structured engineering plan with phases, tasks, and
 *   acceptance criteria. No execution — pure planning artifact.
 *
 * WHY
 *   Devika's value proposition is not the planner, it's the SHAPE of the
 *   plan: phases ("setup", "implement", "test", "review") with
 *   acceptance criteria the agent can later self-verify. Encoding the
 *   shape as a typed structure means downstream tools (verifier, test
 *   harness, scheduler) can consume it without re-parsing prose.
 *
 * QUALITY BARS
 *   QB #6  honest stub — when no LLM is supplied, the fixture returns
 *          a deterministic plan derived from the goal string.
 *   QB #7  zero module-level state.
 *   QB #13 no env reads.
 */

// ── Types ─────────────────────────────────────────────────

export type PhaseKind = "setup" | "implement" | "test" | "review" | "deploy";

export interface PlanTask {
  readonly id: string;
  readonly description: string;
  readonly acceptanceCriteria: readonly string[];
}

export interface PlanPhase {
  readonly kind: PhaseKind;
  readonly title: string;
  readonly tasks: readonly PlanTask[];
}

export interface EngineerPlan {
  readonly goal: string;
  readonly phases: readonly PlanPhase[];
  readonly risks: readonly string[];
}

export interface PlanOptions {
  /**
   * LLM hook. Receives a structured prompt; must return a JSON string
   * shaped like EngineerPlan (the parsing happens in this module).
   * If omitted, the fixture deterministic plan is used.
   */
  readonly llm?: (prompt: string) => Promise<string> | string;
}

// ── Fixture plan (honest stub per QB #6) ──────────────────

function fixturePlan(goal: string): EngineerPlan {
  return {
    goal,
    phases: [
      {
        kind: "setup",
        title: "Setup",
        tasks: [
          {
            id: "setup-1",
            description: `Create scaffold for: ${goal}`,
            acceptanceCriteria: ["Project compiles", "Lint passes"],
          },
        ],
      },
      {
        kind: "implement",
        title: "Implement",
        tasks: [
          {
            id: "impl-1",
            description: `Implement core functionality for: ${goal}`,
            acceptanceCriteria: ["All exported functions have types", "Public API matches spec"],
          },
        ],
      },
      {
        kind: "test",
        title: "Test",
        tasks: [
          {
            id: "test-1",
            description: "Add unit tests covering happy path + edge cases",
            acceptanceCriteria: ["Coverage >= 80%", "Tests run in CI"],
          },
        ],
      },
      {
        kind: "review",
        title: "Review",
        tasks: [
          {
            id: "review-1",
            description: "Self-review for security, immutability, error handling",
            acceptanceCriteria: ["No unhandled errors", "No hardcoded secrets"],
          },
        ],
      },
    ],
    risks: ["Underspecified goal", "Missing acceptance criteria"],
  };
}

// ── Public API ────────────────────────────────────────────

/**
 * Generate an engineering plan for a goal. When no LLM is supplied,
 * returns a deterministic fixture plan. When an LLM IS supplied, calls
 * it and parses its JSON output; falls back to the fixture if parsing
 * fails (with a `risks` entry recording the parse error).
 */
export async function generateEngineerPlan(
  goal: string,
  options: PlanOptions = {},
): Promise<EngineerPlan> {
  if (goal.trim().length === 0) {
    throw new Error("generateEngineerPlan: goal is empty");
  }

  if (!options.llm) {
    return fixturePlan(goal);
  }

  const prompt = [
    "You are an engineering planner. Produce a JSON object matching this TS type:",
    "type EngineerPlan = { goal: string; phases: { kind: 'setup'|'implement'|'test'|'review'|'deploy', title: string, tasks: { id: string, description: string, acceptanceCriteria: string[] }[] }[]; risks: string[] }",
    `Goal: ${goal}`,
    "Return ONLY the JSON; no prose.",
  ].join("\n");

  const raw = await options.llm(prompt);
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isPlanShape(parsed)) {
      const fb = fixturePlan(goal);
      return {
        ...fb,
        risks: [...fb.risks, "LLM response did not match plan shape; used fixture"],
      };
    }
    return parsed;
  } catch (err) {
    const fb = fixturePlan(goal);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ...fb,
      risks: [...fb.risks, `LLM JSON parse error: ${msg}`],
    };
  }
}

/** Structural type guard for EngineerPlan. */
function isPlanShape(v: unknown): v is EngineerPlan {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o["goal"] === "string" && Array.isArray(o["phases"]) && Array.isArray(o["risks"]);
}
