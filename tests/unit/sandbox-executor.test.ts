import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  buildSeatbeltProfile,
  runSandboxedCommand,
  runSandboxedCommandSync,
} from "../../src/sandbox/executor.js";
import type { KernelSandbox } from "../../src/sandbox/kernel-sandbox.js";
import type {
  KernelSandboxBackend,
  KernelSandboxPolicy,
  KernelSandboxRunResult,
} from "../../src/sandbox/sandbox-policy.js";

describe("sandbox executor", () => {
  it("builds a Seatbelt profile with workspace-scoped writes", () => {
    const profile = buildSeatbeltProfile({
      allowNetwork: false,
      writePaths: ["/tmp/workspace"],
    });

    expect(profile).toContain('(subpath "/tmp/workspace")');
    expect(profile).not.toContain("(allow network*)");
  });

  it("runs a safe command successfully", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "wotann-sandbox-"));

    try {
      const result = runSandboxedCommandSync(process.execPath, [
        "-e",
        "process.stdout.write('ok')",
      ], {
        workingDir: tempDir,
        timeoutMs: 10_000,
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toBe("ok");
      expect(result.command).toEqual([process.execPath, "-e", "process.stdout.write('ok')"]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("routes async execution through an available kernel backend", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "wotann-kernel-route-"));
    const backend = new FakeKernelBackend({
      ok: true,
      exitCode: 0,
      stdout: "kernel-ok",
      stderr: "",
      timedOut: false,
      enforced: true,
      backend: "test-kernel",
    });

    try {
      const result = await runSandboxedCommand("node", ["-v"], {
        workingDir: tempDir,
        kernelSandbox: makeKernelSandbox(backend),
      });

      expect(result.success).toBe(true);
      expect(result.stdout).toBe("kernel-ok");
      expect(result.enforced).toBe(true);
      expect(result.backend).toBe("test-kernel");
      expect(backend.calls).toHaveLength(1);
      expect(backend.calls[0]?.command).toEqual(["node", "-v"]);
      expect(backend.calls[0]?.policy.allowedWritePaths).toContain(realpathSync(tempDir));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("fails closed when a required kernel backend is unavailable", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "wotann-kernel-required-"));
    const backend = new FakeKernelBackend({
      available: false,
      unavailableReason: "test backend missing",
    });

    try {
      const result = await runSandboxedCommand(process.execPath, ["-e", "process.stdout.write('nope')"], {
        workingDir: tempDir,
        requireSandbox: true,
        kernelSandbox: makeKernelSandbox(backend),
      });

      expect(result.success).toBe(false);
      expect(result.stdout).toBe("");
      expect(result.enforced).toBe(false);
      expect(result.backend).toBe("test-kernel");
      expect(result.unavailableReason).toBe("test backend missing");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("blocks writes outside the workspace when Seatbelt is enforced", () => {
    if (
      process.platform !== "darwin"
      || !existsSync("/usr/bin/sandbox-exec")
      || process.env["WOTANN_SANDBOX_ACTIVE"] === "1"
    ) {
      return;
    }

    const tempDir = mkdtempSync(join(tmpdir(), "wotann-seatbelt-workspace-"));
    const outsidePath = join(tmpdir(), `wotann-seatbelt-outside-${Date.now()}.txt`);

    try {
      const script = [
        "const fs = require('node:fs');",
        `fs.writeFileSync(${JSON.stringify(outsidePath)}, 'blocked');`,
        "process.stdout.write('wrote');",
      ].join("");
      const result = runSandboxedCommandSync(process.execPath, ["-e", script], {
        workingDir: tempDir,
        timeoutMs: 10_000,
      });

      expect(result.enforced).toBe(true);
      expect(result.success).toBe(false);
      expect(existsSync(outsidePath)).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      rmSync(outsidePath, { force: true });
    }
  });

  it("allows writes inside the workspace", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "wotann-sandbox-write-"));
    const outputPath = join(tempDir, "allowed.txt");

    try {
      const script = [
        "const fs = require('node:fs');",
        `fs.writeFileSync(${JSON.stringify(outputPath)}, 'ok');`,
        "process.stdout.write('done');",
      ].join("");
      const result = runSandboxedCommandSync(process.execPath, ["-e", script], {
        workingDir: tempDir,
        timeoutMs: 10_000,
      });

      expect(result.success).toBe(true);
      expect(readFileSync(outputPath, "utf-8")).toBe("ok");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

class FakeKernelBackend implements KernelSandboxBackend {
  readonly name = "test-kernel";
  readonly unavailableReason?: string;
  readonly calls: { readonly command: readonly string[]; readonly policy: KernelSandboxPolicy }[] = [];
  private readonly available: boolean;
  private readonly result: KernelSandboxRunResult | undefined;

  constructor(options: { readonly available?: boolean; readonly unavailableReason?: string } | KernelSandboxRunResult) {
    if ("ok" in options) {
      this.available = true;
      this.result = options;
      return;
    }
    this.available = options.available ?? true;
    this.unavailableReason = options.unavailableReason;
  }

  async isAvailable(): Promise<boolean> {
    return this.available;
  }

  async run(command: readonly string[], policy: KernelSandboxPolicy): Promise<KernelSandboxRunResult> {
    this.calls.push({ command, policy });
    return (
      this.result ?? {
        ok: false,
        exitCode: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        enforced: false,
        backend: this.name,
        reason: this.unavailableReason ?? "not available",
      }
    );
  }
}

function makeKernelSandbox(backend: FakeKernelBackend): KernelSandbox {
  return {
    backendName: backend.name,
    unavailableReason: backend.unavailableReason,
    isAvailable: () => backend.isAvailable(),
    run: (command, policy) => backend.run(command, policy),
    runWithDefaults: (command, workingDirectory) =>
      backend.run(command, {
        name: "default",
        allowedReadPaths: [workingDirectory],
        allowedWritePaths: [],
        network: "none",
        workingDirectory,
      }),
  };
}
