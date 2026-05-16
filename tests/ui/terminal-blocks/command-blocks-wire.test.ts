/**
 * Command-blocks wire test — proves
 * `src/orchestration/agent-flows/command-blocks.ts::CommandBlock` is now
 * reachable through the terminal-blocks UI primitive via the
 * `BlockEntry` discriminated union.
 *
 * Coverage:
 *   - Re-export: `CommandBlock` and `CommandBlockStatus` are exported from
 *     terminal-blocks/block.ts so UI callers no longer need to reach into
 *     the orchestration tree directly.
 *   - Discriminated union shape: `BlockEntry` correctly tags OSC and
 *     command variants and TypeScript narrows them via `kind`.
 *   - osc133Entry / commandEntry constructors return frozen, immutable
 *     instances (QB #19 immutable updates).
 *   - blockEntryId is source-agnostic — same accessor works for both
 *     variants.
 *   - commandEntriesFrom / osc133EntriesFrom filter helpers split a mixed
 *     timeline correctly with no allocation surprises on empty input.
 *   - End-to-end: a real CommandBlock built via command-blocks helpers
 *     (createBlock → startBlock → attachOutput → finalizeBlock) wraps
 *     into a BlockEntry intact (no field loss).
 *   - Existing Block shape is unchanged — backward-compat for the 3
 *     pre-existing callers (App.tsx, TerminalBlocksView, lib.ts).
 */

import { describe, it, expect } from "vitest";
import {
  BlockBuffer,
  osc133Entry,
  commandEntry,
  blockEntryId,
  commandEntriesFrom,
  osc133EntriesFrom,
  type Block,
  type BlockEntry,
  type CommandBlock,
  type CommandBlockStatus,
} from "../../../src/ui/terminal-blocks/block.js";
import {
  createBlock,
  startBlock,
  attachOutput,
  finalizeBlock,
  serializeBlock,
  blocksByStatus,
} from "../../../src/orchestration/agent-flows/command-blocks.js";

// ── Re-export surface ────────────────────────────────────────

describe("Command-blocks wire — re-exports from terminal-blocks/block.ts", () => {
  it("CommandBlock type is reachable via terminal-blocks/block.ts", () => {
    // Build a CommandBlock via command-blocks helpers, then assign to
    // the re-exported type alias to assert structural identity.
    const cb: CommandBlock = createBlock("c1", "echo hi", "2026-05-15T00:00:00Z");
    expect(cb.id).toBe("c1");
    expect(cb.command).toBe("echo hi");
    expect(cb.status).toBe("pending");
  });

  it("CommandBlockStatus union is reachable for type narrowing", () => {
    const statuses: readonly CommandBlockStatus[] = [
      "pending",
      "running",
      "succeeded",
      "failed",
      "cancelled",
    ];
    expect(statuses).toHaveLength(5);
  });
});

// ── BlockEntry discriminated union ───────────────────────────

describe("Command-blocks wire — BlockEntry discriminated union", () => {
  it("commandEntry wraps a CommandBlock under kind:'command'", () => {
    const cb = createBlock("cb-1", "ls", "2026-05-15T00:00:00Z");
    const entry = commandEntry(cb);
    expect(entry.kind).toBe("command");
    if (entry.kind === "command") {
      expect(entry.block).toBe(cb);
      expect(entry.block.id).toBe("cb-1");
      expect(entry.block.command).toBe("ls");
    }
  });

  it("osc133Entry wraps a Block under kind:'osc133'", () => {
    const osc: Block = Object.freeze({
      id: "blk-1",
      promptText: "$ ",
      commandText: "echo hi",
      output: "hi\n",
      exitCode: 0,
      startedAt: 1000,
      endedAt: 1010,
      durationMs: 10,
    });
    const entry = osc133Entry(osc);
    expect(entry.kind).toBe("osc133");
    if (entry.kind === "osc133") {
      expect(entry.block).toBe(osc);
    }
  });

  it("returns are frozen (QB #19 immutability)", () => {
    const cb = createBlock("imm-1", "x", "2026-05-15T00:00:00Z");
    const cmdEntry = commandEntry(cb);
    const osc: Block = Object.freeze({
      id: "blk-imm",
      promptText: "",
      commandText: "",
      output: "",
    });
    const oscWrap = osc133Entry(osc);
    expect(Object.isFrozen(cmdEntry)).toBe(true);
    expect(Object.isFrozen(oscWrap)).toBe(true);
  });

  it("blockEntryId is source-agnostic — works for both variants", () => {
    const cb = createBlock("cb-id", "cmd", "2026-05-15T00:00:00Z");
    expect(blockEntryId(commandEntry(cb))).toBe("cb-id");
    const osc: Block = Object.freeze({
      id: "blk-id",
      promptText: "",
      commandText: "",
      output: "",
    });
    expect(blockEntryId(osc133Entry(osc))).toBe("blk-id");
  });
});

// ── Filter helpers ───────────────────────────────────────────

describe("Command-blocks wire — filter helpers split mixed timelines", () => {
  it("commandEntriesFrom returns only command-flavored blocks", () => {
    const cb = createBlock("c1", "ls", "2026-05-15T00:00:00Z");
    const cb2 = createBlock("c2", "pwd", "2026-05-15T00:00:00Z");
    const osc: Block = Object.freeze({
      id: "blk-1",
      promptText: "",
      commandText: "",
      output: "",
    });
    const timeline: BlockEntry[] = [
      commandEntry(cb),
      osc133Entry(osc),
      commandEntry(cb2),
    ];
    const cmds = commandEntriesFrom(timeline);
    expect(cmds).toHaveLength(2);
    expect(cmds[0]?.id).toBe("c1");
    expect(cmds[1]?.id).toBe("c2");
  });

  it("osc133EntriesFrom returns only OSC-flavored blocks", () => {
    const cb = createBlock("c1", "ls", "2026-05-15T00:00:00Z");
    const osc1: Block = Object.freeze({
      id: "blk-1",
      promptText: "",
      commandText: "",
      output: "",
    });
    const osc2: Block = Object.freeze({
      id: "blk-2",
      promptText: "",
      commandText: "",
      output: "",
    });
    const timeline: BlockEntry[] = [
      osc133Entry(osc1),
      commandEntry(cb),
      osc133Entry(osc2),
    ];
    const oscs = osc133EntriesFrom(timeline);
    expect(oscs).toHaveLength(2);
    expect(oscs[0]?.id).toBe("blk-1");
    expect(oscs[1]?.id).toBe("blk-2");
  });

  it("filter helpers on empty input produce empty output (no surprises)", () => {
    expect(commandEntriesFrom([])).toEqual([]);
    expect(osc133EntriesFrom([])).toEqual([]);
  });
});

// ── End-to-end with command-blocks lifecycle ─────────────────

describe("Command-blocks wire — full lifecycle through the union", () => {
  it("create → start → append → finalize → entry preserves all fields", () => {
    const b0 = createBlock("life-1", "echo hi", "2026-05-15T00:00:00Z");
    const b1 = startBlock(b0);
    const b2 = attachOutput(b1, "hi\n");
    const b3 = finalizeBlock(b2, "succeeded", 0);
    const entry = commandEntry(b3);
    expect(entry.kind).toBe("command");
    if (entry.kind === "command") {
      expect(entry.block.status).toBe("succeeded");
      expect(entry.block.output).toBe("hi\n");
      expect(entry.block.exitCode).toBe(0);
    }
    // The original blocks are still immutable — each helper returned a new
    // object; the entry wrapper does not introduce shared mutable state.
    expect(b0.status).toBe("pending");
    expect(b1.status).toBe("running");
  });

  it("blocksByStatus from command-blocks.ts still works through the union", () => {
    const a = finalizeBlock(
      startBlock(createBlock("a", "x", "t0")),
      "succeeded",
      0,
    );
    const b = finalizeBlock(
      startBlock(createBlock("b", "y", "t0")),
      "failed",
      1,
    );
    const c = finalizeBlock(
      startBlock(createBlock("c", "z", "t0")),
      "succeeded",
      0,
    );
    const succeeded = blocksByStatus([a, b, c], "succeeded");
    expect(succeeded).toHaveLength(2);
    // Wrap into entries and confirm the union filter agrees with the raw filter.
    const entries: BlockEntry[] = [a, b, c].map(commandEntry);
    expect(commandEntriesFrom(entries)).toHaveLength(3);
    expect(commandEntriesFrom(entries).filter((cb) => cb.status === "succeeded")).toHaveLength(2);
  });

  it("serializeBlock from command-blocks.ts produces stable JSON for entries", () => {
    const cb = finalizeBlock(
      attachOutput(startBlock(createBlock("ser-1", "ls", "t0")), "out"),
      "succeeded",
      0,
    );
    const entry = commandEntry(cb);
    expect(entry.kind).toBe("command");
    if (entry.kind === "command") {
      const json = serializeBlock(entry.block);
      const parsed = JSON.parse(json);
      expect(parsed.id).toBe("ser-1");
      expect(parsed.status).toBe("succeeded");
      expect(parsed.exitCode).toBe(0);
      expect(parsed.output).toBe("out");
    }
  });
});

// ── Backward-compat: existing Block path stays untouched ─────

describe("Command-blocks wire — backward-compatibility for OSC Block path", () => {
  it("BlockBuffer still emits the original Block shape (no kind discriminator)", () => {
    const buffer = new BlockBuffer({
      now: () => 100,
      nextId: () => "blk-bc",
    });
    buffer.consume({ kind: "prompt-begin" });
    buffer.consume({ kind: "command-begin" });
    buffer.consume({ kind: "text", text: "echo hi" });
    buffer.consume({ kind: "output-begin" });
    buffer.consume({ kind: "text", text: "hi\n" });
    const completed = buffer.consume({ kind: "output-end", exitCode: 0 });
    expect(completed).not.toBeNull();
    if (completed) {
      expect(completed.id).toBe("blk-bc");
      expect(completed.commandText).toBe("echo hi");
      expect(completed.output).toBe("hi\n");
      // The existing Block interface has no `kind` field — that lives on
      // BlockEntry, not Block itself. Proves the 3 pre-existing consumers
      // see the same shape.
      expect("kind" in completed).toBe(false);
    }
  });
});
