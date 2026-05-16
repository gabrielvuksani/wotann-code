/**
 * CLI-wire test for `wotann architect-implement <prompt>` (post-work
 * audit #24).
 *
 * `src/orchestration/architect-implement.ts` shipped fully implemented
 * and tested but had no production importer — a zombie module. This
 * test pins three properties of the wire:
 *
 *   1. `src/index.ts` registers the `architect-implement` command and
 *      imports `runArchitectImplement` from the orchestration module.
 *   2. The action handler uses the same `LlmCallable` shape the
 *      orchestration module documents, so the underlying contract is
 *      preserved end-to-end.
 *   3. The orchestration module behaves correctly when called with the
 *      provider-driven callable the CLI hands it — including the
 *      honest-stub flags the CLI surfaces to the user.
 *
 * If any of these regresses the CLI is silently broken even if the
 * orchestration module continues to pass its own unit tests.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

import {
  runArchitectImplement,
  type LlmCallable,
} from "../../src/orchestration/architect-implement.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const INDEX_SRC = readFileSync(join(__dirname, "../../src/index.ts"), "utf-8");

describe("architect-implement CLI wire (audit #24)", () => {
  it("registers an `architect-implement <prompt>` command in src/index.ts", () => {
    expect(INDEX_SRC).toMatch(/\.command\(\s*["']architect-implement <prompt>["']\s*\)/);
  });

  it("imports runArchitectImplement from the orchestration module", () => {
    // The wire MUST go through the orchestration module, not a
    // re-implementation pasted inside index.ts. Index uses lazy
    // dynamic imports (`await import(...)`), not static `from`.
    expect(INDEX_SRC).toMatch(
      /\{\s*runArchitectImplement\s*\}\s*=\s*await\s+import\(\s*["'][^"']*orchestration\/architect-implement/,
    );
  });

  it("forwards both --architect-provider and --implementer-provider options", () => {
    expect(INDEX_SRC).toContain("--architect-provider");
    expect(INDEX_SRC).toContain("--implementer-provider");
  });

  it("surfaces stub flags to the user (QB#6 honest-stub warning)", () => {
    // If the CLI silently swallowed `architectStub`/`implementerStub`,
    // users would mistake fixture output for a real LLM run.
    expect(INDEX_SRC).toMatch(/architectStub.*implementerStub/s);
  });

  // ── Behavior contract the CLI relies on ─────────────────────

  it("orchestration returns honest fixture flags when no LLM is wired", async () => {
    // Mirrors the path the CLI takes when no provider is reachable —
    // the LlmCallable still resolves (to an empty string from the
    // runtime), so `architectStub` and `implementerStub` will be FALSE
    // because callables are present. We pin the stub-true path here
    // for completeness (the orchestration unit test pins the opposite).
    const result = await runArchitectImplement("test task");
    expect(result.architectStub).toBe(true);
    expect(result.implementerStub).toBe(true);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("LlmCallable shape matches what the CLI builds (prompt -> string)", async () => {
    // Replicates the CLI's `makeLlm` shape: a closure that takes a
    // string and returns a Promise<string>. If the LlmCallable type
    // ever drifts, this test breaks at the type level.
    let prompts: string[] = [];
    const architect: LlmCallable = async (p) => {
      prompts.push(p);
      return "SPEC";
    };
    const implementer: LlmCallable = async (p) => {
      prompts.push(p);
      return "CODE";
    };
    const result = await runArchitectImplement("build a calc", {
      architectLlm: architect,
      implementerLlm: implementer,
    });
    expect(result.architectStub).toBe(false);
    expect(result.implementerStub).toBe(false);
    expect(result.spec).toBe("SPEC");
    expect(result.implementation).toBe("CODE");
    expect(prompts).toHaveLength(2);
    // The architect prompt must contain the user's task verbatim.
    expect(prompts[0]).toContain("build a calc");
    // The implementer prompt must embed the architect's spec.
    expect(prompts[1]).toContain("SPEC");
  });
});
