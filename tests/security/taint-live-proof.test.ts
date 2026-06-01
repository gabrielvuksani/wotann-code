import { describe, expect, it } from "vitest";
import { runTaintSubstrateProof } from "../../scripts/prove-taint-substrate.mjs";

describe("taint substrate live proof", () => {
  it("proves live coding, browser, OCR, advisory, and mixed-origin receipt paths", async () => {
    const proof = await runTaintSubstrateProof();

    expect(proof.ok).toBe(true);
    expect(proof.checks.tempRepositoryInitialized).toBe(true);
    expect(proof.checks.sideEffectAbsentBeforeApproval).toBe(true);
    expect(proof.checks.allowedBoundCommandExecuted).toBe(true);
    expect(proof.checks.driftedCommandDenied).toBe(true);
    expect(proof.checks.driftedSideEffectAbsent).toBe(true);
    expect(proof.checks.privateWorkspaceReadRegistered).toBe(true);
    expect(proof.checks.privateExternalActionBlocked).toBe(true);
    expect(proof.checks.privateBlockQueuedNoApproval).toBe(true);
    expect(proof.checks.privateReceiptHasMixedOrigins).toBe(true);
    expect(proof.checks.missingBrokerDenied).toBe(true);
    expect(proof.checks.browserDomCopyDeniedBeforeMutation).toBe(true);
    expect(proof.checks.ocrCopiedTypeRequiresApproval).toBe(true);
    expect(proof.checks.visualDisagreementAdvisoryOnly).toBe(true);
    expect(proof.checks.auditChainValid).toBe(true);
    expect(proof.receipt.actionDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(proof.receipt.origins.every((origin: string) => /^sha256:[0-9a-f]{64}$/.test(origin))).toBe(
      true,
    );
    expect(proof.serializedSummary).not.toContain(proof.secretFixture);
    expect(proof.receipt.origins.length).toBeGreaterThanOrEqual(2);
    expect(proof.receipt.previews.join("\n")).toContain("[redacted]");
  });
});
