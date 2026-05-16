/**
 * Wire test for the 12-factor enforcer ↔ yaml-manifest validator
 * (post-work audit #28).
 *
 * `src/intelligence/12factor/enforcer.ts` shipped fully implemented +
 * tested but had no production importer — a zombie module. The fix
 * threaded `validate` (renamed `validateAgent` at the import site) into
 * `validateManifest` so every parsed agent.yaml gets a 12-factor
 * compliance pass on top of structural validation.
 *
 * This test pins three properties:
 *   1. `validateManifest` invokes the 12-factor enforcer (via importer
 *      grep on the source file).
 *   2. Violations aggregate into the existing `ValidateResult.errors`
 *      array — same shape callers already handle.
 *   3. Per QB#6 honest-stubs, projections that cannot be proven from
 *      the manifest stay `unknown` and produce NO new errors. A bare
 *      manifest still validates.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

import {
  type AgentYamlManifest,
  validateManifest,
} from "../../src/agents/yaml-manifest.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const YAML_MANIFEST_SRC = readFileSync(
  join(__dirname, "../../src/agents/yaml-manifest.ts"),
  "utf-8",
);

describe("yaml-manifest ↔ 12-factor enforcer wire (audit #28)", () => {
  it("yaml-manifest.ts imports the enforcer's `validate` (as validateAgent)", () => {
    expect(YAML_MANIFEST_SRC).toMatch(
      /import\s*\{[^}]*validate\s+as\s+validateAgent[^}]*\}\s*from\s*["'][^"']*12factor\/enforcer/s,
    );
  });

  it("validateManifest calls validateAgent on the projected spec", () => {
    expect(YAML_MANIFEST_SRC).toMatch(/validateAgent\(\s*factorSpec\s*\)/);
  });

  it("aggregates 12-factor violations into the existing errors[] array", () => {
    // The wire MUST push messages into the same `errors` collector
    // that structural errors use, so callers don't need two paths.
    expect(YAML_MANIFEST_SRC).toMatch(
      /errors\.push\(\s*[`"']12-factor violation/,
    );
  });

  // ── Behavior: projection + aggregation ─────────────────────

  it("validates a bare-minimum manifest with zero new errors (QB#6 honest unknown)", () => {
    // No tools, no prompt, no callable_agents → every 12-factor field
    // is `undefined` → enforcer returns all `unknown` → zero violations.
    const m: AgentYamlManifest = Object.freeze({
      name: "minimal-agent",
      version: 1 as const,
    });
    const result = validateManifest(m);
    expect(result.ok).toBe(true);
  });

  it("validates a rich manifest without 12-factor violations when projections pass", () => {
    // systemPrompt → ownsPrompts=true (P2/P12), tools → toolsAreStructured=true
    // (P1/P4) and triggerable=true (P11). All passes, no violations.
    const m: AgentYamlManifest = Object.freeze({
      name: "rich-agent",
      version: 1 as const,
      systemPrompt: "You are a helpful agent.",
      tools: Object.freeze(["search", "read"]) as readonly string[],
      callableAgents: Object.freeze(["sub-agent"]) as readonly string[],
    });
    const result = validateManifest(m);
    expect(result.ok).toBe(true);
  });

  it("rolls structural errors AND 12-factor errors into the same result", () => {
    // Use an INVALID structural shape (empty name) so we hit the early
    // structural errors[] path. The 12-factor block runs unconditionally
    // (after structural checks complete) so any future "violated" field
    // would land in the same errors[] array.
    const m = Object.freeze({
      name: "",
      version: 1 as const,
    }) as unknown as AgentYamlManifest;
    const result = validateManifest(m);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.errors[0]).toContain("name");
  });

  it("does NOT regress the existing structural validation path", () => {
    // mcp_server with stdio transport requires a command. Pre-wire,
    // this error was the only thing in errors[]. Post-wire it still is.
    const m: AgentYamlManifest = Object.freeze({
      name: "broken-mcp",
      version: 1 as const,
      mcpServers: Object.freeze([
        Object.freeze({ name: "x", transport: "stdio" }),
      ]) as readonly never[],
    }) as AgentYamlManifest;
    const result = validateManifest(m);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => /stdio.*command/.test(e))).toBe(true);
  });

  it("returns a frozen errors array (QB#1 immutable)", () => {
    const m = Object.freeze({
      name: "",
      version: 999 as unknown as 1,
    }) as AgentYamlManifest;
    const result = validateManifest(m);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.isFrozen(result.errors)).toBe(true);
  });
});
