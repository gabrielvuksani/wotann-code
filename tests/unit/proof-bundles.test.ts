import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeAutonomousProofBundle } from "../../src/orchestration/proof-bundles.js";
import { getTierModel } from "../_helpers/model-tier.js";

// PROVIDER-AGNOSTIC: model id is fixture metadata for the proof bundle;
// the test asserts on summary/sessionId/verificationOutput fields, not
// on a specific model. Wave DH-3.
const FIXTURE_TIER = getTierModel("balanced");

describe("Autonomous proof bundles", () => {
  it("writes a machine-readable proof bundle for autonomous runs", () => {
    const workingDir = mkdtempSync(join(tmpdir(), "wotann-proof-"));

    try {
      const path = writeAutonomousProofBundle({
        workingDir,
        task: "Fix failing tests",
        result: {
          success: true,
          totalCycles: 1,
          totalDurationMs: 1200,
          totalCostUsd: 0.02,
          totalTokens: 900,
          exitReason: "tests-pass",
          strategy: "direct",
          filesChanged: ["src/index.ts"],
          cycles: [{
            cycle: 0,
            action: "Fix failing tests",
            output: "Patched the failing assertion",
            verificationOutput: "All tests passed",
            testsPass: true,
            typecheckPass: true,
            lintPass: true,
            durationMs: 1200,
            strategy: "direct",
            heartbeatOk: true,
            contextUsage: 0.42,
            tokensUsed: 900,
            costUsd: 0.02,
          }],
        },
        runtimeStatus: {
          providers: ["anthropic"],
          activeProvider: "anthropic",
          activeModel: FIXTURE_TIER.model,
          hookCount: 19,
          middlewareLayers: 18,
          memoryEnabled: true,
          sessionId: "session-123",
          totalTokens: 900,
          totalCost: 0.02,
          currentMode: "autonomous",
          traceEntries: 3,
          semanticIndexSize: 2,
          skillCount: 15,
          contextPercent: 0.115,
          messageCount: 4,
        },
        contextBudget: {
          totalTokens: 200_000,
          systemPromptTokens: 4_000,
          memoryTokens: 2_000,
          toolSchemaTokens: 1_000,
          conversationTokens: 8_000,
          reservedOutputTokens: 8_000,
          availableTokens: 177_000,
          usagePercent: 0.115,
          pressureLevel: "green",
        },
        contextCapability: {
          provider: FIXTURE_TIER.provider,
          model: FIXTURE_TIER.model,
          totalTokens: 200_000,
          documentedMaxTokens: 1_000_000,
          reservedOutputTokens: 8_000,
          cachingSupported: true,
          activationMode: "beta-header",
          notes: "Extended context requires explicit enablement.",
          extendedContextEnabled: false,
        },
        providerOverride: "anthropic",
        modelOverride: FIXTURE_TIER.model,
      });

      expect(existsSync(path)).toBe(true);

      const parsed = JSON.parse(readFileSync(path, "utf-8")) as {
        summary: { exitReason: string };
        runtime?: { sessionId: string };
        cycles: Array<{ verificationOutput: string }>;
      };

      expect(parsed.summary.exitReason).toBe("tests-pass");
      expect(parsed.runtime?.sessionId).toBe("session-123");
      expect(parsed.cycles[0]?.verificationOutput).toContain("All tests passed");
    } finally {
      rmSync(workingDir, { recursive: true, force: true });
    }
  });

  it("labels self-reported finalChecks with explicit provenance (a claim is not proof)", () => {
    const workingDir = mkdtempSync(join(tmpdir(), "wotann-proof-prov-"));
    try {
      const path = writeAutonomousProofBundle({
        workingDir,
        task: "Fix failing tests",
        result: {
          success: true,
          totalCycles: 1,
          totalDurationMs: 800,
          totalCostUsd: 0.01,
          totalTokens: 500,
          exitReason: "tests-pass",
          strategy: "direct",
          filesChanged: ["src/index.ts"],
          cycles: [{
            cycle: 0,
            action: "Fix failing tests",
            output: "Patched",
            verificationOutput: "self-claimed pass",
            testsPass: true,
            typecheckPass: true,
            lintPass: true,
            durationMs: 800,
            strategy: "direct",
            heartbeatOk: true,
            contextUsage: 0.2,
            tokensUsed: 500,
            costUsd: 0.01,
          }],
        },
      });

      const parsed = JSON.parse(readFileSync(path, "utf-8")) as {
        verification: { finalChecks: { source: string; testsPass: boolean } | null };
      };
      // The agent's own testsPass is a CLAIM until independently reproduced (V7).
      expect(parsed.verification.finalChecks).not.toBeNull();
      expect(parsed.verification.finalChecks?.source).toBe("self-reported");
    } finally {
      rmSync(workingDir, { recursive: true, force: true });
    }
  });
});
