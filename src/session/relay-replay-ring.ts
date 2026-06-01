import {
  RELAY_ENVELOPE_PROTOCOL_VERSION,
  parseRelayEnvelope,
  type RelayEnvelope,
} from "./relay-envelope.js";

export const DEFAULT_RELAY_REPLAY_RING_CAPACITY = 1024;

export interface DirectionalRelayReplayRingConfig {
  readonly channelId: string;
  readonly direction: RelayEnvelope["direction"];
  readonly capacity?: number;
}

export interface AppendRelayFrameInput {
  readonly keyEpoch: number;
  readonly ciphertext: string;
}

export interface DirectionalRelayReplayRingSnapshot {
  readonly channelId: string;
  readonly direction: RelayEnvelope["direction"];
  readonly capacity: number;
  readonly nextOutboundSequence: number;
  readonly nextInboundSequence: number;
  readonly retainedFrames: readonly RelayEnvelope[];
}

export class RelayDuplicateSequenceError extends Error {
  readonly code = "RELAY_DUPLICATE_SEQUENCE";
  readonly sequence: number;

  constructor(sequence: number) {
    super(`Duplicate inbound relay sequence: ${sequence}`);
    this.name = "RelayDuplicateSequenceError";
    this.sequence = sequence;
  }
}

export class RelayStaleSequenceError extends Error {
  readonly code = "RELAY_STALE_SEQUENCE";
  readonly sequence: number;
  readonly expectedSequence: number;

  constructor(sequence: number, expectedSequence: number) {
    super(`Stale inbound relay sequence ${sequence}; expected ${expectedSequence}`);
    this.name = "RelayStaleSequenceError";
    this.sequence = sequence;
    this.expectedSequence = expectedSequence;
  }
}

export class RelaySequenceGapError extends Error {
  readonly code = "RELAY_SEQUENCE_GAP";
  readonly expectedSequence: number;
  readonly actualSequence: number;
  readonly requiresFullResync = true;

  constructor(expectedSequence: number, actualSequence: number) {
    super(`Inbound relay sequence gap: expected ${expectedSequence}, received ${actualSequence}`);
    this.name = "RelaySequenceGapError";
    this.expectedSequence = expectedSequence;
    this.actualSequence = actualSequence;
  }
}

export class RelayReplayWindowExceededError extends Error {
  readonly code = "RELAY_REPLAY_WINDOW_EXCEEDED";
  readonly earliestRetainedSequence: number;
  readonly lastSeenSequence: number;
  readonly requiresFullResync = true;

  constructor(earliestRetainedSequence: number, lastSeenSequence: number) {
    super(
      `Relay replay window exceeded: last seen ${lastSeenSequence}, earliest retained ${earliestRetainedSequence}`,
    );
    this.name = "RelayReplayWindowExceededError";
    this.earliestRetainedSequence = earliestRetainedSequence;
    this.lastSeenSequence = lastSeenSequence;
  }
}

export class RelayFrameScopeMismatchError extends Error {
  readonly code = "RELAY_FRAME_SCOPE_MISMATCH";

  constructor() {
    super("Inbound relay frame does not match the ring channel and direction");
    this.name = "RelayFrameScopeMismatchError";
  }
}

function assertPositiveSafeInteger(label: string, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer`);
  }
}

function assertNonNegativeSafeInteger(label: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
}

function freezeFrames(frames: readonly RelayEnvelope[]): readonly RelayEnvelope[] {
  return Object.freeze([...frames]);
}

export class DirectionalRelayReplayRing {
  private readonly channelId: string;
  private readonly direction: RelayEnvelope["direction"];
  private readonly capacity: number;
  private readonly frames: RelayEnvelope[] = [];
  private nextOutboundSequence = 1;
  private nextInboundSequence = 1;

  constructor(config: DirectionalRelayReplayRingConfig) {
    this.channelId = config.channelId;
    this.direction = config.direction;
    this.capacity = config.capacity ?? DEFAULT_RELAY_REPLAY_RING_CAPACITY;
    assertPositiveSafeInteger("capacity", this.capacity);

    parseRelayEnvelope({
      protocolVersion: RELAY_ENVELOPE_PROTOCOL_VERSION,
      channelId: this.channelId,
      direction: this.direction,
      sequence: 1,
      keyEpoch: 0,
      ciphertext: "AA",
    });
  }

  append(input: AppendRelayFrameInput): RelayEnvelope {
    const frame = parseRelayEnvelope({
      protocolVersion: RELAY_ENVELOPE_PROTOCOL_VERSION,
      channelId: this.channelId,
      direction: this.direction,
      sequence: this.nextOutboundSequence,
      keyEpoch: input.keyEpoch,
      ciphertext: input.ciphertext,
    });

    this.nextOutboundSequence += 1;
    this.frames.push(frame);
    if (this.frames.length > this.capacity) {
      this.frames.shift();
    }
    return frame;
  }

  acceptInbound(input: RelayEnvelope): RelayEnvelope {
    const frame = parseRelayEnvelope(input);
    if (frame.channelId !== this.channelId || frame.direction !== this.direction) {
      throw new RelayFrameScopeMismatchError();
    }
    if (frame.sequence === this.nextInboundSequence - 1) {
      throw new RelayDuplicateSequenceError(frame.sequence);
    }
    if (frame.sequence < this.nextInboundSequence) {
      throw new RelayStaleSequenceError(frame.sequence, this.nextInboundSequence);
    }
    if (frame.sequence > this.nextInboundSequence) {
      throw new RelaySequenceGapError(this.nextInboundSequence, frame.sequence);
    }

    this.nextInboundSequence += 1;
    return frame;
  }

  replayAfter(lastSeenSequence: number): readonly RelayEnvelope[] {
    assertNonNegativeSafeInteger("lastSeenSequence", lastSeenSequence);
    const earliestRetainedSequence = this.frames[0]?.sequence;
    if (
      earliestRetainedSequence !== undefined &&
      lastSeenSequence < earliestRetainedSequence - 1
    ) {
      throw new RelayReplayWindowExceededError(earliestRetainedSequence, lastSeenSequence);
    }
    return freezeFrames(this.frames.filter((frame) => frame.sequence > lastSeenSequence));
  }

  snapshot(): DirectionalRelayReplayRingSnapshot {
    return Object.freeze({
      channelId: this.channelId,
      direction: this.direction,
      capacity: this.capacity,
      nextOutboundSequence: this.nextOutboundSequence,
      nextInboundSequence: this.nextInboundSequence,
      retainedFrames: freezeFrames(this.frames),
    });
  }
}
