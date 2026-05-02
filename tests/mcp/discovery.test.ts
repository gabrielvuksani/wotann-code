import { describe, expect, it } from "vitest";
import {
  discoverMcpServers,
  flattenDiscovered,
  totalUniqueServers,
} from "../../src/mcp/discovery.js";

describe("MCP discovery (port-first install UX)", () => {
  it("returns one entry per known source even when no config exists", async () => {
    const sources = await discoverMcpServers();
    expect(sources.length).toBeGreaterThanOrEqual(4);
    const ids = sources.map((s) => s.source);
    expect(ids).toContain("claude-desktop");
    expect(ids).toContain("cursor-global");
    expect(ids).toContain("windsurf");
    expect(ids).toContain("claude-code");
  });

  it("each source result is well-formed", async () => {
    const sources = await discoverMcpServers();
    for (const s of sources) {
      expect(typeof s.source).toBe("string");
      expect(typeof s.servers).toBe("object");
      expect(s.path === null || typeof s.path === "string").toBe(true);
      expect(s.error === null || typeof s.error === "string").toBe(true);
    }
  });

  it("returned source list is frozen (per QB#7 — caller can't mutate)", async () => {
    const sources = await discoverMcpServers();
    expect(Object.isFrozen(sources)).toBe(true);
  });

  it("totalUniqueServers handles empty input", () => {
    expect(totalUniqueServers([])).toBe(0);
  });

  it("totalUniqueServers dedupes across sources", () => {
    const fakeSources = [
      {
        source: "a",
        path: "/x",
        servers: { fs: { command: "node" }, git: { command: "node" } },
        error: null,
      },
      {
        source: "b",
        path: "/y",
        servers: { fs: { command: "node" }, web: { command: "node" } },
        error: null,
      },
    ] as const;
    expect(totalUniqueServers(fakeSources)).toBe(3);
  });

  it("flattenDiscovered tags each server with its source and dedupes", () => {
    const flat = flattenDiscovered([
      {
        source: "claude-desktop",
        path: "/x",
        servers: {
          fs: { command: "npx", args: ["-y", "fs-server"] },
        },
        error: null,
      },
      {
        source: "cursor-global",
        path: "/y",
        servers: {
          fs: { command: "different" },
          web: { command: "node" },
        },
        error: null,
      },
    ]);
    expect(Object.keys(flat).length).toBe(2);
    expect(flat["fs"]?.source).toBe("claude-desktop");
    expect(flat["fs"]?.command).toBe("npx");
    expect(flat["web"]?.source).toBe("cursor-global");
  });

  it("ignores entries with non-string command (honest stub per QB#3)", async () => {
    const sources = await discoverMcpServers();
    for (const s of sources) {
      for (const server of Object.values(s.servers)) {
        expect(typeof server.command).toBe("string");
      }
    }
  });
});
