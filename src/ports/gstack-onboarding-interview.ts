/**
 * gstack Onboarding Interview — port of the YC office-hours
 * forcing-questions interview pattern from
 * github.com/garrytan/gstack/office-hours/SKILL.md.
 *
 * WHAT
 *   gstack's /office-hours skill runs a structured interview that
 *   refuses to answer until each question has a *specific, evidence-
 *   based, uncomfortable* answer. Two modes:
 *     1. Startup mode  — six forcing questions about demand, status
 *        quo, target user, narrowest wedge, observation, future-fit.
 *     2. Builder mode  — generative questions about delight,
 *        audience, fastest-path-to-show, adjacent ideas, 10x vision.
 *
 *   This module ports the interview engine — NOT the prompt-injection
 *   chatter. The "shape" — modes, ordered questions per stage, smart-
 *   skip, escape-hatch after impatience, mandatory final assignment —
 *   is what's reusable. WOTANN can run this for: developer onboarding
 *   to a new project ("what are you actually trying to ship?"), session
 *   warm-up before a long agent run, or a `/wotann onboard` flow at
 *   first launch.
 *
 *   The port is pure-TS, dependency-free, framework-agnostic. The
 *   caller plugs in an `AskUserQuestion` adapter (CLI prompts, MCP
 *   tool, web form — whatever surface the host provides) and the
 *   engine drives the conversation deterministically. The output is a
 *   structured `InterviewResult` — every answer captured with its
 *   question id, plus a generated assignment.
 *
 * WHY (leverage)
 *   - WOTANN already has a first-launch onboarding flow in `src/cli/
 *     onboarding-screens/` but it's API-key / model-selection only.
 *     There's no equivalent of "what are you actually building, who
 *     for, narrowest version that ships this week?" — the questions
 *     that separate a good agent run from a wasted one.
 *   - Same skill ports cleanly into our `intent/` pipeline as a
 *     warm-up before launching a multi-step plan. Captures intent
 *     specificity before the agent starts editing.
 *
 * QUALITY BARS
 *   QB#3  honest stub: returns {ok:false, reason} when the user
 *         aborts; never silently completes.
 *   QB#7  zero module-globals. State threaded explicitly. The default
 *         question library is exported but constructed per call.
 *   QB#10 errors from the AskUserQuestion adapter propagate verbatim.
 *   QB#13 zero process.env reads.
 *   QB#19 every export is exercised by tests.
 *
 * Reference: research/gstack-garrytan/office-hours/SKILL.md
 */

// ── Types ───────────────────────────────────────────────────

export type InterviewMode = "startup" | "builder";

export interface InterviewQuestion {
  /** Stable ID — used as a key in the results map. */
  readonly id: string;
  /** Plain-language prompt for the user. */
  readonly prompt: string;
  /** A hint of what specificity to push for ("name a real person, not 'users'"). */
  readonly pushFor: string;
  /** Red flags that should trigger a follow-up push. */
  readonly redFlags: readonly string[];
  /** If true, the engine will allow the user to skip with "skip". */
  readonly skippable: boolean;
}

export interface QuestionLibrary {
  readonly startup: readonly InterviewQuestion[];
  readonly builder: readonly InterviewQuestion[];
}

/**
 * The host-supplied adapter that asks the user a question and returns
 * the answer. Pure async — no streaming, no partials. Callers handle
 * cancellation themselves; returning `null` signals an abort.
 */
export type AskUserQuestion = (
  question: InterviewQuestion,
  context: {
    readonly mode: InterviewMode;
    readonly indexInMode: number;
    readonly totalInMode: number;
  },
) => Promise<string | null>;

export interface InterviewOptions {
  /** Override the default question library for tests / custom flows. */
  readonly library?: QuestionLibrary;
  /**
   * Treat any answer this short (after trim) as a "vague" answer that
   * triggers ONE follow-up push for specificity. Default 20.
   */
  readonly vagueThresholdChars?: number;
  /**
   * After this many vague answers in a row, allow the user to bail
   * out instead of forcing more questions. Default 3.
   */
  readonly impatienceLimit?: number;
}

export interface AnsweredQuestion {
  readonly questionId: string;
  readonly answer: string;
  /** Whether the engine pushed back for specificity at least once. */
  readonly pushedBack: boolean;
}

export type InterviewResult =
  | {
      readonly ok: true;
      readonly mode: InterviewMode;
      readonly answers: readonly AnsweredQuestion[];
      /** A concrete next-step suggestion derived from the answers. */
      readonly assignment: string;
    }
  | { readonly ok: false; readonly reason: string; readonly partial: readonly AnsweredQuestion[] };

// ── Default question library ────────────────────────────────

/**
 * The six forcing questions from gstack's startup mode. Each is the
 * "shape" of the question — caller can swap in different wording via
 * `InterviewOptions.library`.
 */
export const DEFAULT_STARTUP_QUESTIONS: readonly InterviewQuestion[] = Object.freeze([
  Object.freeze({
    id: "demand",
    prompt: "What's the strongest evidence that someone actually wants this?",
    pushFor: "specific behavior: someone paying, using it daily, asking when it ships",
    redFlags: ["interesting", "people like", "waitlist", "vcs are excited"],
    skippable: false,
  }),
  Object.freeze({
    id: "status_quo",
    prompt: "What are users doing right now to solve this problem, even badly?",
    pushFor: "a specific workflow, hours spent, dollars wasted",
    redFlags: ["nothing", "no solution exists"],
    skippable: false,
  }),
  Object.freeze({
    id: "target_user",
    prompt: "Name the actual human who needs this most. Title, company, daily pain.",
    pushFor: "a name and a role, not a category",
    redFlags: ["enterprises", "users", "smbs", "everyone"],
    skippable: false,
  }),
  Object.freeze({
    id: "wedge",
    prompt: "What's the smallest version someone would pay for THIS WEEK?",
    pushFor: "one feature, one workflow, shippable in days",
    redFlags: ["full platform", "everything", "we need to build the entire"],
    skippable: false,
  }),
  Object.freeze({
    id: "observation",
    prompt: "Have you watched someone use this without helping them? What surprised you?",
    pushFor: "a specific surprise that contradicted your assumptions",
    redFlags: ["survey", "demo calls", "as expected", "nothing surprising"],
    skippable: true,
  }),
  Object.freeze({
    id: "future_fit",
    prompt: "If the world looks different in 3 years, does your product become more essential?",
    pushFor: "a specific claim about how users' world changes",
    redFlags: ["market is growing", "ai keeps getting better"],
    skippable: true,
  }),
]);

/** Builder mode — generative questions, not interrogative. */
export const DEFAULT_BUILDER_QUESTIONS: readonly InterviewQuestion[] = Object.freeze([
  Object.freeze({
    id: "coolest_version",
    prompt: "What's the coolest version of this? What would make it delightful?",
    pushFor: "the version you'd actually want to show people",
    redFlags: [],
    skippable: false,
  }),
  Object.freeze({
    id: "audience",
    prompt: "Who would you show this to? What would make them say 'whoa'?",
    pushFor: "name a real person, not a category",
    redFlags: ["everyone", "anyone interested"],
    skippable: false,
  }),
  Object.freeze({
    id: "fastest_path",
    prompt: "What's the fastest path to something you can actually use or share?",
    pushFor: "a concrete first build step you could do today",
    redFlags: ["first I need to", "before I can ship i have to"],
    skippable: false,
  }),
  Object.freeze({
    id: "nearest_thing",
    prompt: "What existing thing is closest to this, and how is yours different?",
    pushFor: "a specific product and a specific delta",
    redFlags: ["nothing like it", "no competition"],
    skippable: true,
  }),
  Object.freeze({
    id: "ten_x",
    prompt: "What would you add with unlimited time? What's the 10x version?",
    pushFor: "name one feature that would change the whole thing",
    redFlags: ["just polish", "make it better"],
    skippable: true,
  }),
]);

export const DEFAULT_QUESTION_LIBRARY: QuestionLibrary = Object.freeze({
  startup: DEFAULT_STARTUP_QUESTIONS,
  builder: DEFAULT_BUILDER_QUESTIONS,
});

// ── Push-for-specificity logic ──────────────────────────────

/**
 * Decide whether the answer is "vague enough" to warrant a push for
 * specificity. Pure function — pure substring matching, no env reads,
 * no LLM calls. Caller can swap in their own classifier by passing a
 * different `vagueThresholdChars`.
 */
export function shouldPushBack(
  answer: string,
  question: InterviewQuestion,
  vagueThresholdChars: number,
): boolean {
  const trimmed = answer.trim();
  if (trimmed.length === 0) return false; // Empty = skip, not vague
  if (trimmed.length < vagueThresholdChars) return true;
  const lower = trimmed.toLowerCase();
  for (const flag of question.redFlags) {
    if (lower.includes(flag.toLowerCase())) return true;
  }
  return false;
}

/**
 * Generate a push-back follow-up question that echoes the user's words
 * back at them, in the gstack voice (specific, uncomfortable, no
 * filler). Pure function.
 */
export function buildPushBackPrompt(
  originalQuestion: InterviewQuestion,
  userAnswer: string,
): string {
  const echoed = userAnswer.trim();
  const snippet = echoed.length > 60 ? `${echoed.slice(0, 57)}...` : echoed;
  return (
    `You said: "${snippet}". ` +
    `Push harder — ${originalQuestion.pushFor}. ` +
    `(Or reply 'skip' to move on.)`
  );
}

// ── Assignment derivation ───────────────────────────────────

/**
 * Build a one-line concrete assignment from the answered questions.
 * Honors gstack's "every session ends with a concrete real-world
 * action" rule. Pure function — derives the assignment from the
 * answers, never invents new facts.
 */
export function deriveAssignment(
  mode: InterviewMode,
  answers: readonly AnsweredQuestion[],
): string {
  const byId = new Map(answers.map((a) => [a.questionId, a.answer.trim()]));
  if (mode === "startup") {
    const target = byId.get("target_user");
    const wedge = byId.get("wedge");
    if (target && wedge) {
      return `Ship the wedge — "${truncate(wedge, 60)}" — to "${truncate(target, 40)}" this week and see if they'll pay.`;
    }
    if (target) {
      return `Get on a call with "${truncate(target, 40)}" and watch them attempt the workflow without help.`;
    }
    return "Name one specific person who needs this and write down their workflow in detail.";
  }
  // builder mode
  const fastest = byId.get("fastest_path");
  const audience = byId.get("audience");
  if (fastest) {
    return `Ship the fastest path — "${truncate(fastest, 60)}" — this weekend.`;
  }
  if (audience) {
    return `Build a 10-minute demo and show it to "${truncate(audience, 40)}".`;
  }
  return "Pick the one feature that would make someone say 'whoa' and ship it first.";
}

function truncate(s: string, maxLen: number): string {
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 3)}...`;
}

// ── Core interview engine ───────────────────────────────────

/**
 * Run the interview. Drives the AskUserQuestion adapter through every
 * question in the chosen mode, applies one follow-up push when an
 * answer is vague, respects skip + abort.
 *
 * Never throws — all errors flow through `InterviewResult.ok=false`.
 * The host supplies the I/O surface; this engine is pure logic +
 * deterministic state.
 */
export async function runInterview(
  mode: InterviewMode,
  ask: AskUserQuestion,
  options: InterviewOptions = {},
): Promise<InterviewResult> {
  const library = options.library ?? DEFAULT_QUESTION_LIBRARY;
  const vagueThreshold = options.vagueThresholdChars ?? 20;
  const impatienceLimit = options.impatienceLimit ?? 3;

  const questions = mode === "startup" ? library.startup : library.builder;
  if (questions.length === 0) {
    return { ok: false, reason: "question library is empty for this mode", partial: [] };
  }

  const answers: AnsweredQuestion[] = [];
  let consecutiveVague = 0;

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    if (!q) continue;
    let answerText: string | null;
    try {
      answerText = await ask(q, { mode, indexInMode: i, totalInMode: questions.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: `ask adapter threw on ${q.id}: ${msg}`, partial: answers };
    }
    if (answerText === null) {
      return { ok: false, reason: `user aborted at question ${q.id}`, partial: answers };
    }

    const trimmed = answerText.trim();
    // Skip on explicit "skip" keyword if question allows it
    if (q.skippable && trimmed.toLowerCase() === "skip") {
      continue;
    }

    let pushedBack = false;
    if (shouldPushBack(answerText, q, vagueThreshold)) {
      pushedBack = true;
      consecutiveVague += 1;
      if (consecutiveVague >= impatienceLimit) {
        // gstack's escape-hatch: respect impatience after N pushes.
        // Record the original answer as-is, move on.
        if (trimmed.length > 0) {
          answers.push({ questionId: q.id, answer: trimmed, pushedBack });
        }
        continue;
      }
      const followUp: InterviewQuestion = {
        ...q,
        id: `${q.id}__followup`,
        prompt: buildPushBackPrompt(q, answerText),
      };
      let pushed: string | null;
      try {
        pushed = await ask(followUp, { mode, indexInMode: i, totalInMode: questions.length });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          reason: `ask adapter threw on ${q.id} followup: ${msg}`,
          partial: answers,
        };
      }
      if (pushed === null) {
        return { ok: false, reason: `user aborted on ${q.id} followup`, partial: answers };
      }
      const pushedTrimmed = pushed.trim();
      if (q.skippable && pushedTrimmed.toLowerCase() === "skip") {
        continue;
      }
      // Use the followup answer if it adds anything, otherwise stick with the original.
      const finalAnswer = pushedTrimmed.length > trimmed.length ? pushedTrimmed : trimmed;
      if (finalAnswer.length > 0) {
        answers.push({ questionId: q.id, answer: finalAnswer, pushedBack });
      }
    } else {
      consecutiveVague = 0;
      if (trimmed.length > 0) {
        answers.push({ questionId: q.id, answer: trimmed, pushedBack });
      }
    }
  }

  if (answers.length === 0) {
    return { ok: false, reason: "no answers captured", partial: [] };
  }

  const assignment = deriveAssignment(mode, answers);
  return { ok: true, mode, answers, assignment };
}
