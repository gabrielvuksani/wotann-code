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
  readonly candidateIndexSaturated?: true;
  readonly matchKind?: "exact-copy" | "conservative-saturation";
  readonly matchedArgumentPaths?: readonly string[];
}

export interface ProvenanceSourceRegistrar {
  registerSource(input: RegisterSourceInput): SourceSummary;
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

interface ExtractedCandidates {
  readonly candidates: readonly string[];
  readonly saturated: boolean;
}

interface OutgoingValue {
  readonly path: string;
  readonly value: string;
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
    const filePath = input.metadata?.["filePath"];
    const protectedPath = typeof filePath === "string" && this.scanner.isProtectedPath(filePath);
    const confidentiality =
      scan.clean && !protectedPath ? (input.confidentiality ?? "public") : "private";
    const label = freezeProvenanceLabel({
      integrity: input.integrity,
      confidentiality,
      origins: [origin],
    });
    const extracted = extractCandidates(input.content, this.candidateLimit);
    const summary: SourceSummary = Object.freeze({
      origin,
      kind: input.kind,
      label,
      preview: this.createPreview(input.content, confidentiality),
      ...(extracted.saturated ? { candidateIndexSaturated: true as const } : {}),
    });
    this.sources.push({
      summary,
      candidates: Object.freeze(extracted.candidates),
    });
    return summary;
  }

  traceArguments(args: unknown): ProvenanceTrace {
    const outgoing = extractOutgoingStrings(args);
    const matchingSources = new Map<string, SourceSummary>();
    let label: ProvenanceLabel | null = null;

    for (const source of this.sources) {
      const conservativelyMatches =
        source.summary.candidateIndexSaturated === true && outgoing.length > 0;
      const matchedArgumentPaths = conservativelyMatches
        ? outgoing.map(({ path }) => path)
        : exactCandidateMatchPaths(outgoing, source.candidates);
      if (matchedArgumentPaths.length === 0) continue;
      const existing = matchingSources.get(source.summary.origin);
      const joinedLabel = existing
        ? joinLabels(existing.label, source.summary.label)
        : source.summary.label;
      matchingSources.set(
        source.summary.origin,
        Object.freeze({
          ...(existing ?? source.summary),
          label: joinedLabel,
          preview:
            joinedLabel.confidentiality === "private"
              ? "[redacted]"
              : (existing?.preview ?? source.summary.preview),
          ...(existing?.candidateIndexSaturated === true || source.summary.candidateIndexSaturated === true
            ? { candidateIndexSaturated: true as const }
            : {}),
          matchKind:
            existing?.matchKind === "conservative-saturation" || conservativelyMatches
              ? "conservative-saturation"
              : "exact-copy",
          matchedArgumentPaths: Object.freeze(
            [...new Set([...(existing?.matchedArgumentPaths ?? []), ...matchedArgumentPaths])].sort(),
          ),
        }),
      );
      label = label ? joinLabels(label, source.summary.label) : source.summary.label;
    }

    const secretPatterns = [
      ...new Set(
        outgoing.flatMap(({ value }) =>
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

  private createPreview(content: string, confidentiality: ConfidentialityLabel): string {
    if (confidentiality === "private") return "[redacted]";
    return redactSecretText(this.scanner.redactContent(content)).slice(0, this.previewLength);
  }
}

function extractCandidates(content: string, limit: number): ExtractedCandidates {
  const candidates = new Set<string>();
  let saturated = false;
  const add = (value: string): void => {
    const candidate = value.trim();
    if (candidate.length < MIN_CANDIDATE_LENGTH || candidate.length > MAX_CANDIDATE_LENGTH) return;
    if (candidates.has(candidate)) return;
    if (candidates.size >= limit) {
      saturated = true;
      return;
    }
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

  return Object.freeze({
    candidates: Object.freeze([...candidates].sort()),
    saturated,
  });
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

function extractOutgoingStrings(value: unknown): readonly OutgoingValue[] {
  const strings: OutgoingValue[] = [];
  const seen = new Set<object>();

  const walk = (current: unknown, path: string): void => {
    if (typeof current === "string") {
      strings.push({ path, value: current });
      return;
    }
    if (typeof current === "number" || typeof current === "boolean") {
      strings.push({ path, value: String(current) });
      return;
    }
    if (Array.isArray(current)) {
      for (const [index, item] of current.entries()) walk(item, `${path}[${index}]`);
      return;
    }
    if (current === null || typeof current !== "object" || seen.has(current)) return;
    seen.add(current);
    for (const key of Object.keys(current).sort()) {
      walk((current as Record<string, unknown>)[key], `${path}.${key}`);
    }
  };

  walk(value, "$");
  return strings;
}

function exactCandidateMatchPaths(
  outgoingValues: readonly OutgoingValue[],
  candidates: readonly string[],
): readonly string[] {
  return outgoingValues
    .filter(({ value }) =>
      candidates.some((candidate) => value === candidate || value.includes(candidate)),
    )
    .map(({ path }) => path);
}
