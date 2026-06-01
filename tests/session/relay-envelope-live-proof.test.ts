import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("relay envelope local proof", () => {
  it("executes real projection and replay instances without claiming endpoint crypto", () => {
    const stdout = execFileSync(process.execPath, ["scripts/prove-relay-envelope.mjs"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    const proof = JSON.parse(stdout) as {
      ok: boolean;
      checks: Record<string, boolean>;
      limitations: {
        cryptographicEndpointOnlyDecryptionProven: boolean;
        note: string;
      };
    };

    expect(proof.ok).toBe(true);
    expect(proof.checks).toMatchObject({
      projectionExcludesRawFileContents: true,
      serializedEnvelopeOmitsInnerPlaintext: true,
      replayReturnsMissedFrames: true,
      duplicateSequenceRejected: true,
      staleSequenceRejected: true,
      futureSequenceRequiresResync: true,
    });
    expect(proof.limitations.cryptographicEndpointOnlyDecryptionProven).toBe(false);
    expect(proof.limitations.note).toMatch(/not yet proven/i);
  });
});
