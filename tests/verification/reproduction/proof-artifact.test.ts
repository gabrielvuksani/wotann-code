import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HashAuditChain } from "../../../src/security/hash-audit-chain.js";
import { buildProofArtifact } from "../../../src/verification/reproduction/proof-artifact.js";
import { decideReproductionVerdict } from "../../../src/verification/reproduction/verdict.js";

const result = decideReproductionVerdict({
  claimed: { testsPass: true, typecheckPass: true, lintPass: true },
  observed: { testsPass: false, typecheckPass: true, lintPass: true },
  tampered: false,
});

describe("buildProofArtifact", () => {
  it("produces a tamper-evident artifact carrying the verdict + a diff CID", () => {
    const art = buildProofArtifact(result, "diff --git a/x b/x\n+broke");
    expect(art.verdict).toBe("contradicted");
    expect(art.diffCid).toMatch(/^[0-9a-z]{3}$/); // cidOf default length 3
    expect(art.chainExport.valid).toBe(true);
    expect(art.chainExport.entries.length).toBe(1);
    expect(art.chainExport.entries[0]!.action).toBe("reproduction.verdict");
  });

  it("the hash chain detects post-hoc tampering of the recorded verdict", () => {
    const art = buildProofArtifact(result, "diff");
    // Simulate an attacker flipping the recorded verdict after the fact while
    // keeping the original (now-stale) hash:
    const tampered = {
      ...art.chainExport,
      entries: art.chainExport.entries.map((e) => ({
        ...e,
        data: { ...e.data, verdict: "reproduced" },
      })),
    };
    const dir = mkdtempSync(join(tmpdir(), "wotann-proof-"));
    try {
      const p = join(dir, "chain.json");
      writeFileSync(p, JSON.stringify(tampered), "utf-8");
      const chain = new HashAuditChain();
      // loadFromFile re-verifies the chain; the tampered data no longer
      // matches the stored hash, so it must reject the load.
      expect(chain.loadFromFile(p)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
