export const SESSION_TASK_SCHEMA_VERSION = 1 as const;

export const MAX_COMPANION_PREVIEW_CHARS = 512;
export const MAX_COMPANION_EVENT_SUMMARY_CHARS = 512;
export const MAX_COMPANION_METADATA_CHARS = 512;
export const MAX_COMPANION_DISPLAY_CWD_CHARS = 1024;
export const MAX_COMPANION_COST_AMOUNT = Number.MAX_SAFE_INTEGER;
export const MAX_COMPANION_RECENT_EVENTS = 100;
export const MAX_COMPANION_PENDING_APPROVALS = 100;
export const MAX_COMPANION_VERIFICATIONS = 100;
export const MAX_COMPANION_SURFACE_PRESENCE = 32;
export const MAX_COMPANION_TAINT_LABELS_PER_APPROVAL = 64;
export const MAX_COMPANION_TAINT_LABEL_CHARS = 128;

export interface SessionProviderRef {
  readonly id: string;
  readonly model?: string;
}

export interface SessionMcpServerRef {
  readonly id: string;
  readonly status: string;
}

export type SessionReversibilityTier =
  | "reversible"
  | "conditionally-reversible"
  | "irreversible";

export interface SessionApprovalProjection {
  readonly id: string;
  readonly summary: string;
  readonly taintLabels: readonly string[];
  readonly taintSetDigest: string;
  readonly reversibilityTier: SessionReversibilityTier;
  readonly createdAt: string;
}

export interface SessionVerificationProjection {
  readonly id: string;
  readonly status: "pending" | "passed" | "failed";
  readonly summary: string;
  readonly verifier: string;
  readonly updatedAt: string;
}

export interface SessionProgressProjection {
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly status: string;
}

export interface SessionCostProjection {
  readonly currency: string;
  readonly amount: number;
}

export interface SessionSurfacePresence {
  readonly surface: string;
  readonly status: string;
  readonly updatedAt: string;
}

export interface SessionTaskEvent {
  readonly id: string;
  readonly sequence: number;
  readonly type: string;
  readonly timestamp: string;
  readonly summary: string;
  readonly diff?: string;
  readonly terminal?: string;
  readonly rawFileContent?: string;
}

export interface SessionTaskSnapshot {
  readonly schemaVersion: typeof SESSION_TASK_SCHEMA_VERSION;
  readonly id: string;
  readonly revision: number;
  readonly cwd: string;
  readonly provider: SessionProviderRef;
  readonly mcpServers: readonly SessionMcpServerRef[];
  readonly events: readonly SessionTaskEvent[];
  readonly pendingApprovals: readonly SessionApprovalProjection[];
  readonly verifications: readonly SessionVerificationProjection[];
  readonly progress: SessionProgressProjection;
  readonly cost: SessionCostProjection;
  readonly surfacePresence: readonly SessionSurfacePresence[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SessionTaskEventInput {
  id: string;
  sequence: number;
  type: string;
  timestamp: string;
  summary: string;
  diff?: string;
  terminal?: string;
  rawFileContent?: string;
}

export interface SessionApprovalProjectionInput {
  id: string;
  summary: string;
  taintLabels: string[];
  taintSetDigest: string;
  reversibilityTier: SessionReversibilityTier;
  createdAt: string;
}

export interface SessionTaskSnapshotInput {
  id: string;
  revision: number;
  cwd: string;
  provider: {
    id: string;
    model?: string;
  };
  mcpServers: Array<{
    id: string;
    status: string;
  }>;
  events: SessionTaskEventInput[];
  pendingApprovals: SessionApprovalProjectionInput[];
  verifications: Array<{
    id: string;
    status: SessionVerificationProjection["status"];
    summary: string;
    verifier: string;
    updatedAt: string;
  }>;
  progress: {
    completedSteps: number;
    totalSteps: number;
    status: string;
  };
  cost: {
    currency: string;
    amount: number;
  };
  surfacePresence: Array<{
    surface: string;
    status: string;
    updatedAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface BoundedTextPreview {
  readonly text: string;
  readonly truncated: boolean;
  readonly originalLength: number;
}

export interface CompanionEventProjection {
  readonly id: string;
  readonly sequence: number;
  readonly type: string;
  readonly timestamp: string;
  readonly summary: string;
  readonly diffPreview?: BoundedTextPreview;
  readonly terminalPreview?: BoundedTextPreview;
}

export interface CompanionSessionProjection {
  readonly schemaVersion: typeof SESSION_TASK_SCHEMA_VERSION;
  readonly id: string;
  readonly revision: number;
  readonly displayCwd: string;
  readonly provider: SessionProviderRef;
  readonly recentEvents: readonly CompanionEventProjection[];
  readonly pendingApprovals: readonly SessionApprovalProjection[];
  readonly verifications: readonly SessionVerificationProjection[];
  readonly progress: SessionProgressProjection;
  readonly cost: SessionCostProjection;
  readonly surfacePresence: readonly SessionSurfacePresence[];
  readonly updatedAt: string;
}

export interface CompanionProjectionOptions {
  readonly previewMaxChars?: number;
  readonly recentEventLimit?: number;
}

function freezeArray<T>(values: readonly T[]): readonly T[] {
  return Object.freeze([...values]);
}

function freezeObject<T extends object>(value: T): Readonly<T> {
  return Object.freeze(value);
}

function assertNonNegativeSafeInteger(label: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
}

function assertPositiveSafeInteger(label: string, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer`);
  }
}

function assertMaxChars(label: string, value: string, maxChars: number): void {
  if (value.length > maxChars) {
    throw new Error(`${label} exceeds ${maxChars} chars`);
  }
}

function assertMaxItems(label: string, value: readonly unknown[], maxItems: number): void {
  if (value.length > maxItems) {
    throw new Error(`${label} exceeds ${maxItems} items`);
  }
}

function cloneProvider(provider: SessionTaskSnapshotInput["provider"]): SessionProviderRef {
  return freezeObject({
    id: provider.id,
    ...(provider.model === undefined ? {} : { model: provider.model }),
  });
}

function cloneEvent(event: SessionTaskEventInput): SessionTaskEvent {
  assertNonNegativeSafeInteger("event sequence", event.sequence);
  return freezeObject({
    id: event.id,
    sequence: event.sequence,
    type: event.type,
    timestamp: event.timestamp,
    summary: event.summary,
    ...(event.diff === undefined ? {} : { diff: event.diff }),
    ...(event.terminal === undefined ? {} : { terminal: event.terminal }),
    ...(event.rawFileContent === undefined ? {} : { rawFileContent: event.rawFileContent }),
  });
}

function cloneApproval(
  approval: SessionApprovalProjectionInput,
): SessionApprovalProjection {
  return freezeObject({
    id: approval.id,
    summary: approval.summary,
    taintLabels: freezeArray(approval.taintLabels),
    taintSetDigest: approval.taintSetDigest,
    reversibilityTier: approval.reversibilityTier,
    createdAt: approval.createdAt,
  });
}

function cloneVerification(
  verification: SessionTaskSnapshotInput["verifications"][number],
): SessionVerificationProjection {
  return freezeObject({ ...verification });
}

function cloneProgress(
  progress: SessionTaskSnapshotInput["progress"],
): SessionProgressProjection {
  assertNonNegativeSafeInteger("progress completedSteps", progress.completedSteps);
  assertNonNegativeSafeInteger("progress totalSteps", progress.totalSteps);
  return freezeObject({ ...progress });
}

function cloneCost(cost: SessionTaskSnapshotInput["cost"]): SessionCostProjection {
  if (
    !Number.isFinite(cost.amount) ||
    cost.amount < 0 ||
    cost.amount > MAX_COMPANION_COST_AMOUNT
  ) {
    throw new Error(`cost amount must be between 0 and ${MAX_COMPANION_COST_AMOUNT}`);
  }
  return freezeObject({ ...cost });
}

function cloneSurfacePresence(
  presence: SessionTaskSnapshotInput["surfacePresence"][number],
): SessionSurfacePresence {
  return freezeObject({ ...presence });
}

function boundedPreview(value: string, maxChars: number): BoundedTextPreview {
  return freezeObject({
    text: value.slice(0, maxChars),
    truncated: value.length > maxChars,
    originalLength: value.length,
  });
}

function projectEvent(event: SessionTaskEvent, previewMaxChars: number): CompanionEventProjection {
  assertMaxChars("event id", event.id, MAX_COMPANION_METADATA_CHARS);
  assertMaxChars("event type", event.type, MAX_COMPANION_METADATA_CHARS);
  assertMaxChars("event timestamp", event.timestamp, MAX_COMPANION_METADATA_CHARS);
  assertMaxChars("event summary", event.summary, MAX_COMPANION_EVENT_SUMMARY_CHARS);
  return freezeObject({
    id: event.id,
    sequence: event.sequence,
    type: event.type,
    timestamp: event.timestamp,
    summary: event.summary,
    ...(event.diff === undefined
      ? {}
      : { diffPreview: boundedPreview(event.diff, previewMaxChars) }),
    ...(event.terminal === undefined
      ? {}
      : { terminalPreview: boundedPreview(event.terminal, previewMaxChars) }),
  });
}

export function createSessionTaskSnapshot(input: SessionTaskSnapshotInput): SessionTaskSnapshot {
  assertNonNegativeSafeInteger("revision", input.revision);

  const events = input.events
    .map((event, inputIndex) => ({ event: cloneEvent(event), inputIndex }))
    .sort((a, b) => a.event.sequence - b.event.sequence || a.inputIndex - b.inputIndex)
    .map(({ event }) => event);

  return freezeObject({
    schemaVersion: SESSION_TASK_SCHEMA_VERSION,
    id: input.id,
    revision: input.revision,
    cwd: input.cwd,
    provider: cloneProvider(input.provider),
    mcpServers: freezeArray(
      input.mcpServers.map((server) => freezeObject({ ...server })),
    ),
    events: freezeArray(events),
    pendingApprovals: freezeArray(input.pendingApprovals.map(cloneApproval)),
    verifications: freezeArray(input.verifications.map(cloneVerification)),
    progress: cloneProgress(input.progress),
    cost: cloneCost(input.cost),
    surfacePresence: freezeArray(input.surfacePresence.map(cloneSurfacePresence)),
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
  });
}

export function buildCompanionSessionProjection(
  snapshot: SessionTaskSnapshot,
  options: CompanionProjectionOptions = {},
): CompanionSessionProjection {
  const previewMaxChars = options.previewMaxChars ?? MAX_COMPANION_PREVIEW_CHARS;
  const recentEventLimit = options.recentEventLimit ?? MAX_COMPANION_RECENT_EVENTS;
  assertPositiveSafeInteger("previewMaxChars", previewMaxChars);
  assertPositiveSafeInteger("recentEventLimit", recentEventLimit);
  if (previewMaxChars > MAX_COMPANION_PREVIEW_CHARS) {
    throw new Error(`previewMaxChars exceeds ${MAX_COMPANION_PREVIEW_CHARS}`);
  }
  if (recentEventLimit > MAX_COMPANION_RECENT_EVENTS) {
    throw new Error(`recentEventLimit exceeds ${MAX_COMPANION_RECENT_EVENTS}`);
  }
  assertMaxChars("session id", snapshot.id, MAX_COMPANION_METADATA_CHARS);
  assertMaxChars("displayCwd", snapshot.cwd, MAX_COMPANION_DISPLAY_CWD_CHARS);
  assertMaxChars("provider id", snapshot.provider.id, MAX_COMPANION_METADATA_CHARS);
  if (snapshot.provider.model !== undefined) {
    assertMaxChars("provider model", snapshot.provider.model, MAX_COMPANION_METADATA_CHARS);
  }
  assertMaxChars("progress status", snapshot.progress.status, MAX_COMPANION_METADATA_CHARS);
  assertMaxChars("cost currency", snapshot.cost.currency, MAX_COMPANION_METADATA_CHARS);
  assertMaxChars("session updatedAt", snapshot.updatedAt, MAX_COMPANION_METADATA_CHARS);
  assertMaxItems(
    "pendingApprovals",
    snapshot.pendingApprovals,
    MAX_COMPANION_PENDING_APPROVALS,
  );
  assertMaxItems("verifications", snapshot.verifications, MAX_COMPANION_VERIFICATIONS);
  assertMaxItems(
    "surfacePresence",
    snapshot.surfacePresence,
    MAX_COMPANION_SURFACE_PRESENCE,
  );
  for (const presence of snapshot.surfacePresence) {
    assertMaxChars("surface presence surface", presence.surface, MAX_COMPANION_METADATA_CHARS);
    assertMaxChars("surface presence status", presence.status, MAX_COMPANION_METADATA_CHARS);
    assertMaxChars("surface presence updatedAt", presence.updatedAt, MAX_COMPANION_METADATA_CHARS);
  }

  return freezeObject({
    schemaVersion: SESSION_TASK_SCHEMA_VERSION,
    id: snapshot.id,
    revision: snapshot.revision,
    displayCwd: snapshot.cwd,
    provider: cloneProvider(snapshot.provider),
    recentEvents: freezeArray(
      snapshot.events.slice(-recentEventLimit).map((event) => projectEvent(event, previewMaxChars)),
    ),
    pendingApprovals: freezeArray(
      snapshot.pendingApprovals.map((approval) => {
        assertMaxChars("pending approval id", approval.id, MAX_COMPANION_METADATA_CHARS);
        assertMaxChars(
          "pending approval summary",
          approval.summary,
          MAX_COMPANION_EVENT_SUMMARY_CHARS,
        );
        assertMaxChars(
          "pending approval taintSetDigest",
          approval.taintSetDigest,
          MAX_COMPANION_METADATA_CHARS,
        );
        assertMaxChars(
          "pending approval createdAt",
          approval.createdAt,
          MAX_COMPANION_METADATA_CHARS,
        );
        assertMaxItems(
          "pending approval taintLabels",
          approval.taintLabels,
          MAX_COMPANION_TAINT_LABELS_PER_APPROVAL,
        );
        for (const label of approval.taintLabels) {
          assertMaxChars("pending approval taint label", label, MAX_COMPANION_TAINT_LABEL_CHARS);
        }
        return cloneApproval({
          ...approval,
          taintLabels: [...approval.taintLabels],
        });
      }),
    ),
    verifications: freezeArray(
      snapshot.verifications.map((verification) => {
        assertMaxChars("verification id", verification.id, MAX_COMPANION_METADATA_CHARS);
        assertMaxChars(
          "verification summary",
          verification.summary,
          MAX_COMPANION_EVENT_SUMMARY_CHARS,
        );
        assertMaxChars("verification verifier", verification.verifier, MAX_COMPANION_METADATA_CHARS);
        assertMaxChars(
          "verification updatedAt",
          verification.updatedAt,
          MAX_COMPANION_METADATA_CHARS,
        );
        return cloneVerification(verification);
      }),
    ),
    progress: freezeObject({ ...snapshot.progress }),
    cost: freezeObject({ ...snapshot.cost }),
    surfacePresence: freezeArray(snapshot.surfacePresence.map(cloneSurfacePresence)),
    updatedAt: snapshot.updatedAt,
  });
}
