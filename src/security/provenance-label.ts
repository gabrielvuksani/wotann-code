export type IntegrityLabel = "trusted" | "unknown" | "untrusted";
export type ConfidentialityLabel = "public" | "private";

export interface ProvenanceLabel {
  readonly integrity: IntegrityLabel;
  readonly confidentiality: ConfidentialityLabel;
  readonly origins: readonly string[];
}

const INTEGRITY_RANK: Readonly<Record<IntegrityLabel, number>> = {
  trusted: 0,
  unknown: 1,
  untrusted: 2,
};

const CONFIDENTIALITY_RANK: Readonly<Record<ConfidentialityLabel, number>> = {
  public: 0,
  private: 1,
};

export function joinIntegrity(left: IntegrityLabel, right: IntegrityLabel): IntegrityLabel {
  return INTEGRITY_RANK[left] >= INTEGRITY_RANK[right] ? left : right;
}

export function joinConfidentiality(
  left: ConfidentialityLabel,
  right: ConfidentialityLabel,
): ConfidentialityLabel {
  return CONFIDENTIALITY_RANK[left] >= CONFIDENTIALITY_RANK[right] ? left : right;
}

export function joinLabels(left: ProvenanceLabel, right: ProvenanceLabel): ProvenanceLabel {
  return freezeProvenanceLabel({
    integrity: joinIntegrity(left.integrity, right.integrity),
    confidentiality: joinConfidentiality(left.confidentiality, right.confidentiality),
    origins: [...new Set([...left.origins, ...right.origins])].sort(),
  });
}

export function freezeProvenanceLabel(label: ProvenanceLabel): ProvenanceLabel {
  return Object.freeze({
    integrity: label.integrity,
    confidentiality: label.confidentiality,
    origins: Object.freeze([...label.origins]),
  });
}
