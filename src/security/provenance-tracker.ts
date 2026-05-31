import { createHash } from "node:crypto";
import { redactSecretText } from "./secret-redactor.js";
import { SecretScanner } from "./secret-scanner.js";
import {
  freezeProvenanceLabel,
  joinLabels,
  type ConfidentialityLabel,
  type IntegrityLabel,
  type ProvenanceLabel,
} from "./provenance-label.js";

export type ProvenanceSourceKind =
  | "user-input"
  | "workspace-file"
  | "tool-output"
  | "web-content"
  | "inbound-message"
  | "screenshot-ocr"
  | "browser-dom"
  | "browser-ax"
  | "unknown";

export interface RegisterSourceInput {
  readonly kind: ProvenanceSourceKind;
  readonly content: string;
  readonly integrity: IntegrityLabel;
  readonly confidentiality?: ConfidentialityLabel;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface SourceSummary {
  readonly origin: string;
  readonly kind: ProvenanceSourceKind;
  readonly label: ProvenanceLabel;
  readonly preview: string;
}

export interface ProvenanceTrace {
  readonly label: ProvenanceLabel;
  readonly sources: readonly SourceSummary[];
  readonly secretPatterns: readonly string[];
}

export interface ProvenanceTrackerOptions {
  readonly scanner?: SecretScanner;
  readonly previewLength?: number;
  readonly candidateLimit?: number;
}

interface SourceRecord {
  readonly summary: SourceSummary;
  readonly candidates: readonly string[];
}

const MIN_CANDIDATE_LENGTH = 8;
const MAX_CANDIDATE_LENGTH = 4_096;
const DEFAULT_PREVIEW_LENGTH = 160;
const DEFAULT_CANDIDATE_LIMIT = 512;
const TOKEN_PATTERN = /[A-Za-z0-9_./:@?&=%+~-]{8,}/g;
const UNKNOWN_PUBLIC: ProvenanceLabel = freezeProvenanceLabel({
  integrity: "unknown",
  confidentiality: "public",
  origins: [],
});

export class ProvenanceTracker {
  private readonly scanner: SecretScanner;
  private readonly previewLength: number;
  private readonly candidateLimit: number;
  private readonly sources: SourceRecord[] = [];

  constructor(options: ProvenanceTrackerOptions = {}) {
    this.scanner = options.scanner ?? new SecretScanner();
    this.previewLength = options.previewLength ?? DEFAULT_PREVIEW_LENGTH;
    this.candidateLimit = options.candidateLimit ?? DEFAULT_CANDIDATE_LIMIT;
  }

  registerSource(input: RegisterSourceInput): SourceSummary {
    const origin = `sha256:${createHash("sha256").update(input.content).digest("hex")}`;
    const scan = this.scanner.scanText(input.content, input.kind);
    const confidentiality = scan.clean ? (input.confidentiality ?? "public") : "private";
    const label = freezeProvenanceLabel({
      integrity: input.integrity,
      confidentiality,
      origins: [origin],
    });
    const summary: SourceSummary = Object.freeze({
      origin,
      kind: input.kind,
      label,
      preview: this.createPreview(input.content),
    });
    this.sources.push({
      summary,
      candidates: Object.freeze(extractCandidates(input.content, this.candidateLimit)),
    });
    return summary;
  }

  traceArguments(args: unknown): ProvenanceTrace {
    const outgoing = extractOutgoingStrings(args);
    const matchingSources = new Map<string, SourceSummary>();
    let label: ProvenanceLabel | null = null;

    for (const source of this.sources) {
      if (!hasExactCandidateMatch(outgoing, source.candidates)) continue;
      matchingSources.set(source.summary.origin, source.summary);
      label = label ? joinLabels(label, source.summary.label) : source.summary.label;
    }

    const secretPatterns = [
      ...new Set(
        outgoing.flatMap((value) =>
          this.scanner.scanText(value, "taint-sink").findings.map((finding) => finding.pattern),
        ),
      ),
    ].sort();

    const tracedLabel = label ?? UNKNOWN_PUBLIC;
    if (secretPatterns.length > 0 && tracedLabel.confidentiality !== "private") {
      label = freezeProvenanceLabel({ ...tracedLabel, confidentiality: "private" });
    }

    const sources = Object.freeze(
      [...matchingSources.values()].sort((left, right) => left.origin.localeCompare(right.origin)),
    );
    return Object.freeze({
      label: freezeProvenanceLabel(label ?? tracedLabel),
      sources,
      secretPatterns: Object.freeze(secretPatterns),
    });
  }

  private createPreview(content: string): string {
    return redactSecretText(this.scanner.redactContent(content)).slice(0, this.previewLength);
  }
}

function extractCandidates(content: string, limit: number): readonly string[] {
  const candidates = new Set<string>();
  const add = (value: string): void => {
    if (candidates.size >= limit) return;
    const candidate = value.trim();
    if (candidate.length < MIN_CANDIDATE_LENGTH || candidate.length > MAX_CANDIDATE_LENGTH) return;
    candidates.add(candidate);
  };

  add(content);
  for (const line of content.split(/\r?\n/)) add(line);
  for (const match of content.matchAll(TOKEN_PATTERN)) {
    add(match[0]);
    add(match[0].replace(/^[.!?,;:]+|[.!?,;:]+$/g, ""));
    for (const part of match[0].split(/[=,:;]+/)) add(part);
  }

  try {
    collectStructuredStrings(JSON.parse(content) as unknown, add);
  } catch {
    // Plain text source.
  }

  return [...candidates].sort();
}

function collectStructuredStrings(value: unknown, add: (value: string) => void): void {
  if (typeof value === "string") {
    add(value);
    return;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    add(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStructuredStrings(item, add);
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const key of Object.keys(value).sort()) {
    collectStructuredStrings((value as Record<string, unknown>)[key], add);
  }
}

function extractOutgoingStrings(value: unknown): readonly string[] {
  const strings: string[] = [];
  const seen = new Set<object>();

  const walk = (current: unknown): void => {
    if (typeof current === "string") {
      strings.push(current);
      return;
    }
    if (typeof current === "number" || typeof current === "boolean") {
      strings.push(String(current));
      return;
    }
    if (Array.isArray(current)) {
      for (const item of current) walk(item);
      return;
    }
    if (current === null || typeof current !== "object" || seen.has(current)) return;
    seen.add(current);
    for (const key of Object.keys(current).sort()) {
      walk((current as Record<string, unknown>)[key]);
    }
  };

  walk(value);
  return strings;
}

function hasExactCandidateMatch(
  outgoingValues: readonly string[],
  candidates: readonly string[],
): boolean {
  return outgoingValues.some((outgoing) =>
    candidates.some((candidate) => outgoing === candidate || outgoing.includes(candidate)),
  );
}
