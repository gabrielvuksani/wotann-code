/**
 * ChatDev Waterfall — port of OpenBMB/ChatDev's role-play SDLC pattern.
 *
 * WHAT
 *   ChatDev models software development as a conversation between
 *   typed roles (CEO, CPO, CTO, Programmer, Designer, Tester, etc.)
 *   that talk through phase gates (Demand-Analysis, Coding,
 *   Code-Review, Test, Documentation, Manual). Each phase is a
 *   structured chat between exactly two roles; the output of one
 *   phase feeds the next.
 *
 *   This port encodes the WATERFALL CONTROLLER as a typed engine:
 *   you supply a list of phases (each with a pair of roles + a
 *   converse callback), and the engine runs them in order, collecting
 *   transcripts and gating on phase success.
 *
 * WHY (leverage)
 *   WOTANN already has Crew (parallel roles), Society (multi-agent
 *   debate), Council (n-of-m vote), and Symphony (parallel performers
 *   with scoring). What's missing is the SEQUENTIAL ROLE-PAIR pattern
 *   ChatDev pioneered — pairs of roles talk through one phase, output
 *   gates the next phase, no parallelism. Useful for SDLC-shaped
 *   workflows (write spec -> review spec -> implement -> test).
 *
 * QUALITY BARS
 *   QB#3  honest stub — fixture conversation returns deterministic
 *         transcripts. Failing converse callbacks abort with a reason.
 *   QB#7  zero module-level mutable state.
 *   QB#10 errors verbatim.
 *   QB#13 no env reads.
 *   QB#19 every type consumed.
 *   Vendor-agnostic — converse callbacks are caller-supplied.
 *
 * Future expansion:
 *   - Phase retry on failure (currently aborts on first failure).
 *   - Memory pruning (long transcripts may need compaction).
 *   - Parallel phases for independent SDLC branches (frontend + backend).
 */

// Types

/** A typed role in the waterfall. ChatDev-style names are conventional, not enforced. */
export interface Role {
  readonly id: string;
  /** Human-readable role name (e.g., "Programmer", "Tester"). */
  readonly name: string;
  /** System-prompt-style charter describing the role's responsibilities. */
  readonly charter: string;
}

/** A single conversation turn in a phase. */
export interface PhaseTurn {
  readonly speakerRoleId: string;
  readonly text: string;
  /** Free-form metadata (token counts, latency, etc.). */
  readonly meta: Readonly<Record<string, string>>;
}

/** Outcome of one phase. */
export interface PhaseOutcome {
  readonly phaseId: string;
  /** Did the phase complete successfully? */
  readonly ok: boolean;
  /** Verbatim error if ok=false. */
  readonly reason: string | null;
  readonly transcript: readonly PhaseTurn[];
  /** The artifact this phase produced (e.g., spec text, code blob). */
  readonly artifact: string;
}

/** Caller-supplied converse callback for one phase. */
export type ConverseFn = (
  rolePair: { readonly initiator: Role; readonly responder: Role },
  inputArtifact: string,
  charter: string,
) => Promise<PhaseOutcome> | PhaseOutcome;

/** A phase in the waterfall. */
export interface Phase {
  readonly id: string;
  readonly description: string;
  readonly initiator: Role;
  readonly responder: Role;
  readonly converse: ConverseFn;
}

/** Result of a full waterfall run. */
export type WaterfallResult =
  | {
      readonly ok: true;
      readonly phases: readonly PhaseOutcome[];
      readonly finalArtifact: string;
    }
  | {
      readonly ok: false;
      readonly failedPhaseId: string;
      readonly reason: string;
      readonly phases: readonly PhaseOutcome[];
    };

/** Options for running the waterfall. */
export interface WaterfallOptions {
  /** Initial artifact handed to the first phase. */
  readonly seed: string;
  /** Optional charter prefix prepended to every phase's charter. */
  readonly globalCharter?: string;
}

// Default roles (ChatDev-conventional)

export const DEFAULT_ROLES: Readonly<Record<string, Role>> = {
  ceo: {
    id: "ceo",
    name: "Chief Executive Officer",
    charter: "Set vision, evaluate proposals, decide go/no-go.",
  },
  cpo: {
    id: "cpo",
    name: "Chief Product Officer",
    charter: "Translate vision into product requirements with acceptance criteria.",
  },
  cto: {
    id: "cto",
    name: "Chief Technology Officer",
    charter: "Choose stack, sketch architecture, identify technical risks.",
  },
  programmer: {
    id: "programmer",
    name: "Programmer",
    charter: "Implement specs as working code; raise blockers early.",
  },
  designer: {
    id: "designer",
    name: "Designer",
    charter: "Specify UX, layout, copy. Evaluate proposals against UX heuristics.",
  },
  tester: {
    id: "tester",
    name: "Tester",
    charter: "Write tests, run them, report failures with minimal repro.",
  },
  reviewer: {
    id: "reviewer",
    name: "Code Reviewer",
    charter: "Read code, surface bugs, security issues, style problems.",
  },
};

// Fixture phase converser (honest stub per QB#3)

/**
 * Build a fixture converse callback that returns deterministic output.
 * Used by tests and as a "no LLM available" placeholder. Output makes
 * it obvious it's a fixture (no silent success).
 */
export function fixtureConverse(): ConverseFn {
  return (rolePair, input) => {
    const phaseId = `${rolePair.initiator.id}->${rolePair.responder.id}`;
    return {
      phaseId,
      ok: true,
      reason: null,
      transcript: [
        {
          speakerRoleId: rolePair.initiator.id,
          text: `[fixture-${rolePair.initiator.id}] handing off: ${input.slice(0, 80)}`,
          meta: { kind: "fixture" },
        },
        {
          speakerRoleId: rolePair.responder.id,
          text: `[fixture-${rolePair.responder.id}] responded with refined artifact`,
          meta: { kind: "fixture" },
        },
      ],
      artifact: `${input}\n\n[${rolePair.responder.id} refinement]`,
    };
  };
}

// Default ChatDev phase set

/**
 * Build a default 5-phase waterfall (Demand -> Design -> Implement ->
 * Review -> Test) using DEFAULT_ROLES and fixture converse. Caller can
 * swap individual phases to use real LLM-backed converse callbacks.
 */
export function defaultWaterfall(): readonly Phase[] {
  const ceo = DEFAULT_ROLES.ceo;
  const cpo = DEFAULT_ROLES.cpo;
  const cto = DEFAULT_ROLES.cto;
  const prog = DEFAULT_ROLES.programmer;
  const reviewer = DEFAULT_ROLES.reviewer;
  const tester = DEFAULT_ROLES.tester;
  if (!ceo || !cpo || !cto || !prog || !reviewer || !tester) {
    throw new Error("default roles missing — should never happen");
  }
  const cv = fixtureConverse();
  return [
    {
      id: "demand-analysis",
      description: "CEO + CPO clarify what to build",
      initiator: ceo,
      responder: cpo,
      converse: cv,
    },
    {
      id: "design",
      description: "CPO + CTO sketch architecture",
      initiator: cpo,
      responder: cto,
      converse: cv,
    },
    {
      id: "implement",
      description: "CTO + Programmer write code",
      initiator: cto,
      responder: prog,
      converse: cv,
    },
    {
      id: "review",
      description: "Programmer + Reviewer review code",
      initiator: prog,
      responder: reviewer,
      converse: cv,
    },
    {
      id: "test",
      description: "Reviewer + Tester verify behavior",
      initiator: reviewer,
      responder: tester,
      converse: cv,
    },
  ];
}

// Runner

/**
 * Run the waterfall sequentially. Each phase consumes the previous
 * phase's artifact. On phase failure, abort and return ok:false with
 * the partial list of completed phases.
 */
export async function runWaterfall(
  phases: readonly Phase[],
  options: WaterfallOptions,
): Promise<WaterfallResult> {
  if (phases.length === 0) {
    return { ok: false, failedPhaseId: "(none)", reason: "empty phase list", phases: [] };
  }
  const completed: PhaseOutcome[] = [];
  let currentArtifact = options.seed;
  const charterPrefix = options.globalCharter ?? "";
  for (const phase of phases) {
    const charter = charterPrefix
      ? `${charterPrefix}\n\n${phase.initiator.charter}\n\n${phase.responder.charter}`
      : `${phase.initiator.charter}\n\n${phase.responder.charter}`;
    let outcome: PhaseOutcome;
    try {
      outcome = await phase.converse(
        { initiator: phase.initiator, responder: phase.responder },
        currentArtifact,
        charter,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        failedPhaseId: phase.id,
        reason: `phase converse threw: ${msg}`,
        phases: completed,
      };
    }
    completed.push(outcome);
    if (!outcome.ok) {
      return {
        ok: false,
        failedPhaseId: phase.id,
        reason: outcome.reason ?? "phase reported failure with no reason",
        phases: completed,
      };
    }
    currentArtifact = outcome.artifact;
  }
  return { ok: true, phases: completed, finalArtifact: currentArtifact };
}

/**
 * Convenience: extract all transcript turns across all phases. Handy for
 * UI rendering (one big chronological log).
 */
export function flattenTranscripts(result: WaterfallResult): readonly PhaseTurn[] {
  return result.phases.flatMap((p) => p.transcript);
}
