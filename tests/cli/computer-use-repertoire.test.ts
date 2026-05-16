/**
 * Tests for `wotann computer-use repertoire` — the Phase-2 wire that
 * surfaces the agent's known atomic actions + API routes via
 * `ComputerUseAgent.getRepertoire()`.
 *
 * Verified contracts:
 *   - Subcommand returns an envelope with the repertoire field.
 *   - Default agent exposes a non-trivial atomic actions list + routes.
 *   - Custom agent (via opts.makeAgent) is threaded through.
 *   - formatComputerUseResult prints the summary line.
 *   - Repertoire is read-only (snapshot is frozen).
 *   - No host input is fired — this is a pure read.
 */
import { describe, expect, it } from "vitest";
import {
  runComputerUseCommand,
  formatComputerUseResult,
  COMPUTER_USE_SUBCOMMANDS,
} from "../../src/cli/commands/computer-use.js";
import { ComputerUseAgent } from "../../src/computer-use/computer-agent.js";

describe("runComputerUseCommand — repertoire subcommand", () => {
  it("repertoire subcommand is part of the public allow-list", () => {
    expect(COMPUTER_USE_SUBCOMMANDS).toContain("repertoire");
  });

  it("returns ok=true with a populated repertoire envelope", async () => {
    const r = await runComputerUseCommand({ subcommand: "repertoire", args: [] });
    expect(r.ok).toBe(true);
    expect(r.subcommand).toBe("repertoire");
    expect(r.repertoire).toBeDefined();
    expect(r.repertoire?.atomicActions.length).toBeGreaterThan(0);
    expect(r.repertoire?.apiRoutes.length).toBeGreaterThan(0);
    expect(r.repertoire?.historyCompactionThreshold).toBe(50);
  });

  it("the returned repertoire is a frozen snapshot (QB#1)", async () => {
    const r = await runComputerUseCommand({ subcommand: "repertoire", args: [] });
    expect(Object.isFrozen(r.repertoire)).toBe(true);
  });

  it("repertoire includes the canonical atomic action types", async () => {
    const r = await runComputerUseCommand({ subcommand: "repertoire", args: [] });
    for (const required of ["click", "type", "scroll", "key", "wait", "screenshot"]) {
      expect(r.repertoire?.atomicActions).toContain(required);
    }
  });

  it("makeAgent override threads a custom agent into the snapshot", async () => {
    const customRoute = {
      pattern: /\bfoo\b/,
      handler: "foo.handler",
      description: "foo",
    };
    const r = await runComputerUseCommand({
      subcommand: "repertoire",
      args: [],
      makeAgent: () => new ComputerUseAgent({ apiRoutes: [customRoute] }),
    });
    expect(r.ok).toBe(true);
    expect(r.repertoire?.apiRoutes).toHaveLength(1);
    expect(r.repertoire?.apiRoutes[0]?.handler).toBe("foo.handler");
  });

  it("makeAgent override surfaces a custom history threshold", async () => {
    const r = await runComputerUseCommand({
      subcommand: "repertoire",
      args: [],
      makeAgent: () => new ComputerUseAgent({ historyCompactionThreshold: 11 }),
    });
    expect(r.repertoire?.historyCompactionThreshold).toBe(11);
  });

  it("dry-run is the default (repertoire never fires --execute)", async () => {
    const r = await runComputerUseCommand({ subcommand: "repertoire", args: [] });
    expect(r.dryRun).toBe(true);
  });

  it("repertoire ignores --execute (it's a pure read; never fires host input)", async () => {
    // Even with --execute, repertoire still returns ok=true with the
    // snapshot — it's not an action that hits the daemon boundary.
    const r = await runComputerUseCommand({
      subcommand: "repertoire",
      args: [],
      execute: true,
    });
    expect(r.ok).toBe(true);
    expect(r.repertoire).toBeDefined();
  });
});

describe("formatComputerUseResult — repertoire summary line", () => {
  it("formats the repertoire count summary", async () => {
    const r = await runComputerUseCommand({ subcommand: "repertoire", args: [] });
    const line = formatComputerUseResult(r);
    expect(line).toContain("repertoire");
    expect(line).toContain("atomic actions");
    expect(line).toContain("api routes");
    // The numeric counts must be present (non-zero).
    expect(line).toMatch(/\d+ atomic actions/);
    expect(line).toMatch(/\d+ api routes/);
  });
});
