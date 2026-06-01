import { describe, expect, it } from "vitest";
import {
  joinConfidentiality,
  joinIntegrity,
  joinLabels,
  type ConfidentialityLabel,
  type IntegrityLabel,
  type ProvenanceLabel,
} from "../../src/security/provenance-label.js";

const integrityLabels: readonly IntegrityLabel[] = ["trusted", "unknown", "untrusted"];
const confidentialityLabels: readonly ConfidentialityLabel[] = ["public", "private"];

describe("provenance label lattice", () => {
  it("joins integrity toward the least trusted input", () => {
    expect(joinIntegrity("trusted", "unknown")).toBe("unknown");
    expect(joinIntegrity("unknown", "untrusted")).toBe("untrusted");
    expect(joinIntegrity("trusted", "untrusted")).toBe("untrusted");
  });

  it("joins confidentiality toward the most private input", () => {
    expect(joinConfidentiality("public", "private")).toBe("private");
    expect(joinConfidentiality("private", "public")).toBe("private");
    expect(joinConfidentiality("public", "public")).toBe("public");
  });

  it("joins labels with a deterministic deduplicated origin union", () => {
    const trustedPublic: ProvenanceLabel = {
      integrity: "trusted",
      confidentiality: "public",
      origins: ["sha256:b", "sha256:a"],
    };
    const untrustedPrivate: ProvenanceLabel = {
      integrity: "untrusted",
      confidentiality: "private",
      origins: ["sha256:c", "sha256:a"],
    };

    expect(joinLabels(trustedPublic, untrustedPrivate)).toEqual({
      integrity: "untrusted",
      confidentiality: "private",
      origins: ["sha256:a", "sha256:b", "sha256:c"],
    });
    expect(trustedPublic.origins).toEqual(["sha256:b", "sha256:a"]);
    expect(untrustedPrivate.origins).toEqual(["sha256:c", "sha256:a"]);
  });

  it("is commutative, associative, and idempotent", () => {
    for (const integrity of integrityLabels) {
      for (const confidentiality of confidentialityLabels) {
        const label: ProvenanceLabel = {
          integrity,
          confidentiality,
          origins: [`sha256:${integrity}-${confidentiality}`],
        };
        expect(joinLabels(label, label)).toEqual(label);

        for (const otherIntegrity of integrityLabels) {
          for (const otherConfidentiality of confidentialityLabels) {
            const other: ProvenanceLabel = {
              integrity: otherIntegrity,
              confidentiality: otherConfidentiality,
              origins: [`sha256:${otherIntegrity}-${otherConfidentiality}`],
            };
            expect(joinLabels(label, other)).toEqual(joinLabels(other, label));

            const third: ProvenanceLabel = {
              integrity: "unknown",
              confidentiality: "private",
              origins: ["sha256:third"],
            };
            expect(joinLabels(joinLabels(label, other), third)).toEqual(
              joinLabels(label, joinLabels(other, third)),
            );
          }
        }
      }
    }
  });

  it("freezes joined labels and their origin arrays at runtime", () => {
    const joined = joinLabels(
      { integrity: "trusted", confidentiality: "public", origins: ["sha256:a"] },
      { integrity: "unknown", confidentiality: "private", origins: ["sha256:b"] },
    );

    expect(Object.isFrozen(joined)).toBe(true);
    expect(Object.isFrozen(joined.origins)).toBe(true);
  });
});
