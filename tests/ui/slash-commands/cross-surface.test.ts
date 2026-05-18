/**
 * Tests for /see and /computer-use slash command handlers.
 *
 * /see is exercised against a real on-disk temp file so we cover the
 * happy path (PNG buffer → IngestOk) and the failure path (missing file
 * → IngestErr "io_error"). /computer-use is exercised purely through
 * its dry-run path — no daemon involved, so we lock down the
 * normalization branches deterministically.
 */

import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CROSS_SURFACE_COMMANDS,
  registerCrossSurfaceCommands,
} from "../../../src/ui/slash-commands/handlers/cross-surface.js";
import {
  createSlashRouter,
  type SlashContext,
} from "../../../src/ui/slash-commands/index.js";

// ── Test fixtures ─────────────────────────────────────────────────────────

/** Minimal stub for SlashContext — handlers we test never read most fields. */
function makeContext(): SlashContext {
  return {
    sysMsg: () => undefined,
    sessionId: "test-session",
    getLastAssistantMessage: () => undefined,
    getLastEditedFile: () => undefined,
    env: process.env,
    setEnv: () => undefined,
    setGoal: () => undefined,
    getGoal: () => undefined,
    renameSession: () => true,
    forkSession: () => "forked",
    invokeReviewer: async () => undefined,
  };
}

let workDir: string;
beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "wotann-cross-surface-"));
});
afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

// ── Static shape ──────────────────────────────────────────────────────────

describe("CROSS_SURFACE_COMMANDS shape", () => {
  it("exports /see, /computer-use, /shell-version, /model-info", () => {
    const ids = CROSS_SURFACE_COMMANDS.map((c) => c.id).sort();
    expect(ids).toEqual(["/computer-use", "/model-info", "/see", "/shell-version"]);
  });

  it("registerCrossSurfaceCommands populates the supplied router", () => {
    const router = createSlashRouter();
    registerCrossSurfaceCommands(router);
    const ids = router.list().map((c) => c.id).sort();
    expect(ids).toEqual(["/computer-use", "/model-info", "/see", "/shell-version"]);
  });

  it("/shell-version is also reachable via the /tui-version alias", () => {
    const router = createSlashRouter();
    registerCrossSurfaceCommands(router);
    const resolved = router.resolve("/tui-version");
    expect(resolved).not.toBeNull();
    expect(resolved?.id).toBe("/shell-version");
  });

  it("/model-info is also reachable via the /model-size alias", () => {
    const router = createSlashRouter();
    registerCrossSurfaceCommands(router);
    const resolved = router.resolve("/model-size");
    expect(resolved).not.toBeNull();
    expect(resolved?.id).toBe("/model-info");
  });
});

describe("/model-info", () => {
  const handler = CROSS_SURFACE_COMMANDS.find((c) => c.id === "/model-info")!.handler;

  it("returns usage when arg is empty", async () => {
    const result = await handler(makeContext(), "");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/Usage: \/model-info/);
  });

  it("classifies a small model and returns tier + profile + config", async () => {
    const result = await handler(makeContext(), "qwen2.5-coder:7b");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/Tier:\s+SMALL/);
    expect(result.message).toMatch(/Params \(B\):\s*7/);
    expect(result.message).toMatch(/mandatoryRetrieval\s+true/);
  });

  it("classifies large model and shows light-touch config", async () => {
    const result = await handler(makeContext(), "claude-opus-4-7");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/Tier:\s+LARGE/);
    expect(result.message).toMatch(/mandatoryRetrieval\s+false/);
  });
});

describe("/shell-version", () => {
  const handler = CROSS_SURFACE_COMMANDS.find((c) => c.id === "/shell-version")!.handler;

  it("reports V3 as the single canonical shell (legacy/v2 retired)", async () => {
    const result = await handler(makeContext(), "");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/Active TUI shell: V3/);
    expect(result.message).toMatch(/single, canonical shell/);
    expect(result.message).toMatch(/retired/);
    // No more multi-shell resolver output — nothing to switch.
    expect(result.message).not.toMatch(/Source:|Switch to/);
  });
});

// ── /see ──────────────────────────────────────────────────────────────────

describe("/see", () => {
  const handler = CROSS_SURFACE_COMMANDS.find((c) => c.id === "/see")!.handler;

  it("returns usage when arg is empty", async () => {
    const result = await handler(makeContext(), "");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/Usage: \/see/);
  });

  it("returns structured failure for a missing file", async () => {
    const result = await handler(makeContext(), join(workDir, "does-not-exist.png"));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.reason).toMatch(/Vision ingest rejected/);
    expect(result.reason).toMatch(/io_error/);
  });

  it("returns kind/mime/size/sha for a valid PNG file", async () => {
    // 8-byte PNG signature + minimal IHDR chunk to make the sniffer happy.
    // The exact image isn't decoded — only magic bytes are inspected.
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
      0x00, 0x00, 0x00, 0x0d, // IHDR length
      0x49, 0x48, 0x44, 0x52, // "IHDR"
      0x00, 0x00, 0x00, 0x01, // width
      0x00, 0x00, 0x00, 0x01, // height
      0x08, 0x06, 0x00, 0x00, 0x00, // bit depth + color type + ...
      0x1f, 0x15, 0xc4, 0x89, // crc
    ]);
    const path = join(workDir, "ok.png");
    await writeFile(path, png);

    const result = await handler(makeContext(), path);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/Vision ingest OK/);
    expect(result.message).toMatch(/kind:\s+image/);
    expect(result.message).toMatch(/mime:\s+image\/png/);
    expect(result.message).toMatch(/sha256:\s+[0-9a-f]{64}/);
  });
});

// ── /computer-use ─────────────────────────────────────────────────────────

describe("/computer-use", () => {
  const handler = CROSS_SURFACE_COMMANDS.find((c) => c.id === "/computer-use")!.handler;

  it("returns help when arg is empty", async () => {
    const result = await handler(makeContext(), "");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/Usage: \/computer-use/);
  });

  it("dry-runs click with valid coords", async () => {
    const result = await handler(makeContext(), "click 100 200");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/\[dry-run\] click at \(100, 200\)/);
  });

  it("rejects click without 2 coords", async () => {
    const result = await handler(makeContext(), "click 100");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.reason).toMatch(/click expects 2 args/);
  });

  it("rejects click with non-numeric coords", async () => {
    const result = await handler(makeContext(), "click hello world");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.reason).toMatch(/coordinates must be numbers/);
  });

  it("dry-runs type with text", async () => {
    const result = await handler(makeContext(), 'type "hello world"');
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/\[dry-run\] type/);
  });

  it("dry-runs key combos", async () => {
    const result = await handler(makeContext(), "key cmd+c");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/\[dry-run\] key combo/);
  });

  it("dry-runs screenshot", async () => {
    const result = await handler(makeContext(), "screenshot");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/\[dry-run\] screenshot/);
  });

  it("dry-runs wait", async () => {
    const result = await handler(makeContext(), "wait 500");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/\[dry-run\] wait 500ms/);
  });

  it("rejects wait with negative ms", async () => {
    const result = await handler(makeContext(), "wait -5");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.reason).toMatch(/non-negative/);
  });

  it("dry-runs scroll with 3 numeric args", async () => {
    const result = await handler(makeContext(), "scroll 100 200 -3");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/\[dry-run\] scroll at \(100, 200\) delta=-3/);
  });

  it("dry-runs repertoire", async () => {
    const result = await handler(makeContext(), "repertoire");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/known action repertoires/);
  });

  it("dry-runs replay", async () => {
    const result = await handler(makeContext(), "replay session-1.jsonl");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.message).toMatch(/\[dry-run\] would replay session-1\.jsonl/);
  });

  it("rejects unknown subcommand with help", async () => {
    const result = await handler(makeContext(), "spaceship");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.reason).toMatch(/Unknown subcommand: spaceship/);
  });
});
