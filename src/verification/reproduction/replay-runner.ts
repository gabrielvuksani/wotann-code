import type { ObservedChecks } from "./verdict.js";

/**
 * Structural runner (mirrors VmRunner in computer-use/vm-isolation.ts). Tests
 * inject an in-memory stub; production wires this to run argv INSIDE the
 * verifier box (container/sandbox = the separate trust boundary). Argv-only,
 * never a shell string — no interpolation.
 */
export interface ReplayRunner {
  readonly probe: () => Promise<{ ok: boolean; reason?: string }>;
  readonly runInDir: (
    dir: string,
    argv: readonly string[],
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export interface ReplayCommands {
  readonly test?: readonly string[];
  readonly typecheck?: readonly string[];
  readonly lint?: readonly string[];
}

export interface ReplayInput {
  /** The clean, applied-diff checkout in the verifier box (separate trust boundary). */
  readonly checkoutDir: string;
  readonly commands: ReplayCommands;
}

/**
 * Re-run the claimed commands in the verifier box and report the HARNESS's own
 * pass/fail (exit code 0 = pass). NEVER reads the agent's self-reported result.
 * Honest stub: a failed probe yields all-null observed + infraError, so the
 * verdict logic emits `infra-error` and never auto-passes.
 */
export async function runReplay(
  input: ReplayInput,
  runner: ReplayRunner,
): Promise<ObservedChecks & { readonly infraError?: string }> {
  const probe = await runner.probe();
  if (!probe.ok) {
    return {
      testsPass: null,
      typecheckPass: null,
      lintPass: null,
      infraError: `replay:unavailable${probe.reason ? `:${probe.reason}` : ""}`,
    };
  }

  const observe = async (argv?: readonly string[]): Promise<boolean | null> => {
    if (!argv || argv.length === 0) return null;
    const r = await runner.runInDir(input.checkoutDir, argv);
    return r.exitCode === 0;
  };

  return {
    testsPass: await observe(input.commands.test),
    typecheckPass: await observe(input.commands.typecheck),
    lintPass: await observe(input.commands.lint),
  };
}
