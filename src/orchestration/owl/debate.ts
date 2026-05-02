/**
 * OWL debate — port of camel-ai/owl
 * (https://github.com/camel-ai/owl) multi-role debate pattern.
 *
 * WHAT
 *   2-3 typed Debaters argue a question over N rebuttal turns. After
 *   the rebuttal phase, a Judge collapses the transcript to a final
 *   consensus + dissenting opinions. Provider-agnostic: the caller
 *   supplies an LLM-shaped function for each Debater and Judge. If
 *   omitted, an honest fixture LLM is used.
 *
 * WHY
 *   WOTANN already has Council (n-of-m majority over a single round)
 *   and Arena (head-to-head). A real DEBATE — multiple turns where
 *   speakers see each other's arguments and rebut — is the missing
 *   shape. OWL's design is the cleanest extant example.
 *
 * QUALITY BARS
 *   QB #6  honest stub LLM — when no LLM is supplied, the fixture
 *          returns a deterministic string that includes the prompt
 *          prefix; tests can assert on the literal output.
 *   QB #7  zero module-level state.
 *   QB #13 no env reads.
 */

// ── Types ─────────────────────────────────────────────────

export interface Debater {
  readonly id: string;
  readonly stance: string;
  /** Per-turn LLM. If omitted, a deterministic fixture is used. */
  readonly llm?: (prompt: string) => Promise<string> | string;
}

export interface DebateTranscriptEntry {
  readonly turn: number;
  readonly debaterId: string;
  readonly text: string;
}

export interface DebateOutcome {
  readonly question: string;
  readonly transcript: readonly DebateTranscriptEntry[];
  readonly consensus: string;
  readonly dissents: readonly string[];
}

export interface DebateOptions {
  readonly rebuttalTurns?: number;
  /** Judge that collapses the transcript. Fixture used if omitted. */
  readonly judge?: (
    question: string,
    transcript: readonly DebateTranscriptEntry[],
  ) =>
    | Promise<{ consensus: string; dissents: readonly string[] }>
    | {
        consensus: string;
        dissents: readonly string[];
      };
}

// ── Fixture LLMs (honest stubs per QB #6) ─────────────────

function fixtureDebaterLLM(prompt: string): string {
  // Deterministic so tests can assert on it.
  return `[fixture-debater] ${prompt.slice(0, 64)}`;
}

function fixtureJudge(
  question: string,
  transcript: readonly DebateTranscriptEntry[],
): { consensus: string; dissents: readonly string[] } {
  if (transcript.length === 0) {
    return { consensus: `No debate took place for: ${question}`, dissents: [] };
  }
  // The "majority" in the fixture is whichever debater spoke first.
  const first = transcript[0];
  const consensus = first
    ? `[fixture-consensus] ${question} -> ${first.debaterId}: ${first.text}`
    : `[fixture-consensus] ${question}`;
  const dissents = transcript
    .filter((t) => first === undefined || t.debaterId !== first.debaterId)
    .map((t) => `${t.debaterId}: ${t.text}`);
  return { consensus, dissents };
}

// ── Debate ────────────────────────────────────────────────

/**
 * Run a debate with the given debaters over `rebuttalTurns` rounds and
 * collapse the transcript via the judge. 2-3 debaters; outside that
 * range throws a clear error.
 */
export async function runDebate(
  debaters: readonly Debater[],
  question: string,
  options: DebateOptions = {},
): Promise<DebateOutcome> {
  if (debaters.length < 2 || debaters.length > 3) {
    throw new Error(`Debate requires 2-3 debaters, got ${debaters.length}`);
  }
  const rebuttalTurns = options.rebuttalTurns ?? 2;
  if (rebuttalTurns < 1) {
    throw new Error(`rebuttalTurns must be >= 1, got ${rebuttalTurns}`);
  }

  const transcript: DebateTranscriptEntry[] = [];

  // Each debater speaks once per round; rounds = 1 (opening) + rebuttalTurns.
  for (let round = 0; round < 1 + rebuttalTurns; round++) {
    for (const d of debaters) {
      const lastByOthers = transcript
        .filter((t) => t.debaterId !== d.id)
        .slice(-debaters.length + 1)
        .map((t) => `${t.debaterId}: ${t.text}`)
        .join(" | ");
      const prompt =
        round === 0
          ? `Question: ${question}\nStance: ${d.stance}\nRound: opening`
          : `Question: ${question}\nStance: ${d.stance}\nRound: rebuttal-${round}\nRecent: ${lastByOthers}`;
      const llm = d.llm ?? fixtureDebaterLLM;
      const text = await llm(prompt);
      transcript.push({ turn: transcript.length, debaterId: d.id, text });
    }
  }

  const judge = options.judge ?? fixtureJudge;
  const verdict = await judge(question, transcript);

  return {
    question,
    transcript,
    consensus: verdict.consensus,
    dissents: verdict.dissents,
  };
}
