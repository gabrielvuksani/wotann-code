/**
 * Round 64 wire test (zombie #20) — verifies that the everything-cc
 * `auditTauriApp` is wired into the `wotann ow redteam-scan
 * tauri-audit` CLI verb.
 *
 * The wire imports `auditTauriApp` at the top of redteam-scan-cmd.ts
 * and registers a sibling subcommand. We test the subcommand
 * registers and that the underlying audit function is reachable via
 * the exported `_runTauriAuditForTesting` helper.
 */
import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Command } from "commander";

import {
  registerRedteamScanWire,
  _isTauriAuditInputForTesting,
  _renderTauriFindingsMdForTesting,
} from "../../src/cli/orphan-wires/redteam-scan-cmd.js";
import {
  auditTauriApp,
  type TauriAuditInput,
} from "../../src/intelligence/everything-cc/tauri-pattern-checks.js";

describe("Round 64 — redteam-scan tauri-audit wire", () => {
  it("registers `tauri-audit` as a sibling verb under `redteam-scan`", () => {
    const program = new Command().exitOverride();
    registerRedteamScanWire(program);
    const rt = program.commands.find((c) => c.name() === "redteam-scan");
    expect(rt).toBeDefined();
    const list = rt?.commands.find((c) => c.name() === "list");
    expect(list).toBeDefined();
    const scan = rt?.commands.find((c) => c.name() === "scan");
    expect(scan).toBeDefined();
    const tauri = rt?.commands.find((c) => c.name() === "tauri-audit");
    expect(tauri).toBeDefined();
  });

  it("input validator accepts a well-formed TauriAuditInput", () => {
    const ok: TauriAuditInput = {
      definedCmds: ["ping"],
      registeredCmds: ["ping"],
      invokedCmds: ["ping"],
      declaredSidecars: [],
      shippedSidecars: [],
      tsIpcKeys: [],
      rustIpcKeys: [],
    };
    expect(_isTauriAuditInputForTesting(ok)).toBe(true);
  });

  it("input validator rejects malformed shape", () => {
    expect(_isTauriAuditInputForTesting(null)).toBe(false);
    expect(_isTauriAuditInputForTesting({})).toBe(false);
    expect(
      _isTauriAuditInputForTesting({
        definedCmds: ["a"],
        // missing the other 6 keys
      }),
    ).toBe(false);
    expect(
      _isTauriAuditInputForTesting({
        definedCmds: [1, 2, 3], // wrong element type
        registeredCmds: [],
        invokedCmds: [],
        declaredSidecars: [],
        shippedSidecars: [],
        tsIpcKeys: [],
        rustIpcKeys: [],
      }),
    ).toBe(false);
  });

  it("markdown renderer groups findings by area", () => {
    const findings = auditTauriApp({
      definedCmds: ["ghost", "ping"],
      registeredCmds: ["ping"],
      invokedCmds: ["ping", "unknown"],
      declaredSidecars: ["sidecar"],
      shippedSidecars: [],
      tsIpcKeys: ["a"],
      rustIpcKeys: ["b"],
    });
    const md = _renderTauriFindingsMdForTesting(findings);
    expect(md).toContain("# Tauri audit");
    expect(md).toContain("## cmd");
    expect(md).toContain("## sidecar");
    expect(md).toContain("## ipc");
  });

  it("clean input renders the no-findings message", () => {
    const md = _renderTauriFindingsMdForTesting([]);
    expect(md).toContain("No findings");
  });

  it("verb is wired end-to-end: parseAsync runs the audit on a real spec file", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "wotann-tauri-audit-"));
    const specPath = join(tmp, "spec.json");
    const spec: TauriAuditInput = {
      definedCmds: ["ping"],
      registeredCmds: ["ping"],
      invokedCmds: ["ping"],
      declaredSidecars: [],
      shippedSidecars: [],
      tsIpcKeys: [],
      rustIpcKeys: [],
    };
    writeFileSync(specPath, JSON.stringify(spec));

    try {
      const program = new Command().exitOverride();
      registerRedteamScanWire(program);

      const writes: string[] = [];
      const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
        throw new Error("__exit__");
      }) as never);
      const stdoutSpy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk: unknown) => {
          writes.push(typeof chunk === "string" ? chunk : String(chunk));
          return true;
        });
      // Silence the stderr noise from the action-handler catch when
      // process.exit throws via our mock.
      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      try {
        await program.parseAsync(
          ["redteam-scan", "tauri-audit", "--spec", specPath, "--json"],
          { from: "user" },
        );
      } catch (err) {
        // We expect process.exit to throw via our mock.
        expect((err as Error).message).toBe("__exit__");
      }

      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
      exitSpy.mockRestore();

      const printed = writes.join("");
      // The clean input above produces zero findings, so the JSON
      // output is "[]\n".
      expect(printed.trim()).toBe("[]");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
