#!/usr/bin/env node

import "tsx/esm";
import { Buffer } from "node:buffer";
import process from "node:process";
import { pathToFileURL } from "node:url";

const [
  { buildCompanionSessionProjection, createSessionTaskSnapshot },
  {
    DirectionalRelayReplayRing,
    RelayDuplicateSequenceError,
    RelayReplayWindowExceededError,
    RelaySequenceGapError,
    RelayStaleSequenceError,
  },
  { serializeRelayEnvelope },
] = await Promise.all([
  import("../src/session/canonical-session-task.ts"),
  import("../src/session/relay-replay-ring.ts"),
  import("../src/session/relay-envelope.ts"),
]);

const RAW_FILE_MARKER = "RAW-FILE-CONTENT-MUST-STAY-LOCAL";
const INNER_PAYLOAD_MARKER = "PRIVATE-INNER-APPROVAL-PAYLOAD";

export function runRelayEnvelopeProof() {
  const snapshot = createSessionTaskSnapshot({
    id: "relay-live-proof",
    revision: 1,
    cwd: "/private/wotann/repository",
    provider: { id: "openai", model: "codex-proof" },
    mcpServers: [],
    events: [
      {
        id: "event-1",
        sequence: 1,
        type: "diff",
        timestamp: "2026-06-01T00:00:01.000Z",
        summary: "edited a private file",
        diff: "+ bounded companion preview",
        rawFileContent: RAW_FILE_MARKER,
      },
    ],
    pendingApprovals: [
      {
        id: "approval-1",
        summary: "publish package",
        taintLabels: ["private-workspace"],
        taintSetDigest: "sha256:relay-live-proof",
        reversibilityTier: "irreversible",
        createdAt: "2026-06-01T00:00:02.000Z",
      },
    ],
    verifications: [],
    progress: { completedSteps: 1, totalSteps: 2, status: "running" },
    cost: { currency: "USD", amount: 0.01 },
    surfacePresence: [
      {
        surface: "desktop",
        status: "online",
        updatedAt: "2026-06-01T00:00:03.000Z",
      },
    ],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:03.000Z",
  });
  const projection = buildCompanionSessionProjection(snapshot, {
    previewMaxChars: 16,
    recentEventLimit: 10,
  });
  const projectionExcludesRawFileContents = !JSON.stringify(projection).includes(RAW_FILE_MARKER);

  const replayRing = makeRing("replay-channel");
  replayRing.append({ keyEpoch: 0, ciphertext: opaque("frame-1") });
  replayRing.append({ keyEpoch: 0, ciphertext: opaque("frame-2") });
  replayRing.append({ keyEpoch: 1, ciphertext: opaque("frame-3") });
  const replayReturnsMissedFrames =
    replayRing
      .replayAfter(1)
      .map((frame) => frame.sequence)
      .join(",") === "2,3";

  const inboundRing = makeRing("inbound-channel");
  const inboundFrame1 = inboundRing.append({ keyEpoch: 0, ciphertext: opaque("inbound-1") });
  const inboundFrame2 = inboundRing.append({ keyEpoch: 0, ciphertext: opaque("inbound-2") });
  inboundRing.acceptInbound(inboundFrame1);
  const duplicateSequenceRejected = throwsInstanceOf(
    () => inboundRing.acceptInbound(inboundFrame1),
    RelayDuplicateSequenceError,
  );
  inboundRing.acceptInbound(inboundFrame2);
  const staleSequenceRejected = throwsInstanceOf(
    () => inboundRing.acceptInbound(inboundFrame1),
    RelayStaleSequenceError,
  );

  const futureRing = makeRing("future-channel");
  futureRing.append({ keyEpoch: 0, ciphertext: opaque("future-1") });
  const futureFrame2 = futureRing.append({ keyEpoch: 0, ciphertext: opaque("future-2") });
  const futureSequenceRequiresResync = throwsResyncError(
    () => futureRing.acceptInbound(futureFrame2),
    RelaySequenceGapError,
  );

  const boundedRing = makeRing("bounded-channel", 2);
  boundedRing.append({ keyEpoch: 0, ciphertext: opaque("bounded-1") });
  boundedRing.append({ keyEpoch: 0, ciphertext: opaque("bounded-2") });
  boundedRing.append({ keyEpoch: 0, ciphertext: opaque("bounded-3") });
  const replayWindowGapRequiresResync = throwsResyncError(
    () => boundedRing.replayAfter(0),
    RelayReplayWindowExceededError,
  );

  const serializedEnvelope = serializeRelayEnvelope({
    protocolVersion: 1,
    channelId: "serialized-channel",
    direction: "desktop-to-companion",
    sequence: 1,
    keyEpoch: 0,
    ciphertext: opaque(INNER_PAYLOAD_MARKER),
  });
  const serializedEnvelopeOmitsInnerPlaintext =
    !serializedEnvelope.includes(INNER_PAYLOAD_MARKER) &&
    !serializedEnvelope.includes("payloadType") &&
    !serializedEnvelope.includes("approval");

  const checks = Object.freeze({
    projectionExcludesRawFileContents,
    serializedEnvelopeOmitsInnerPlaintext,
    replayReturnsMissedFrames,
    duplicateSequenceRejected,
    staleSequenceRejected,
    futureSequenceRequiresResync,
    replayWindowGapRequiresResync,
  });
  assertChecks(checks);

  return Object.freeze({
    ok: true,
    checks,
    limitations: Object.freeze({
      cryptographicEndpointOnlyDecryptionProven: false,
      note:
        "Cryptographic endpoint-only decryption is not yet proven. This local proof covers projection filtering, opaque serialization, and replay semantics only.",
    }),
  });
}

function makeRing(channelId, capacity) {
  return new DirectionalRelayReplayRing({
    channelId,
    direction: "desktop-to-companion",
    ...(capacity === undefined ? {} : { capacity }),
  });
}

function opaque(value) {
  return Buffer.from(value).toString("base64url");
}

function throwsInstanceOf(fn, expectedType) {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof expectedType;
  }
}

function throwsResyncError(fn, expectedType) {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof expectedType && error.requiresFullResync === true;
  }
}

function assertChecks(checks) {
  for (const [name, passed] of Object.entries(checks)) {
    if (passed !== true) throw new Error(`relay envelope proof check failed: ${name}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(`${JSON.stringify(runRelayEnvelopeProof())}\n`);
  } catch (error) {
    process.stderr.write(
      `relay envelope proof failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
