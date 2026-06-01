import { describe, expect, it } from "vitest";
import {
  DEFAULT_RELAY_REPLAY_RING_CAPACITY,
  DirectionalRelayReplayRing,
  RelayDuplicateSequenceError,
  RelayFrameScopeMismatchError,
  RelayReplayWindowExceededError,
  RelaySequenceGapError,
  RelayStaleSequenceError,
} from "../../src/session/relay-replay-ring.js";

function makeRing(capacity = 4) {
  return new DirectionalRelayReplayRing({
    channelId: "channel-1",
    direction: "desktop-to-companion",
    capacity,
  });
}

function opaque(label: string): string {
  return Buffer.from(label).toString("base64url");
}

describe("directional relay replay ring", () => {
  it("starts outbound sequence at 1 and returns immutable frame snapshots", () => {
    const ring = makeRing();
    const frame = ring.append({ keyEpoch: 0, ciphertext: opaque("frame-1") });

    expect(frame.sequence).toBe(1);
    expect(Object.isFrozen(frame)).toBe(true);
    expect(ring.snapshot().nextOutboundSequence).toBe(2);
  });

  it("retains outbound frames in monotonic order", () => {
    const ring = makeRing();
    ring.append({ keyEpoch: 0, ciphertext: opaque("frame-1") });
    ring.append({ keyEpoch: 0, ciphertext: opaque("frame-2") });
    ring.append({ keyEpoch: 1, ciphertext: opaque("frame-3") });

    const snapshot = ring.snapshot();
    expect(snapshot.retainedFrames.map((frame) => frame.sequence)).toEqual([1, 2, 3]);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.retainedFrames)).toBe(true);
  });

  it("accepts the next inbound frame then rejects duplicate and stale frames", () => {
    const ring = makeRing();
    const frame1 = ring.append({ keyEpoch: 0, ciphertext: opaque("frame-1") });
    const frame2 = ring.append({ keyEpoch: 0, ciphertext: opaque("frame-2") });

    expect(ring.acceptInbound(frame1)).toEqual(frame1);
    expect(() => ring.acceptInbound(frame1)).toThrow(RelayDuplicateSequenceError);
    expect(ring.acceptInbound(frame2)).toEqual(frame2);
    expect(() => ring.acceptInbound(frame1)).toThrow(RelayStaleSequenceError);
  });

  it("reports an explicit full-resync gap for future inbound frames", () => {
    const ring = makeRing();
    ring.append({ keyEpoch: 0, ciphertext: opaque("frame-1") });
    const frame2 = ring.append({ keyEpoch: 0, ciphertext: opaque("frame-2") });

    expect(() => ring.acceptInbound(frame2)).toThrow(RelaySequenceGapError);
    try {
      ring.acceptInbound(frame2);
    } catch (error) {
      expect(error).toMatchObject({
        code: "RELAY_SEQUENCE_GAP",
        expectedSequence: 1,
        actualSequence: 2,
        requiresFullResync: true,
      });
    }
  });

  it("rejects inbound frames from another channel or direction", () => {
    const ring = makeRing();
    const frame = ring.append({ keyEpoch: 0, ciphertext: opaque("frame-1") });

    expect(() =>
      ring.acceptInbound({ ...frame, channelId: "another-channel" }),
    ).toThrow(RelayFrameScopeMismatchError);
    expect(() =>
      ring.acceptInbound({ ...frame, direction: "companion-to-desktop" }),
    ).toThrow(RelayFrameScopeMismatchError);
  });

  it("replays retained frames strictly above a last-seen sequence", () => {
    const ring = makeRing();
    ring.append({ keyEpoch: 0, ciphertext: opaque("frame-1") });
    ring.append({ keyEpoch: 0, ciphertext: opaque("frame-2") });
    ring.append({ keyEpoch: 0, ciphertext: opaque("frame-3") });

    const replay = ring.replayAfter(1);
    expect(replay.map((frame) => frame.sequence)).toEqual([2, 3]);
    expect(Object.isFrozen(replay)).toBe(true);
  });

  it("requires full resync when reconnect falls outside retention", () => {
    const ring = makeRing(2);
    ring.append({ keyEpoch: 0, ciphertext: opaque("frame-1") });
    ring.append({ keyEpoch: 0, ciphertext: opaque("frame-2") });
    ring.append({ keyEpoch: 0, ciphertext: opaque("frame-3") });

    expect(ring.snapshot().retainedFrames.map((frame) => frame.sequence)).toEqual([2, 3]);
    expect(() => ring.replayAfter(0)).toThrow(RelayReplayWindowExceededError);
    try {
      ring.replayAfter(0);
    } catch (error) {
      expect(error).toMatchObject({
        code: "RELAY_REPLAY_WINDOW_EXCEEDED",
        earliestRetainedSequence: 2,
        lastSeenSequence: 0,
        requiresFullResync: true,
      });
    }
    expect(ring.replayAfter(1).map((frame) => frame.sequence)).toEqual([2, 3]);
  });

  it("uses a bounded default capacity of at least 1024 frames", () => {
    expect(DEFAULT_RELAY_REPLAY_RING_CAPACITY).toBeGreaterThanOrEqual(1024);
    const ring = new DirectionalRelayReplayRing({
      channelId: "channel-default",
      direction: "companion-to-desktop",
    });

    expect(ring.snapshot().capacity).toBe(DEFAULT_RELAY_REPLAY_RING_CAPACITY);
  });
});
