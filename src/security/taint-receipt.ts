import { createHash, randomUUID } from "node:crypto";
import { freezeProvenanceLabel, type ProvenanceLabel } from "./provenance-label.js";
import type { SourceSummary } from "./provenance-tracker.js";
import { redactSecretText } from "./secret-redactor.js";
import { SecretScanner } from "./secret-scanner.js";

export interface TaintAction {
  readonly tool: string;
  readonly args: unknown;
  readonly cwd: string;
}

export type TaintSinkKind =
  | "none"
  | "read-only"
  | "local-write"
  | "local-exec"
  | "destructive"
  | "external-communication"
  | "gui-mutation";

export type TaintVerdict = "receipt" | "allow" | "require-approval" | "block";

export interface TaintReceipt {
  readonly id: string;
  readonly sessionId: string;
  readonly createdAt: string;
  readonly sink: TaintSinkKind;
  readonly verdict: TaintVerdict;
  readonly actionDigest: string;
  readonly tool: string;
  readonly cwd: string;
  readonly label: ProvenanceLabel;
  readonly originPreviews: readonly SourceSummary[];
  readonly reason: string;
}

export interface CreateTaintReceiptInput {
  readonly sessionId: string;
  readonly action: TaintAction;
  readonly sink: TaintSinkKind;
  readonly verdict: TaintVerdict;
  readonly label: ProvenanceLabel;
  readonly sources: readonly SourceSummary[];
  readonly reason: string;
  readonly now?: () => number;
  readonly id?: () => string;
}

const RECEIPT_PREVIEW_LIMIT = 160;

export function canonicalizeTaintAction(action: TaintAction): string {
  return stableSerialize({ tool: action.tool, args: action.args, cwd: action.cwd });
}

export function digestTaintAction(action: TaintAction): string {
  return `sha256:${createHash("sha256").update(canonicalizeTaintAction(action)).digest("hex")}`;
}

export function createTaintReceipt(input: CreateTaintReceiptInput): TaintReceipt {
  const scanner = new SecretScanner();
  return Object.freeze({
    id: input.id ? input.id() : randomUUID(),
    sessionId: input.sessionId,
    createdAt: new Date(input.now ? input.now() : Date.now()).toISOString(),
    sink: input.sink,
    verdict: input.verdict,
    actionDigest: digestTaintAction(input.action),
    tool: input.action.tool,
    cwd: input.action.cwd,
    label: freezeProvenanceLabel(input.label),
    originPreviews: Object.freeze(input.sources.map((source) => snapshotSource(source, scanner))),
    reason: input.reason,
  });
}

export function stableSerialize(value: unknown): string {
  return serialize(value, new Set<object>());
}

function serialize(value: unknown, seen: Set<object>): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  }
  if (typeof value === "bigint") return JSON.stringify(`${value.toString()}n`);
  if (typeof value === "undefined") return JSON.stringify("[undefined]");
  if (typeof value === "symbol") return JSON.stringify(value.toString());
  if (typeof value === "function") return JSON.stringify("[function]");
  if (seen.has(value)) return JSON.stringify("[circular]");

  seen.add(value);
  if (Array.isArray(value)) {
    const serialized = `[${value.map((item) => serialize(item, seen)).join(",")}]`;
    seen.delete(value);
    return serialized;
  }

  const record = value as Record<string, unknown>;
  const serialized = `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${serialize(record[key], seen)}`)
    .join(",")}}`;
  seen.delete(value);
  return serialized;
}

function snapshotSource(source: SourceSummary, scanner: SecretScanner): SourceSummary {
  return Object.freeze({
    origin: source.origin,
    kind: source.kind,
    label: freezeProvenanceLabel(source.label),
    preview:
      source.label.confidentiality === "private"
        ? "[redacted]"
        : redactSecretText(scanner.redactContent(source.preview)).slice(0, RECEIPT_PREVIEW_LIMIT),
    ...(source.candidateIndexSaturated === true ? { candidateIndexSaturated: true as const } : {}),
    ...(source.matchKind ? { matchKind: source.matchKind } : {}),
    ...(source.matchedArgumentPaths
      ? { matchedArgumentPaths: Object.freeze([...source.matchedArgumentPaths]) }
      : {}),
  });
}
