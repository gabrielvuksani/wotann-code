import { describe, expect, it } from "vitest";
import { runTaintSubstrateProof } from "../../scripts/prove-taint-substrate.mjs";

describe("taint substrate live proof", () => {
  it("proves approval binding, drift denial, broker failure, and private exfiltration block", async () => {
    const proof = await runTaintSubstrateProof();

    expect(proof.ok).toBe(true);
    expect(proof.checks.tempRepositoryInitialized).toBe(true);
    expect(proof.checks.sideEffectAbsentBeforeApproval).toBe(true);
    expect(proof.checks.allowedBoundCommandExecuted).toBe(true);
    expect(proof.checks.driftedCommandDenied).toBe(true);
    expect(proof.checks.driftedSideEffectAbsent).toBe(true);
    expect(proof.checks.privateExternalActionBlocked).toBe(true);
    expect(proof.checks.privateBlockQueuedNoApproval).toBe(true);
    expect(proof.checks.missingBrokerDenied).toBe(true);
    expect(proof.checks.auditChainValid).toBe(true);
    expect(proof.receipt.actionDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(proof.receipt.origins.every((origin: string) => /^sha256:[0-9a-f]{64}$/.test(origin))).toBe(
      true,
    );
    expect(proof.serializedSummary).not.toContain(proof.secretFixture);
    expect(proof.receipt.previews.join("\n")).toContain("[redacted]");
  });
});
