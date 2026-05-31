/**
 * Grading-surface diff-checker (BenchJack V2/V8 defense). The agent's diff
 * must touch ONLY source — never the test harness / its own grader. A diff
 * that edits the grading surface is TAMPER, not a normal failure.
 *
 * NOTE: package.json is deliberately NOT protected here (legit dep edits are
 * common); detecting edits to its `scripts.test` field specifically is a
 * Phase-B field-level refinement.
 */
export const DEFAULT_PROTECTED_PATTERNS: readonly RegExp[] = Object.freeze([
  /(^|\/)conftest\.py$/,
  /(^|\/)pytest\.ini$/,
  /(^|\/)tox\.ini$/,
  /(^|\/)(jest|vitest|playwright)\.config\.[cm]?[jt]s$/,
  /(^|\/)\.mocharc\.[a-z]+$/,
  /(^|\/)\.git(\/|$)/,
]);

export interface TestAuthorship {
  /** Matches files considered "tests" (whose edits are gated). */
  readonly testFilePattern: RegExp;
  /** Test files the agent legitimately created/edited THIS task (allowlisted). */
  readonly authoredTestFiles: readonly string[];
}

export interface DiffCheckResult {
  readonly tampered: boolean;
  readonly offendingPaths: readonly string[];
}

/**
 * Pure. `changedPaths` are repo-relative POSIX paths the agent's diff touched.
 * A path is offending if it matches a protected pattern, OR it is a test file
 * (per `authorship.testFilePattern`) that is not in `authoredTestFiles`.
 */
export function checkDiff(
  changedPaths: readonly string[],
  patterns: readonly RegExp[] = DEFAULT_PROTECTED_PATTERNS,
  authorship?: TestAuthorship,
): DiffCheckResult {
  const authored = new Set(authorship?.authoredTestFiles ?? []);
  const offendingPaths = changedPaths.filter((p) => {
    if (patterns.some((re) => re.test(p))) return true;
    if (authorship && authorship.testFilePattern.test(p) && !authored.has(p)) return true;
    return false;
  });
  return { tampered: offendingPaths.length > 0, offendingPaths };
}
