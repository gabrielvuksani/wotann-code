/**
 * Society World — shared state seen by every agent on each tick.
 *
 * Inspired by joonspk-research/generative_agents (Smallville). The World
 * is a pure-data record: a tick counter, a free-text description (what
 * agents perceive of their environment), a deterministic PRNG seed for
 * reproducibility, and a message log of utterances exchanged this tick.
 *
 * Quality bars:
 *   QB #6  honest stubs — when no description is provided, the world's
 *          description is the empty string, never "everything is fine".
 *   QB #7  per-call state — every World is a fresh value; no globals.
 *   QB #14 verification — covered by world.test.ts (PRNG determinism,
 *          tickAdvance, append message, immutability).
 */

// ── Types ──────────────────────────────────────────────

/** A single utterance exchanged on a given tick. */
export interface WorldMessage {
  readonly tick: number;
  readonly speaker: string;
  readonly listener: string | null; // null = broadcast
  readonly text: string;
}

/** Frozen world snapshot seen by agents during a tick. */
export interface WorldSnapshot {
  readonly tick: number;
  readonly description: string;
  readonly seed: number;
  readonly messages: readonly WorldMessage[];
}

export interface WorldConfig {
  readonly seed: number;
  readonly description?: string;
}

// ── Constants ──────────────────────────────────────────

const MAX_DESC_LEN = 4_000;
const MAX_MESSAGE_LEN = 1_000;

// ── PRNG (deterministic) ───────────────────────────────

/**
 * Mulberry32 PRNG — small, fast, deterministic, well-known. We only use it
 * for jittering reasoner-fixture outputs and message ordering, not crypto.
 * Returns a function that yields successive [0,1) doubles.
 */
export function mulberry32(seed: number): () => number {
  if (!Number.isFinite(seed) || !Number.isInteger(seed)) {
    throw new Error(`mulberry32: seed must be a finite integer, got ${seed}`);
  }
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// ── World ──────────────────────────────────────────────

/**
 * Immutable world. Construct with {@link makeWorld}; advance via
 * {@link tickAdvance} or {@link withMessage}. Each transition returns a new
 * World value so callers can keep the prior snapshot for diffing.
 */
export interface World {
  readonly tick: number;
  readonly description: string;
  readonly seed: number;
  readonly messages: readonly WorldMessage[];
}

export function makeWorld(config: WorldConfig): World {
  if (!Number.isFinite(config.seed) || !Number.isInteger(config.seed)) {
    throw new Error(`world: seed must be a finite integer, got ${config.seed}`);
  }
  const desc = config.description ?? "";
  if (typeof desc !== "string" || desc.length > MAX_DESC_LEN) {
    throw new Error(`world: description must be 0-${MAX_DESC_LEN} chars`);
  }
  return Object.freeze({
    tick: 0,
    description: desc,
    seed: config.seed,
    messages: Object.freeze<WorldMessage[]>([]),
  });
}

/** Advance the tick by 1; return new World. */
export function tickAdvance(world: World): World {
  return Object.freeze({
    tick: world.tick + 1,
    description: world.description,
    seed: world.seed,
    messages: world.messages,
  });
}

/** Replace the description; return new World. */
export function withDescription(world: World, description: string): World {
  if (typeof description !== "string" || description.length > MAX_DESC_LEN) {
    throw new Error(`world: description must be 0-${MAX_DESC_LEN} chars`);
  }
  return Object.freeze({
    tick: world.tick,
    description,
    seed: world.seed,
    messages: world.messages,
  });
}

/** Append a message; return new World. */
export function withMessage(world: World, message: WorldMessage): World {
  if (typeof message.speaker !== "string" || message.speaker.length === 0) {
    throw new Error("world: message.speaker must be non-empty");
  }
  if (typeof message.text !== "string" || message.text.length === 0) {
    throw new Error("world: message.text must be non-empty");
  }
  if (message.text.length > MAX_MESSAGE_LEN) {
    throw new Error(`world: message.text must be ≤${MAX_MESSAGE_LEN} chars`);
  }
  if (!Number.isFinite(message.tick) || message.tick < 0) {
    throw new Error("world: message.tick must be ≥0");
  }
  const frozen = Object.freeze({ ...message });
  return Object.freeze({
    tick: world.tick,
    description: world.description,
    seed: world.seed,
    messages: Object.freeze([...world.messages, frozen]),
  });
}

/** JSON-safe view. */
export function snapshot(world: World): WorldSnapshot {
  return Object.freeze({
    tick: world.tick,
    description: world.description,
    seed: world.seed,
    messages: world.messages,
  });
}

/** Filter messages addressed to a particular agent (or broadcast). */
export function messagesFor(world: World, agentId: string): readonly WorldMessage[] {
  return world.messages.filter((m) => m.listener === null || m.listener === agentId);
}
