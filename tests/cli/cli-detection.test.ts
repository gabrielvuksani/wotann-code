import { describe, expect, it } from "vitest";
import { CLI_REGISTRY, detectInstalledCLIs, detectOne } from "../../src/cli/cli-detection.js";

describe("cli-detection (port: multica CLI scoreboard)", () => {
  it("registry contains 8 remote-capable CLIs and is frozen", () => {
    expect(CLI_REGISTRY.length).toBe(8);
    expect(Object.isFrozen(CLI_REGISTRY)).toBe(true);
    const ids = CLI_REGISTRY.map((c) => c.id);
    expect(ids).toContain("claude-code");
    expect(ids).toContain("codex");
    expect(ids).toContain("hermes");
    expect(ids).toContain("openclaw");
    expect(ids).not.toContain("ollama");
    expect(ids).toContain("aider");
  });

  it("each CLI definition has required fields", () => {
    for (const def of CLI_REGISTRY) {
      expect(typeof def.id).toBe("string");
      expect(def.id.length).toBeGreaterThan(0);
      expect(typeof def.displayName).toBe("string");
      expect(Array.isArray(def.binaryNames)).toBe(true);
      expect(def.binaryNames.length).toBeGreaterThan(0);
    }
  });

  it("detectInstalledCLIs returns a result for every registry entry", async () => {
    const results = await detectInstalledCLIs({ timeoutMs: 2_000 });
    for (const def of CLI_REGISTRY) {
      expect(results[def.id]).toBeDefined();
      expect(typeof results[def.id]?.installed).toBe("boolean");
    }
  });

  it("detectOne reports `installed: false` for a non-existent binary", async () => {
    const result = await detectOne(
      {
        id: "ghost-cli",
        displayName: "Ghost",
        binaryNames: ["wotann-test-ghost-binary-that-does-not-exist-anywhere"],
      },
      1_000,
    );
    expect(result.installed).toBe(false);
    expect(result.version).toBe(null);
    expect(result.path).toBe(null);
  });

  it("returned map is frozen (per QB#7 — caller can't mutate cached result)", async () => {
    const results = await detectInstalledCLIs({ timeoutMs: 1_000 });
    expect(Object.isFrozen(results)).toBe(true);
  });

  it("detectOne respects timeout (no hang on broken probe)", async () => {
    const start = Date.now();
    const result = await detectOne(
      {
        id: "slow",
        displayName: "Slow",
        binaryNames: ["wotann-test-nonexistent"],
      },
      500,
    );
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(2_000);
    expect(result.installed).toBe(false);
  });
});
