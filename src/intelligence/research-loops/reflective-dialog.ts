/**
 * Reflective Dialog State Machine — NousResearch hermes-agent pattern.
 *
 * Inspired by https://github.com/NousResearch/hermes-agent. A dialog runs as
 * an alternating sequence of `user`, `assistant`, and `reflect` turns. Every
 * N assistant turns, a `reflect` turn is automatically inserted. The reflect
 * step asks the agent to score its own reasoning quality on a 0-1 scale and
 * suggest a strategy adjustment for the next batch of turns.
 *
 * Determinism: turn ordering is deterministic given a seed + reflection
 * cadence. The reflection scorer is provider-agnostic — caller injects
 * one; if not supplied, an honest fixture returns 0.5 with a "no scorer"
 * note rather than fabricating a score.
 *
 * Quality bars:
 *   QB #6  honest stubs — fixture scorer returns marker text, not faked
 *          confidence numbers like "0.97".
 *   QB #7  per-call state — every Dialog owns its own turns; no globals.
 *   QB #14 verification — covered in reflective-dialog.test.ts.
 */

// ── Types ──────────────────────────────────────────────

export type TurnRole = "user" | "assistant" | "reflect";

export interface Turn {
  readonly index: number;
  readonly role: TurnRole;
  readonly content: string;
  /** Only set on `reflect` turns. */
  readonly score?: number;
  /** Only set on `reflect` turns. */
  readonly strategy?: string;
}

export interface ReflectionInput {
  readonly priorTurns: readonly Turn[];
  readonly cycleNumber: number;
}

export interface ReflectionOutput {
  readonly score: number; // 0-1
  readonly strategy: string;
}

export type Reflector = (input: ReflectionInput) => Promise<ReflectionOutput>;

export interface DialogConfig {
  readonly reflectionCadence: number; // every N assistant turns → 1 reflect turn
  readonly reflector?: Reflector;
}

// ── Dialog ─────────────────────────────────────────────

/**
 * ReflectiveDialog — accumulator for user/assistant exchanges that
 * automatically interleaves reflection turns at the configured cadence.
 * Immutable accessors; mutating operations (addUser, addAssistant) advance
 * an internal counter and may emit a reflection.
 */
export class ReflectiveDialog {
  private readonly _config: DialogConfig;
  private readonly _reflector: Reflector;
  private _turns: readonly Turn[];
  private _assistantSinceReflect: number;
  private _cycleNumber: number;

  constructor(config: DialogConfig) {
    if (!Number.isInteger(config.reflectionCadence) || config.reflectionCadence <= 0) {
      throw new Error("reflective-dialog: reflectionCadence must be positive integer");
    }
    this._config = Object.freeze({ ...config });
    this._reflector = config.reflector ?? defaultFixtureReflector;
    this._turns = Object.freeze<Turn[]>([]);
    this._assistantSinceReflect = 0;
    this._cycleNumber = 0;
  }

  get turns(): readonly Turn[] {
    return this._turns;
  }

  get cycleNumber(): number {
    return this._cycleNumber;
  }

  /** Append a user turn. Returns the new turn. */
  addUser(content: string): Turn {
    return this.append("user", content);
  }

  /**
   * Append an assistant turn. May trigger a reflection turn appended
   * immediately after when the cadence is reached.
   */
  async addAssistant(content: string): Promise<{
    readonly assistantTurn: Turn;
    readonly reflectTurn: Turn | null;
  }> {
    const assistantTurn = this.append("assistant", content);
    this._assistantSinceReflect++;
    if (this._assistantSinceReflect >= this._config.reflectionCadence) {
      this._assistantSinceReflect = 0;
      this._cycleNumber++;
      const out = await this._reflector({
        priorTurns: this._turns,
        cycleNumber: this._cycleNumber,
      });
      validateReflectionOutput(out);
      const reflectTurn: Turn = Object.freeze({
        index: this._turns.length,
        role: "reflect",
        content: out.strategy,
        score: out.score,
        strategy: out.strategy,
      });
      this._turns = Object.freeze([...this._turns, reflectTurn]);
      return { assistantTurn, reflectTurn };
    }
    return { assistantTurn, reflectTurn: null };
  }

  /** All reflection turns so far. */
  reflections(): readonly Turn[] {
    return this._turns.filter((t) => t.role === "reflect");
  }

  /** Average score across reflection turns. NaN-safe → 0 if none. */
  averageScore(): number {
    const reflects = this.reflections();
    if (reflects.length === 0) return 0;
    let sum = 0;
    for (const r of reflects) sum += r.score ?? 0;
    return sum / reflects.length;
  }

  /** JSON-safe snapshot. */
  snapshot(): {
    readonly turns: readonly Turn[];
    readonly cycleNumber: number;
    readonly averageScore: number;
  } {
    return Object.freeze({
      turns: this._turns,
      cycleNumber: this._cycleNumber,
      averageScore: this.averageScore(),
    });
  }

  private append(role: TurnRole, content: string): Turn {
    if (typeof content !== "string" || content.length === 0) {
      throw new Error("reflective-dialog: turn content must be non-empty string");
    }
    const turn: Turn = Object.freeze({ index: this._turns.length, role, content });
    this._turns = Object.freeze([...this._turns, turn]);
    return turn;
  }
}

// ── Validation ─────────────────────────────────────────

function validateReflectionOutput(out: ReflectionOutput): void {
  if (!Number.isFinite(out.score) || out.score < 0 || out.score > 1) {
    throw new Error(`reflective-dialog: reflector score must be in [0,1], got ${out.score}`);
  }
  if (typeof out.strategy !== "string" || out.strategy.length === 0) {
    throw new Error("reflective-dialog: reflector strategy must be non-empty string");
  }
}

// ── Honest Fixture ─────────────────────────────────────

/**
 * Default reflector — returns a marker text so test runs are deterministic
 * and so misuse (forgetting to wire a real reflector) is obvious in logs.
 */
async function defaultFixtureReflector(input: ReflectionInput): Promise<ReflectionOutput> {
  return Object.freeze({
    score: 0.5,
    strategy: `[fixture-reflector] cycle=${input.cycleNumber} turns=${input.priorTurns.length}; no scorer wired`,
  });
}
