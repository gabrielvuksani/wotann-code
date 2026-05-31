import type { ReplayRunner } from "./replay-runner.js";

/**
 * Production `ReplayRunner` backed by `child_process.execFile` (argv-only — no
 * shell interpolation, so injection-safe regardless of the command content,
 * matching the codebase's execFileNoThrow contract). Runs the claimed commands
 * inside `dir`, the verifier-box checkout.
 *
 * Honest probe: confirms the Node interpreter is runnable; reports the failure
 * explicitly otherwise (so runReplay emits `infra-error`, never a silent pass).
 *
 * Trust-boundary note: this runs on the HOST in a given directory. Full
 * separate-trust-boundary isolation (a container, per spec §3.1) is the deferred
 * production hardening — this is the host-dir baseline so the loop runs for real.
 */
export function buildExecReplayRunner(): ReplayRunner {
  return {
    probe: async () => {
      const { execFile } = await import("node:child_process");
      return new Promise((resolve) => {
        execFile(process.execPath, ["--version"], (error) => {
          resolve(
            error
              ? { ok: false, reason: error instanceof Error ? error.message : String(error) }
              : { ok: true },
          );
        });
      });
    },
    runInDir: async (dir, argv) => {
      const { execFile } = await import("node:child_process");
      const [file, ...rest] = argv;
      if (!file) return { exitCode: 1, stdout: "", stderr: "empty argv" };
      return new Promise((resolve) => {
        execFile(file, rest, { cwd: dir, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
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
        });
      });
    },
  };
}
