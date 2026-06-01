import { describe, expect, it } from "vitest";
import {
  SESSION_TASK_SCHEMA_VERSION,
  MAX_COMPANION_COST_AMOUNT,
  MAX_COMPANION_EVENT_SUMMARY_CHARS,
  MAX_COMPANION_METADATA_CHARS,
  MAX_COMPANION_PENDING_APPROVALS,
  buildCompanionSessionProjection,
  createSessionTaskSnapshot,
  type SessionTaskSnapshotInput,
} from "../../src/session/canonical-session-task.js";

const RAW_FILE_MARKER = "RAW-FILE-CONTENT-MUST-NOT-LEAVE-THE-DAEMON";

function makeInput(
  overrides: Partial<SessionTaskSnapshotInput> = {},
): SessionTaskSnapshotInput {
  return {
    id: "session-1",
    revision: 7,
    cwd: "/Users/example/private-repo",
    provider: { id: "openai", model: "codex-1" },
    mcpServers: [{ id: "github", status: "connected" }],
    events: [
      {
        id: "event-2",
        sequence: 2,
        type: "terminal",
        timestamp: "2026-06-01T05:00:02.000Z",
        summary: "test output",
        terminal: "terminal ".repeat(20),
      },
      {
        id: "event-1",
        sequence: 1,
        type: "diff",
        timestamp: "2026-06-01T05:00:01.000Z",
        summary: "edited src/index.ts",
        diff: "diff ".repeat(20),
        rawFileContent: RAW_FILE_MARKER,
      },
      {
        id: "event-3a",
        sequence: 3,
        type: "status",
        timestamp: "2026-06-01T05:00:03.000Z",
        summary: "first equal-sequence event",
      },
      {
        id: "event-3b",
        sequence: 3,
        type: "status",
        timestamp: "2026-06-01T05:00:04.000Z",
        summary: "second equal-sequence event",
      },
    ],
    pendingApprovals: [
      {
        id: "approval-1",
        summary: "publish package",
        taintLabels: ["private-workspace", "credential-adjacent"],
        taintSetDigest: "sha256:approval-taint",
        reversibilityTier: "irreversible",
        createdAt: "2026-06-01T05:00:05.000Z",
      },
    ],
    verifications: [
      {
        id: "verification-1",
        status: "passed",
        summary: "reproduced in worktree",
        verifier: "reproduction-boundary",
        updatedAt: "2026-06-01T05:00:06.000Z",
      },
    ],
    progress: { completedSteps: 3, totalSteps: 5, status: "running" },
    cost: { currency: "USD", amount: 1.25 },
    surfacePresence: [
      {
        surface: "desktop",
        status: "online",
        updatedAt: "2026-06-01T05:00:07.000Z",
      },
    ],
    createdAt: "2026-06-01T05:00:00.000Z",
    updatedAt: "2026-06-01T05:00:07.000Z",
    ...overrides,
  };
}

describe("canonical immutable session/task snapshots", () => {
  it("pins schema version 1 on full snapshots and companion projections", () => {
    const snapshot = createSessionTaskSnapshot(makeInput());
    const projection = buildCompanionSessionProjection(snapshot);

    expect(SESSION_TASK_SCHEMA_VERSION).toBe(1);
    expect(snapshot.schemaVersion).toBe(1);
    expect(projection.schemaVersion).toBe(1);
  });

  it("rejects missing, negative, fractional, and unsafe revisions", () => {
    for (const revision of [undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        createSessionTaskSnapshot({
          ...makeInput(),
          revision,
        } as SessionTaskSnapshotInput),
      ).toThrow(/revision/i);
    }
  });

  it("returns cloned, deeply frozen nested values", () => {
    const input = makeInput();
    const snapshot = createSessionTaskSnapshot(input);

    input.events[0]!.summary = "mutated caller value";
    input.pendingApprovals[0]!.taintLabels.push("mutated-label");

    expect(snapshot.events[1]!.summary).toBe("test output");
    expect(snapshot.pendingApprovals[0]!.taintLabels).toEqual([
      "private-workspace",
      "credential-adjacent",
    ]);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.events)).toBe(true);
    expect(Object.isFrozen(snapshot.events[0])).toBe(true);
    expect(Object.isFrozen(snapshot.pendingApprovals[0]!.taintLabels)).toBe(true);
    expect(Object.isFrozen(snapshot.provider)).toBe(true);
    expect(Object.isFrozen(snapshot.progress)).toBe(true);
  });

  it("orders events by sequence while preserving equal-sequence input order", () => {
    const snapshot = createSessionTaskSnapshot(makeInput());

    expect(snapshot.events.map((event) => event.id)).toEqual([
      "event-1",
      "event-2",
      "event-3a",
      "event-3b",
    ]);
  });

  it("projects bounded previews without raw file contents", () => {
    const snapshot = createSessionTaskSnapshot(makeInput());
    const projection = buildCompanionSessionProjection(snapshot, {
      previewMaxChars: 12,
      recentEventLimit: 4,
    });
    const diffEvent = projection.recentEvents.find((event) => event.type === "diff");
    const terminalEvent = projection.recentEvents.find((event) => event.type === "terminal");

    expect(JSON.stringify(projection)).not.toContain(RAW_FILE_MARKER);
    expect(diffEvent?.diffPreview).toEqual({
      text: "diff diff di",
      truncated: true,
      originalLength: 100,
    });
    expect(terminalEvent?.terminalPreview).toEqual({
      text: "terminal ter",
      truncated: true,
      originalLength: 180,
    });
    expect(Object.isFrozen(projection)).toBe(true);
    expect(Object.isFrozen(projection.recentEvents)).toBe(true);
    expect(Object.isFrozen(diffEvent?.diffPreview)).toBe(true);
  });

  it("retains trust, cost, progress, and surface-presence metadata", () => {
    const projection = buildCompanionSessionProjection(
      createSessionTaskSnapshot(makeInput()),
    );

    expect(projection.pendingApprovals).toEqual([
      expect.objectContaining({
        id: "approval-1",
        taintLabels: ["private-workspace", "credential-adjacent"],
        taintSetDigest: "sha256:approval-taint",
        reversibilityTier: "irreversible",
      }),
    ]);
    expect(projection.verifications).toEqual([
      expect.objectContaining({
        status: "passed",
        verifier: "reproduction-boundary",
      }),
    ]);
    expect(projection.progress).toEqual({
      completedSteps: 3,
      totalSteps: 5,
      status: "running",
    });
    expect(projection.cost).toEqual({ currency: "USD", amount: 1.25 });
    expect(projection.surfacePresence).toEqual([
      expect.objectContaining({ surface: "desktop", status: "online" }),
    ]);
  });

  it("retains only the newest bounded events in stable order", () => {
    const projection = buildCompanionSessionProjection(
      createSessionTaskSnapshot(makeInput()),
      { recentEventLimit: 2 },
    );

    expect(projection.recentEvents.map((event) => event.id)).toEqual([
      "event-3a",
      "event-3b",
    ]);
  });

  it("rejects unbounded companion projection inputs instead of silently expanding them", () => {
    const oversizedSummary = createSessionTaskSnapshot(
      makeInput({
        events: [
          {
            id: "oversized-event",
            sequence: 1,
            type: "status",
            timestamp: "2026-06-01T05:00:08.000Z",
            summary: "x".repeat(MAX_COMPANION_EVENT_SUMMARY_CHARS + 1),
          },
        ],
      }),
    );
    expect(() => buildCompanionSessionProjection(oversizedSummary)).toThrow(
      /event summary/i,
    );

    const approval = makeInput().pendingApprovals[0]!;
    const oversizedApprovals = createSessionTaskSnapshot(
      makeInput({
        pendingApprovals: Array.from(
          { length: MAX_COMPANION_PENDING_APPROVALS + 1 },
          (_, index) => ({
            ...approval,
            id: `approval-${index}`,
            taintLabels: [...approval.taintLabels],
          }),
        ),
      }),
    );
    expect(() => buildCompanionSessionProjection(oversizedApprovals)).toThrow(
      /pendingApprovals/i,
    );
  });

  it("rejects unbounded companion metadata strings", () => {
    const oversized = "x".repeat(MAX_COMPANION_METADATA_CHARS + 1);
    const approval = makeInput().pendingApprovals[0]!;
    const verification = makeInput().verifications[0]!;
    const presence = makeInput().surfacePresence[0]!;
    const event = makeInput().events[0]!;
    const cases: SessionTaskSnapshotInput[] = [
      makeInput({ id: oversized }),
      makeInput({ provider: { id: "openai", model: oversized } }),
      makeInput({ events: [{ ...event, type: oversized }] }),
      makeInput({
        pendingApprovals: [{ ...approval, taintSetDigest: oversized }],
      }),
      makeInput({
        verifications: [{ ...verification, verifier: oversized }],
      }),
      makeInput({ progress: { completedSteps: 1, totalSteps: 2, status: oversized } }),
      makeInput({ cost: { currency: oversized, amount: 1 } }),
      makeInput({ surfacePresence: [{ ...presence, updatedAt: oversized }] }),
      makeInput({ updatedAt: oversized }),
    ];

    for (const input of cases) {
      expect(() => buildCompanionSessionProjection(createSessionTaskSnapshot(input))).toThrow(
        /exceeds/i,
      );
    }
  });

  it("rejects companion cost amounts above the bounded wire contract", () => {
    expect(MAX_COMPANION_COST_AMOUNT).toBe(Number.MAX_SAFE_INTEGER);
    expect(() =>
      createSessionTaskSnapshot(
        makeInput({ cost: { currency: "USD", amount: MAX_COMPANION_COST_AMOUNT + 1 } }),
      ),
    ).toThrow(/cost amount/i);
  });
});
