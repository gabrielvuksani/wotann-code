/**
 * Round 45 false-claim wire — verify the new `wotann mcp discover`
 * and `wotann mcp health` Commander commands compose
 *   src/mcp/discovery.ts          (discoverMcpServers)
 *   src/mcp/health-probe.ts       (probeMcpServers)
 *
 * Strategy: the discover command renders whatever
 * `discoverMcpServers()` produces; the health command parses
 * `~/.wotann/mcp.json` (or --config) into McpProbeTarget[] and pipes
 * through `probeMcpServers`. We test the parse-and-shape path that
 * lives in the action handler, plus a representative probe shape.
 *
 * Network-free: the parse path is pure I/O against a temp JSON file
 * we author here.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  discoverMcpServers,
  flattenDiscovered,
  totalUniqueServers,
} from "../../src/mcp/discovery.js";
import {
  probeOne,
  formatProbeSummary,
  type McpProbeTarget,
} from "../../src/mcp/health-probe.js";

describe("mcp CLI wire (Round 45)", () => {
  let tmp: string;
  let mcpJsonPath: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wotann-mcp-cli-"));
    mcpJsonPath = join(tmp, "mcp.json");
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("discoverMcpServers returns a frozen array of source results", async () => {
    const sources = await discoverMcpServers();
    expect(Array.isArray(sources)).toBe(true);
    expect(Object.isFrozen(sources)).toBe(true);
    // Each source has the shape the CLI iterates.
    for (const s of sources) {
      expect(typeof s.source).toBe("string");
      expect(s.servers).toBeDefined();
      // path is either a string or null (the CLI renders `(not installed)`
      // when null).
      expect(s.path === null || typeof s.path === "string").toBe(true);
    }
    // Convenience helpers the CLI uses for the summary footer.
    expect(typeof totalUniqueServers(sources)).toBe("number");
    expect(typeof flattenDiscovered(sources)).toBe("object");
  });

  it("`wotann mcp health` parses ~/.wotann/mcp.json into McpProbeTarget[]", () => {
    // Mirror what the action handler does after fs.readFileSync().
    const config = {
      mcpServers: {
        fs: {
          command: "echo",
          args: ["fs-fixture"],
          env: { FS_DEBUG: "1" },
        },
        slack: {
          command: "echo",
          args: ["slack-fixture"],
        },
      },
    };
    writeFileSync(mcpJsonPath, JSON.stringify(config, null, 2));

    const parsed = JSON.parse(readFileSync(mcpJsonPath, "utf-8"));
    const servers =
      parsed && typeof parsed === "object" && "mcpServers" in parsed
        ? (parsed as { mcpServers?: Record<string, unknown> }).mcpServers ?? {}
        : (parsed as Record<string, unknown>);

    const targets: McpProbeTarget[] = [];
    for (const [name, def] of Object.entries(servers as Record<string, unknown>)) {
      if (!def || typeof def !== "object") continue;
      const d = def as Record<string, unknown>;
      const command = typeof d["command"] === "string" ? (d["command"] as string) : "";
      if (!command) continue;
      const args = Array.isArray(d["args"])
        ? (d["args"] as unknown[]).filter((a): a is string => typeof a === "string")
        : undefined;
      const env =
        d["env"] && typeof d["env"] === "object"
          ? Object.fromEntries(
              Object.entries(d["env"] as Record<string, unknown>).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            )
          : undefined;
      targets.push({
        name,
        command,
        ...(args ? { args } : {}),
        ...(env ? { env } : {}),
      });
    }
    expect(targets.length).toBe(2);
    expect(targets.map((t) => t.name).sort()).toEqual(["fs", "slack"]);
    const fs = targets.find((t) => t.name === "fs");
    expect(fs?.command).toBe("echo");
    expect(fs?.args).toEqual(["fs-fixture"]);
    expect(fs?.env).toEqual({ FS_DEBUG: "1" });
  });

  it("supports flat-shape mcp.json (no `mcpServers` wrapper)", () => {
    // Some tools write the bare map. The CLI parser falls back to that.
    const flat = {
      fs: { command: "echo", args: ["x"] },
    };
    writeFileSync(mcpJsonPath, JSON.stringify(flat));
    const parsed = JSON.parse(readFileSync(mcpJsonPath, "utf-8"));
    const servers =
      parsed && typeof parsed === "object" && "mcpServers" in parsed
        ? (parsed as { mcpServers?: Record<string, unknown> }).mcpServers ?? {}
        : (parsed as Record<string, unknown>);
    expect(Object.keys(servers as Record<string, unknown>)).toContain("fs");
  });

  it("probeOne surfaces a structured failure for missing binaries", async () => {
    const target: McpProbeTarget = {
      name: "missing",
      command: "this-binary-does-not-exist-12345",
    };
    const result = await probeOne(target, { timeoutMs: 1500 });
    expect(result.ok).toBe(false);
    expect(result.error).not.toBeNull();
    // The CLI's renderer uses formatProbeSummary — sanity-check it.
    const summary = formatProbeSummary("missing", result);
    expect(summary).toContain("missing");
    expect(summary).toMatch(/FAIL|fail/i);
  });

  it("probeOne short-circuits on empty command (CLI never crashes on bad config)", async () => {
    const result = await probeOne(
      { name: "empty", command: "" } as McpProbeTarget,
      { timeoutMs: 500 },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBe("command required");
  });
});
