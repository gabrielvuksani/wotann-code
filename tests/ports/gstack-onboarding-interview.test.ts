/**
 * Tests for src/ports/gstack-onboarding-interview.ts.
 *
 * Exercises the engine through a scripted AskUserQuestion adapter and
 * verifies:
 *   - both modes run end-to-end with all questions
 *   - vague answers trigger ONE push-back follow-up
 *   - "skip" on skippable questions advances without storing
 *   - red-flag keywords trigger push-back even when answer is long
 *   - impatience-limit ends the push-back cycle and respects user
 *   - abort (null) returns {ok:false} with a partial answer list
 *   - deriveAssignment, shouldPushBack, buildPushBackPrompt are pure
 *   - frozen DEFAULT_*_QUESTIONS are non-empty
 */

import { describe, it, expect } from "vitest";
import {
  runInterview,
  shouldPushBack,
  buildPushBackPrompt,
  deriveAssignment,
  DEFAULT_STARTUP_QUESTIONS,
  DEFAULT_BUILDER_QUESTIONS,
  DEFAULT_QUESTION_LIBRARY,
  type AskUserQuestion,
  type InterviewQuestion,
  type QuestionLibrary,
} from "../../src/ports/gstack-onboarding-interview.js";

// ── Helpers ─────────────────────────────────────────────────

/**
 * Build a scripted adapter that returns answers in order. Used to
 * simulate a user.
 */
function scriptedAsker(answers: readonly (string | null)[]): {
  ask: AskUserQuestion;
  prompts: string[];
  remaining: () => number;
} {
  let i = 0;
  const prompts: string[] = [];
  const ask: AskUserQuestion = async (q) => {
    prompts.push(q.prompt);
    if (i >= answers.length) return null;
    const a = answers[i];
    i += 1;
    return a ?? null;
  };
  return { ask, prompts, remaining: () => answers.length - i };
}

// ── Default library shape ───────────────────────────────────

describe("gstack-onboarding-interview: default library", () => {
  it("startup mode has 6 forcing questions", () => {
    expect(DEFAULT_STARTUP_QUESTIONS.length).toBe(6);
    for (const q of DEFAULT_STARTUP_QUESTIONS) {
      expect(q.id).toMatch(/^[a-z_]+$/);
      expect(q.prompt.length).toBeGreaterThan(10);
    }
  });

  it("builder mode has 5 generative questions", () => {
    expect(DEFAULT_BUILDER_QUESTIONS.length).toBe(5);
  });

  it("library is frozen (QB#7 — immutability)", () => {
    expect(Object.isFrozen(DEFAULT_QUESTION_LIBRARY)).toBe(true);
    expect(Object.isFrozen(DEFAULT_STARTUP_QUESTIONS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_BUILDER_QUESTIONS)).toBe(true);
  });
});

// ── shouldPushBack pure logic ───────────────────────────────

describe("gstack-onboarding-interview: shouldPushBack", () => {
  const q: InterviewQuestion = {
    id: "test",
    prompt: "p",
    pushFor: "specifics",
    redFlags: ["interesting"],
    skippable: false,
  };

  it("returns false for empty (treated as skip, not vague)", () => {
    expect(shouldPushBack("", q, 20)).toBe(false);
    expect(shouldPushBack("   ", q, 20)).toBe(false);
  });

  it("returns true for short answers", () => {
    expect(shouldPushBack("idk", q, 20)).toBe(true);
  });

  it("returns false for long, specific answers without red flags", () => {
    expect(
      shouldPushBack(
        "Sarah at Acme Corp, ops manager, pays $200/mo for the existing tool",
        q,
        20,
      ),
    ).toBe(false);
  });

  it("returns true when a red-flag keyword appears, even in long answers", () => {
    expect(
      shouldPushBack(
        "everyone I talked to said it was interesting and they would consider it",
        q,
        20,
      ),
    ).toBe(true);
  });

  it("respects custom threshold", () => {
    expect(shouldPushBack("a real solid answer here", q, 10)).toBe(false);
    expect(shouldPushBack("a real solid answer here", q, 100)).toBe(true);
  });
});

// ── buildPushBackPrompt ─────────────────────────────────────

describe("gstack-onboarding-interview: buildPushBackPrompt", () => {
  it("echoes the user's answer back to them", () => {
    const q: InterviewQuestion = {
      id: "x",
      prompt: "p",
      pushFor: "a real person",
      redFlags: [],
      skippable: false,
    };
    const out = buildPushBackPrompt(q, "users");
    expect(out).toContain("users");
    expect(out).toContain("a real person");
  });

  it("truncates long user answers to a quotable snippet", () => {
    const q: InterviewQuestion = {
      id: "x",
      prompt: "p",
      pushFor: "specifics",
      redFlags: [],
      skippable: false,
    };
    const long = "a".repeat(200);
    const out = buildPushBackPrompt(q, long);
    expect(out.length).toBeLessThan(200);
    expect(out).toContain("...");
  });

  it("mentions the skip escape hatch", () => {
    const q: InterviewQuestion = {
      id: "x",
      prompt: "p",
      pushFor: "specifics",
      redFlags: [],
      skippable: true,
    };
    expect(buildPushBackPrompt(q, "thing")).toContain("skip");
  });
});

// ── deriveAssignment ────────────────────────────────────────

describe("gstack-onboarding-interview: deriveAssignment", () => {
  it("startup mode: builds a wedge+target assignment when both exist", () => {
    const out = deriveAssignment("startup", [
      { questionId: "target_user", answer: "Maria, head of ops at LogisticsCo", pushedBack: false },
      { questionId: "wedge", answer: "a weekly Slack digest of stale POs", pushedBack: false },
    ]);
    expect(out).toContain("Maria");
    expect(out).toContain("weekly Slack digest");
  });

  it("startup mode: target only", () => {
    const out = deriveAssignment("startup", [
      { questionId: "target_user", answer: "Maria at LogisticsCo", pushedBack: false },
    ]);
    expect(out).toContain("Maria");
    expect(out.toLowerCase()).toContain("call");
  });

  it("startup mode: fallback when no key answers", () => {
    const out = deriveAssignment("startup", [
      { questionId: "demand", answer: "some text", pushedBack: false },
    ]);
    expect(out.toLowerCase()).toContain("specific person");
  });

  it("builder mode: uses fastest_path", () => {
    const out = deriveAssignment("builder", [
      { questionId: "fastest_path", answer: "wire the kbd shortcut to launch the agent", pushedBack: false },
    ]);
    expect(out).toContain("wire the kbd shortcut");
  });

  it("builder mode: fallback", () => {
    const out = deriveAssignment("builder", []);
    expect(out.toLowerCase()).toContain("whoa");
  });

  it("truncates long substrings in the assignment", () => {
    const out = deriveAssignment("startup", [
      { questionId: "target_user", answer: "x".repeat(200), pushedBack: false },
      { questionId: "wedge", answer: "y".repeat(200), pushedBack: false },
    ]);
    expect(out.length).toBeLessThan(300);
    expect(out).toContain("...");
  });
});

// ── runInterview end-to-end ─────────────────────────────────

describe("gstack-onboarding-interview: runInterview", () => {
  it("completes a startup interview when answers are specific", async () => {
    const { ask } = scriptedAsker([
      "A customer paid me $1000 in pre-orders within two days",
      "They duct-tape a Notion board to a Zapier flow that breaks weekly",
      "Maria, head of ops at LogisticsCo, gets fired if reports are late",
      "Weekly automated digest of stale invoices, shipped via email",
      "I watched a customer paste data into ChatGPT then copy it back into the form",
      "AI agents will own more workflows, our queue becomes more valuable",
    ]);
    const result = await runInterview("startup", ask);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.mode).toBe("startup");
      expect(result.answers.length).toBe(6);
      expect(result.assignment.length).toBeGreaterThan(10);
    }
  });

  it("returns ok:false with the right reason when user aborts", async () => {
    const { ask } = scriptedAsker(["A specific answer here that is plenty long", null]);
    const result = await runInterview("startup", ask);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("aborted");
      expect(result.partial.length).toBe(1);
    }
  });

  it("triggers a push-back follow-up for a vague short answer", async () => {
    // 6 startup questions. First is vague → 1 followup → 7 prompts total.
    // Script has 7 entries: q0, q0-followup, q1, q2, q3, q4, q5.
    const { ask, prompts } = scriptedAsker([
      "idk",
      "Maria at LogisticsCo paid us $500 last week as a deposit",
      "current workaround is a Notion-to-Zapier setup, breaks weekly",
      "Maria, head of ops at LogisticsCo, gets blamed for late reports",
      "weekly Slack digest of stale invoices, ships next Friday",
      "watched a user copy data manually for twenty minutes one time",
      "agents own more workflows, our priority queue gets more valuable",
    ]);
    const result = await runInterview("startup", ask);
    expect(result.ok).toBe(true);
    // Push-back should have been triggered on Q1 → an extra prompt fires
    expect(prompts.length).toBeGreaterThan(DEFAULT_STARTUP_QUESTIONS.length);
    if (result.ok) {
      const demand = result.answers.find((a) => a.questionId === "demand");
      expect(demand?.pushedBack).toBe(true);
    }
  });

  it("allows skip on skippable questions", async () => {
    const skipQ: InterviewQuestion = {
      id: "skippable_one",
      prompt: "May I skip?",
      pushFor: "anything",
      redFlags: [],
      skippable: true,
    };
    const library: QuestionLibrary = { startup: [skipQ], builder: [skipQ] };
    const { ask } = scriptedAsker(["skip"]);
    const result = await runInterview("builder", ask, { library });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("no answers");
    }
  });

  it("rejects empty library honestly", async () => {
    const empty: QuestionLibrary = { startup: [], builder: [] };
    const { ask } = scriptedAsker([]);
    const result = await runInterview("startup", ask, { library: empty });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("empty");
    }
  });

  it("propagates adapter errors as ok:false (no throw)", async () => {
    const ask: AskUserQuestion = async () => {
      throw new Error("network down");
    };
    const result = await runInterview("startup", ask);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("network down");
    }
  });

  it("respects impatience limit and stops pushing after N vague answers", async () => {
    // 6 questions in startup mode. q0 vague → followup (consecutive=1, <2).
    // q1 vague → consecutive=2, hits limit, no followup. q2..q5 same.
    // Total prompts: 1(q0) + 1(q0-followup) + 5(q1..q5) = 7.
    const { ask, prompts } = scriptedAsker([
      "short1",
      "answer is now long enough to be specific past threshold",
      "short2",
      "short3",
      "short4",
      "short5",
      "short6",
    ]);
    const result = await runInterview("startup", ask, { impatienceLimit: 2 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(prompts.length).toBe(7);
      expect(result.answers.length).toBe(6);
    }
  });

  it("uses the followup answer when it's longer than the original", async () => {
    const { ask } = scriptedAsker([
      "short",
      "this is a much longer answer that contains real specifics about the user",
      "the workaround is a manual notion board updated weekly",
      "Maria the ops manager at LogisticsCo",
      "weekly invoice digest, shipped via email",
      "watched user copy data for 20 minutes by hand",
      "agents own more workflow, queue gets more valuable",
    ]);
    const result = await runInterview("startup", ask);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const demand = result.answers.find((a) => a.questionId === "demand");
      expect(demand?.answer).toContain("much longer answer");
      expect(demand?.pushedBack).toBe(true);
    }
  });

  it("does not store skipped (empty) answers", async () => {
    const optionalQs: readonly InterviewQuestion[] = [
      {
        id: "a",
        prompt: "Q A",
        pushFor: "x",
        redFlags: [],
        skippable: true,
      },
      {
        id: "b",
        prompt: "Q B",
        pushFor: "x",
        redFlags: [],
        skippable: false,
      },
    ];
    const lib: QuestionLibrary = { startup: optionalQs, builder: optionalQs };
    const { ask } = scriptedAsker([
      "skip",
      "this is a long, specific answer about something real",
    ]);
    const result = await runInterview("startup", ask, { library: lib });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.answers.length).toBe(1);
      expect(result.answers[0]?.questionId).toBe("b");
    }
  });

  it("aborts mid-followup return ok:false", async () => {
    const { ask } = scriptedAsker(["idk", null]);
    const result = await runInterview("startup", ask);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("aborted");
    }
  });
});
