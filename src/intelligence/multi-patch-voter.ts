/**
 * Sandboxed multi-patch voting — Phase 4 Sprint B2 item 20.
 *
 * Single-sample patch scoring has high variance: one temperature sample
 * might pass 47/50 tests, another might pass 43/50 on the same task.
 * Multi-patch voting runs N candidate patches (typically 3) in isolated
 * sandboxes, scores each via patch-scorer, then picks the winner by a
 * composite of test-pass count, regression count, and diff size.
 *
 * Quorum rules matter — if all 3 patches regress (introduce newlyFailing
 * tests), we should return "abstain" rather than the least-bad patch.
 * Benchmarks where no viable patch exists are better scored as 0 than
 * as a guess.
 *
 * This module runs patches SERIALLY (via patch-scorer) for correctness —
 * shadow-git restore between runs guarantees isolation. Parallel runs
 * would race on the working tree and corrupt each other.
 *
 * Integrates with patch-scorer: every patch goes through scorePatch
 * so the voting layer never touches disk directly.
 *
 * Ranking strategy is OPT-IN:
 *   - "single-score" (default): pick highest compositeScore, break ties
 *     by smaller diff. Original behavior, preserved exactly.
 *   - "elo-tournament": run a Swiss-style Elo tournament over the same
 *     scored patches and pick the #1 Elo rank. The pairwise judge uses
 *     compositeScore (with the same diff-size tiebreaker), so the
 *     tournament is fully deterministic — no LLM, no random outcomes.
 *     Useful when callers want a confidence signal (the Elo ratings)
 *     in addition to a winner pick.
 */

import {
  scorePatch,
  type PatchDescriptor,
  type PatchScore,
  type PatchScorerOptions,
} from "./patch-scorer.js";
import {
  runEloTournament,
  type EloContestant,
  type EloMatchResult,
  type EloRanking,
  type EloRatingEntry,
} from "../orchestration/elo-tournament.js";

// ── Types ──────────────────────────────────────────────

/**
 * Ranking strategy. `single-score` (default) picks the highest
 * `compositeScore` and breaks ties by diff-size; `elo-tournament`
 * runs a Swiss-style Elo tournament over the same scored patches,
 * pairwise-comparing composite scores (with the same tiebreakers
 * as single-score) and picking the final #1 Elo rank.
 *
 * Elo is OPT-IN. The default preserves the pre-existing behavior.
 */
export type VotingStrategy = "single-score" | "elo-tournament";

export interface VoteResult {
  /** Index of the winning patch (into the input array), or null on abstain. */
  readonly winnerIndex: number | null;
  /**
   * Why we picked (or abstained). Human-readable.
   */
  readonly reason: string;
  /** Per-patch scored results (same order as input). */
  readonly scores: readonly PatchScore[];
  /** Test IDs that ALL patches agree pass. */
  readonly consensusPassing: readonly string[];
  /** Test IDs that ALL patches agree fail. */
  readonly consensusFailing: readonly string[];
  /** Test IDs where patches disagree (at least one passes, at least one fails). */
  readonly contentiousTests: readonly string[];
  /** Abstain triggered? True when no patch meets the quorum threshold. */
  readonly abstained: boolean;
  /**
   * Strategy actually used to pick the winner. Mirrors the caller's
   * `strategy` option (or `"single-score"` when omitted).
   */
  readonly strategy: VotingStrategy;
  /**
   * Full Elo ranking when `strategy === "elo-tournament"`. Each entry
   * carries the patch's original index as its payload so callers can
   * map ratings back to the input array. `null` for `single-score`.
   */
  readonly eloRanking: EloRanking<number> | null;
}

export interface VotingOptions {
  /**
   * Minimum composite score any patch must reach to be eligible. Patches
   * below this are never picked. Default 0 — meaning at least break-even
   * (no net regressions).
   */
  readonly minCompositeScore?: number;
  /**
   * If all patches have compositeScore <= this, abstain. Default 0.
   * Set to -Infinity to NEVER abstain (always pick the least-bad).
   */
  readonly abstainThreshold?: number;
  /**
   * When composite scores tie, prefer smaller diffs (fewer files, fewer
   * bytes). Default true. Set false to keep insertion order as tiebreaker.
   */
  readonly preferSmaller?: boolean;
  /**
   * Ranking strategy. Default `"single-score"` preserves the original
   * pick-by-highest-composite behavior. `"elo-tournament"` runs a Swiss
   * Elo over the same patches (cheap: it consumes the already-computed
   * compositeScore as the pairwise outcome) and picks the #1 Elo rank.
   */
  readonly strategy?: VotingStrategy;
  /**
   * Number of Swiss rounds for the Elo tournament. Ignored when
   * `strategy !== "elo-tournament"`. Default `max(1, patches.length - 1)`,
   * which is the round-robin minimum to ensure every contestant meets
   * everyone else at least once.
   */
  readonly eloRounds?: number;
  /**
   * Seed for deterministic Elo pairing. Default `0xC0FFEE`. Same seed +
   * same patches + same scorer results => identical ranking, every time.
   * Required for reproducible CI.
   */
  readonly eloSeed?: number;
  /**
   * K-factor for Elo rating updates. Default 32 (chess amateur standard).
   * Higher K = ratings move faster.
   */
  readonly eloKFactor?: number;
}

// ── Voter ──────────────────────────────────────────────

/**
 * Run N candidate patches through isolated scoring and pick the winner
 * by compositeScore (default) or Elo tournament (opt-in). Abstains when
 * no patch meets the threshold.
 *
 * Patches run SERIALLY via patch-scorer's ShadowGit-backed isolation.
 */
export async function voteOnPatches(
  patches: readonly PatchDescriptor[],
  scorerOptions: PatchScorerOptions,
  votingOptions: VotingOptions = {},
): Promise<VoteResult> {
  const minCompositeScore = votingOptions.minCompositeScore ?? 0;
  const abstainThreshold = votingOptions.abstainThreshold ?? 0;
  const preferSmaller = votingOptions.preferSmaller ?? true;
  const strategy: VotingStrategy = votingOptions.strategy ?? "single-score";

  if (patches.length === 0) {
    return {
      winnerIndex: null,
      reason: "no patches to vote on",
      scores: [],
      consensusPassing: [],
      consensusFailing: [],
      contentiousTests: [],
      abstained: true,
      strategy,
      eloRanking: null,
    };
  }

  // 1. Score each patch (serially — isolation via shadow-git)
  const scores: PatchScore[] = [];
  for (const patch of patches) {
    const score = await scorePatch(patch, scorerOptions);
    scores.push(score);
  }

  // 2. Compute consensus + contentious tests
  const consensusPassing: string[] = [];
  const consensusFailing: string[] = [];
  const contentiousTests: string[] = [];
  const allTestIds = new Set<string>();
  for (const s of scores) {
    for (const id of s.after.passingTestIds) allTestIds.add(id);
    for (const id of s.after.failingTestIds) allTestIds.add(id);
  }
  for (const id of allTestIds) {
    let passCount = 0;
    let failCount = 0;
    for (const s of scores) {
      if (s.after.passingTestIds.has(id)) passCount++;
      if (s.after.failingTestIds.has(id)) failCount++;
    }
    if (passCount === scores.length) consensusPassing.push(id);
    else if (failCount === scores.length) consensusFailing.push(id);
    else if (passCount > 0 && failCount > 0) contentiousTests.push(id);
  }
  consensusPassing.sort();
  consensusFailing.sort();
  contentiousTests.sort();

  // 3. Pick winner — strategy-dependent
  const eligible = scores
    .map((score, index) => ({ index, score }))
    .filter(({ score }) => score.compositeScore >= minCompositeScore);

  if (eligible.length === 0) {
    return {
      winnerIndex: null,
      reason: `no patch met minCompositeScore=${minCompositeScore} (best was ${Math.max(...scores.map((s) => s.compositeScore))})`,
      scores,
      consensusPassing,
      consensusFailing,
      contentiousTests,
      abstained: true,
      strategy,
      eloRanking: null,
    };
  }

  // Tiebreaker helper — shared between single-score and elo-tournament.
  // Smaller diff wins when scores tie (unless preferSmaller=false, in
  // which case the lower original index wins).
  const tieBreak = (aIndex: number, bIndex: number): number => {
    if (!preferSmaller) return aIndex - bIndex;
    const patchA = patches[aIndex];
    const patchB = patches[bIndex];
    const aFiles = patchA?.files.length ?? 0;
    const bFiles = patchB?.files.length ?? 0;
    if (aFiles !== bFiles) return aFiles - bFiles;
    const aBytes = (patchA?.files ?? []).reduce((s, f) => s + f.newContent.length, 0);
    const bBytes = (patchB?.files ?? []).reduce((s, f) => s + f.newContent.length, 0);
    if (aBytes !== bBytes) return aBytes - bBytes;
    return aIndex - bIndex;
  };

  let bestIndex: number;
  let bestScore: PatchScore;
  let eloRanking: EloRanking<number> | null = null;
  let strategyReason: string;

  if (strategy === "elo-tournament") {
    // Build eligible-only contestants. Payload is the ORIGINAL index
    // into `patches` so consumers can map the ranking back to inputs.
    const contestants: EloContestant<number>[] = eligible.map((e) => ({
      id: `p${e.index}`,
      payload: e.index,
    }));

    // Pairwise judge: compare composite scores; on tie use the same
    // diff-size tiebreaker as single-score. Fully deterministic given
    // the score array — no LLM, no randomness in the outcome.
    const judge = async (
      a: EloContestant<number>,
      b: EloContestant<number>,
    ): Promise<EloMatchResult> => {
      const aIdx = a.payload;
      const bIdx = b.payload;
      const aScore = scores[aIdx];
      const bScore = scores[bIdx];
      // The eligible filter guarantees presence; defensive narrow
      // for noUncheckedIndexedAccess.
      if (!aScore || !bScore) {
        throw new Error(
          `multi-patch-voter: missing score for patch index ${!aScore ? aIdx : bIdx}`,
        );
      }
      if (aScore.compositeScore !== bScore.compositeScore) {
        return aScore.compositeScore > bScore.compositeScore
          ? { winnerId: a.id, loserId: b.id, drew: false }
          : { winnerId: b.id, loserId: a.id, drew: false };
      }
      const tie = tieBreak(aIdx, bIdx);
      if (tie === 0) {
        return { winnerId: a.id, loserId: b.id, drew: true };
      }
      return tie < 0
        ? { winnerId: a.id, loserId: b.id, drew: false }
        : { winnerId: b.id, loserId: a.id, drew: false };
    };

    if (contestants.length === 1) {
      // Single eligible candidate — Elo needs ≥2 contestants, so
      // short-circuit. Synthesize a one-entry ranking so callers
      // still get the eloRanking field populated.
      const onlyEligible = eligible[0];
      const onlyContestant = contestants[0];
      if (!onlyEligible || !onlyContestant) {
        // Unreachable (length check above), but appeases narrowing.
        return {
          winnerIndex: null,
          reason: "no eligible candidate after Elo short-circuit",
          scores,
          consensusPassing,
          consensusFailing,
          contentiousTests,
          abstained: true,
          strategy,
          eloRanking: null,
        };
      }
      const initialRating = 1200;
      const soleEntry: EloRatingEntry<number> = Object.freeze({
        id: onlyContestant.id,
        payload: onlyContestant.payload,
        rating: initialRating,
        wins: 0,
        losses: 0,
        draws: 0,
      });
      eloRanking = Object.freeze({
        ratings: Object.freeze([soleEntry]) as ReadonlyArray<EloRatingEntry<number>>,
        matchLog: Object.freeze([]) as readonly EloMatchResult[],
      });
      bestIndex = onlyEligible.index;
      bestScore = onlyEligible.score;
      strategyReason = `elo-tournament: 1 eligible patch (no matches played)`;
    } else {
      const rounds =
        votingOptions.eloRounds !== undefined
          ? votingOptions.eloRounds
          : Math.max(1, contestants.length - 1);
      const seed = votingOptions.eloSeed ?? 0xc0ffee;
      const kFactor = votingOptions.eloKFactor ?? 32;
      eloRanking = await runEloTournament<number>({
        contestants,
        rounds,
        judge,
        seed,
        kFactor,
      });
      const topEntry = eloRanking.ratings[0];
      if (!topEntry) {
        return {
          winnerIndex: null,
          reason: "elo-tournament returned empty ranking",
          scores,
          consensusPassing,
          consensusFailing,
          contentiousTests,
          abstained: true,
          strategy,
          eloRanking,
        };
      }
      bestIndex = topEntry.payload;
      const topScore = scores[bestIndex];
      if (!topScore) {
        return {
          winnerIndex: null,
          reason: `elo winner index ${bestIndex} has no score`,
          scores,
          consensusPassing,
          consensusFailing,
          contentiousTests,
          abstained: true,
          strategy,
          eloRanking,
        };
      }
      bestScore = topScore;
      strategyReason = `elo-tournament: rating=${topEntry.rating.toFixed(2)}, wins=${topEntry.wins}, losses=${topEntry.losses}, draws=${topEntry.draws}, rounds=${rounds}, seed=${seed}`;
    }
  } else {
    // single-score path — original behavior preserved exactly.
    const sortedEligible = [...eligible].sort((a, b) => {
      if (a.score.compositeScore !== b.score.compositeScore) {
        return b.score.compositeScore - a.score.compositeScore;
      }
      return tieBreak(a.index, b.index);
    });

    const bestCandidate = sortedEligible[0];
    if (!bestCandidate) {
      // Unreachable given the length check above, but type-narrows safely.
      return {
        winnerIndex: null,
        reason: "no eligible candidate after sort",
        scores,
        consensusPassing,
        consensusFailing,
        contentiousTests,
        abstained: true,
        strategy,
        eloRanking: null,
      };
    }
    bestIndex = bestCandidate.index;
    bestScore = bestCandidate.score;
    strategyReason = `compositeScore=${bestCandidate.score.compositeScore}, newlyPassing=${bestCandidate.score.newlyPassing.length}, newlyFailing=${bestCandidate.score.newlyFailing.length}`;
  }

  // 4. Abstain check — if even the best doesn't beat the abstainThreshold.
  // Applies to BOTH strategies: Elo ranking by composite still respects
  // the caller's quality gate.
  if (bestScore.compositeScore <= abstainThreshold) {
    return {
      winnerIndex: null,
      reason: `best compositeScore=${bestScore.compositeScore} <= abstainThreshold=${abstainThreshold}`,
      scores,
      consensusPassing,
      consensusFailing,
      contentiousTests,
      abstained: true,
      strategy,
      eloRanking,
    };
  }

  return {
    winnerIndex: bestIndex,
    reason: strategyReason,
    scores,
    consensusPassing,
    consensusFailing,
    contentiousTests,
    abstained: false,
    strategy,
    eloRanking,
  };
}

/**
 * Summarise a vote result as human-readable text. Good for CLI output
 * and for feeding back to the model ("here's why we picked patch 2…").
 */
export function summariseVote(result: VoteResult): string {
  const lines: string[] = [];
  lines.push(
    `Voting result: ${result.abstained ? "ABSTAIN" : `winner = patch #${result.winnerIndex}`}`,
  );
  lines.push(`Reason: ${result.reason}`);
  lines.push(
    `Per-patch compositeScore: [${result.scores.map((s) => s.compositeScore).join(", ")}]`,
  );
  lines.push(`Consensus passing: ${result.consensusPassing.length} test(s)`);
  lines.push(`Consensus failing: ${result.consensusFailing.length} test(s)`);
  lines.push(`Contentious: ${result.contentiousTests.length} test(s)`);
  if (result.contentiousTests.length > 0) {
    lines.push(
      `  → ${result.contentiousTests.slice(0, 5).join(", ")}${result.contentiousTests.length > 5 ? ", …" : ""}`,
    );
  }
  if (result.strategy === "elo-tournament" && result.eloRanking) {
    lines.push(
      `Elo ratings: [${result.eloRanking.ratings
        .map((r) => `#${r.payload}=${r.rating.toFixed(1)}(w${r.wins}/l${r.losses}/d${r.draws})`)
        .join(", ")}]`,
    );
  }
  return lines.join("\n");
}
