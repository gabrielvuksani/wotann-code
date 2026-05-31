import { writeFileSync, symlinkSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Prepare the separate-trust-boundary checkout for verify-by-reproduction
 * (spec §3.1, the missing prerequisite for a correct production trigger).
 *
 * The verifier box MUST run a CLEAN base checkout + ONLY the agent's diff — in
 * a separate directory — so the agent's dirty workspace (runtime tampering,
 * stray files, monkeypatched runners) can never influence the result. Running
 * the replay in the agent's own `process.cwd()` would be the BenchJack V1
 * violation this defeats.
 */

export interface GitRunner {
  readonly run: (
    cwd: string,
    argv: readonly string[],
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

/** Production GitRunner via execFile (argv-only, injection-safe). */
export function buildExecGitRunner(): GitRunner {
  return {
    run: async (cwd, argv) => {
      const { execFile } = await import("node:child_process");
      return new Promise((resolve) => {
        execFile(
          "git",
          [...argv],
          { cwd, maxBuffer: 64 * 1024 * 1024 },
          (error, stdout, stderr) => {
            const exitCode =
              error && typeof (error as NodeJS.ErrnoException).code === "number"
                ? Number((error as NodeJS.ErrnoException).code)
                : error
                  ? 1
                  : 0;
            resolve({
              exitCode,
              stdout: stdout?.toString() ?? "",
              stderr: stderr?.toString() ?? (error instanceof Error ? error.message : ""),
            });
          },
        );
      });
    },
  };
}

export interface PrepareCheckoutInput {
  /** The agent's repository (the worktree is registered here). */
  readonly repoDir: string;
  /** The commit the agent started from (before its changes). */
  readonly baseRef: string;
  /** The agent's diff (unified, as from `git diff`). Empty = clean base. */
  readonly diffText: string;
  /** A fresh, non-existent directory for the detached worktree. */
  readonly worktreeDir: string;
  /**
   * Paths (relative to repoDir) to symlink into the worktree after checkout —
   * e.g. ["node_modules"]. A fresh worktree lacks gitignored deps, so without
   * this the replay's `npm test` would fail on missing modules (a FALSE
   * 'contradicted'). Deps are not the grading surface, so sharing them is safe.
   */
  readonly linkFromRepo?: readonly string[];
}

export interface VerifierCheckout {
  readonly checkoutDir: string;
  readonly cleanup: () => Promise<void>;
}

export type CheckoutResult =
  | { readonly ok: true; readonly checkout: VerifierCheckout }
  | { readonly ok: false; readonly error: string };

export async function prepareVerifierCheckout(
  input: PrepareCheckoutInput,
  git: GitRunner,
): Promise<CheckoutResult> {
  const add = await git.run(input.repoDir, [
    "worktree",
    "add",
    "--detach",
    input.worktreeDir,
    input.baseRef,
  ]);
  if (add.exitCode !== 0) {
    return {
      ok: false,
      error: `worktree-add-failed:exit=${add.exitCode}:${add.stderr.trim().slice(0, 240)}`,
    };
  }

  const cleanup = async (): Promise<void> => {
    await git.run(input.repoDir, ["worktree", "remove", "--force", input.worktreeDir]);
  };

  if (input.diffText.trim() !== "") {
    const patchPath = join(input.worktreeDir, ".wotann-verify.patch");
    try {
      writeFileSync(patchPath, input.diffText, "utf-8");
    } catch (e) {
      await cleanup();
      return {
        ok: false,
        error: `patch-write-failed:${e instanceof Error ? e.message : String(e)}`,
      };
    }
    const apply = await git.run(input.worktreeDir, ["apply", "--whitespace=nowarn", patchPath]);
    if (apply.exitCode !== 0) {
      await cleanup();
      return {
        ok: false,
        error: `apply-failed:exit=${apply.exitCode}:${apply.stderr.trim().slice(0, 240)}`,
      };
    }
  }

  for (const rel of input.linkFromRepo ?? []) {
    const src = join(input.repoDir, rel);
    const dst = join(input.worktreeDir, rel);
    // Best-effort: skip when the source is absent or the target already exists.
    if (existsSync(src) && !existsSync(dst)) {
      try {
        symlinkSync(src, dst, "dir");
      } catch {
        // A failed symlink just means the replay may hit missing deps and
        // report a result the verdict logic handles — never a silent pass.
      }
    }
  }

  return { ok: true, checkout: { checkoutDir: input.worktreeDir, cleanup } };
}
