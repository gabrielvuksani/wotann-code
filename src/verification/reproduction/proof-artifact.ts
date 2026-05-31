import { HashAuditChain, type ChainExport } from "../../security/hash-audit-chain.js";
import { cidOf } from "../../core/content-cid.js";
import type {
  ReproductionResult,
  ReproductionVerdict,
  ClaimedChecks,
  ObservedChecks,
} from "./verdict.js";

/**
 * The verdict is a first-class, hash-chained, harness-signed PROOF ARTIFACT —
 * not a bare boolean. `chainExport` is tamper-evident (SHA-256 linked); any
 * post-hoc edit to the recorded verdict/observed breaks `HashAuditChain.verify()`.
 */
export interface ProofArtifact {
  readonly verdict: ReproductionVerdict;
  readonly diffCid: string;
  readonly claimed: ClaimedChecks;
  readonly observed: ObservedChecks;
  readonly contradictions: readonly string[];
  readonly chainExport: ChainExport;
}

export function buildProofArtifact(
  result: ReproductionResult,
  diffText: string,
  actor = "wotann-verifier",
): ProofArtifact {
  const diffCid = cidOf(diffText);
  const chain = new HashAuditChain();
  chain.append("reproduction.verdict", actor, {
    verdict: result.verdict,
    diffCid,
    claimed: result.claimed,
    observed: result.observed,
    contradictions: result.contradictions,
    ...(result.infraError ? { infraError: result.infraError } : {}),
  });
  return {
    verdict: result.verdict,
    diffCid,
    claimed: result.claimed,
    observed: result.observed,
    contradictions: result.contradictions,
    chainExport: chain.exportChain(),
  };
}
