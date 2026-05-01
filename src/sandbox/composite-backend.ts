/**
 * CompositeBackend — priority-fallback chain over N TerminalBackends.
 *
 * MOTIVATION
 *
 * The user's preferred sandbox isn't always available: Docker may not
 * be running, the Fly.io API may be rate-limited, the user's Daytona
 * workspace may be on cold-start. Today the agent fails the call
 * outright. With CompositeBackend, the runtime tries each backend in
 * order until one connects + executes; only if every backend fails
 * does the call raise.
 *
 * BEHAVIOR
 *
 * - `connect()` succeeds if ANY child connects. Children that fail
 *   are skipped (without surfacing their errors as fatal).
 * - `execute()` runs against the first connected child. On execution
 *   failure (timeout, broken pipe, exit-code surfacing), tries the
 *   next connected child.
 * - `disconnect()` always disconnects every child.
 * - `isConnected()` is true iff at least one child is connected.
 *
 * USAGE
 *
 *   const composite = new CompositeBackend([
 *     new DockerTerminalBackend(...),
 *     createFlyIoSandbox(...),
 *     new LocalBackend(...),
 *   ]);
 *   await composite.connect();
 *   const r = await composite.execute("echo hi");
 *   // Tries Docker first, falls through to Fly.io, then Local.
 *
 * Inspired by deepagents' libs/deepagents/deepagents/middleware/
 * backends/composite.py.
 */

import type { ExecOptions, ExecResult, TerminalBackend, BackendType } from "./terminal-backends.js";

export class CompositeBackend implements TerminalBackend {
  readonly name: string;
  readonly type: BackendType = "local"; // declared as "local" for the public union; truly compound underneath

  private readonly children: ReadonlyArray<TerminalBackend>;
  /** Per-child connect state — true if `connect()` succeeded last time. */
  private readonly childConnected: boolean[];
  /** Index of the most recently used (connected) child. */
  private currentIndex = -1;

  constructor(children: ReadonlyArray<TerminalBackend>) {
    if (children.length === 0) {
      throw new Error("CompositeBackend requires at least one child backend");
    }
    this.children = children;
    this.childConnected = children.map(() => false);
    this.name = `composite[${children.map((c) => c.name).join(",")}]`;
  }

  async connect(): Promise<void> {
    let firstError: unknown = null;
    let anyConnected = false;
    for (let i = 0; i < this.children.length; i++) {
      const child = this.children[i]!;
      try {
        await child.connect();
        this.childConnected[i] = true;
        if (this.currentIndex === -1) this.currentIndex = i;
        anyConnected = true;
      } catch (err) {
        this.childConnected[i] = false;
        if (firstError === null) firstError = err;
      }
    }
    if (!anyConnected) {
      // Surface the first child's error so the user knows WHY everything failed.
      throw firstError instanceof Error
        ? firstError
        : new Error(`All ${this.children.length} composite child backends failed to connect`);
    }
  }

  async execute(command: string, options?: ExecOptions): Promise<ExecResult> {
    if (this.currentIndex === -1) {
      throw new Error("CompositeBackend not connected — call connect() first");
    }

    let lastError: unknown = null;
    // Try the current child first, then fall through in declaration order.
    const order = this.fallbackOrder(this.currentIndex);
    for (const i of order) {
      if (!this.childConnected[i]) continue;
      const child = this.children[i]!;
      try {
        const r = await child.execute(command, options);
        // Success — sticky-route subsequent calls to this child until
        // it disconnects, so the agent isn't bouncing between backends
        // every call.
        this.currentIndex = i;
        return r;
      } catch (err) {
        lastError = err;
        // Mark this child unhealthy and try the next.
        this.childConnected[i] = false;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("CompositeBackend: all connected children failed to execute");
  }

  async disconnect(): Promise<void> {
    // Disconnect every child best-effort. Don't let one child's
    // disconnect-failure prevent the rest from cleaning up.
    await Promise.allSettled(
      this.children.map(async (c, i) => {
        try {
          if (this.childConnected[i]) await c.disconnect();
        } finally {
          this.childConnected[i] = false;
        }
      }),
    );
    this.currentIndex = -1;
  }

  isConnected(): boolean {
    return this.childConnected.some((b) => b);
  }

  /** Public for testing — current sticky-routed child name (or null). */
  currentChildName(): string | null {
    return this.currentIndex >= 0 ? this.children[this.currentIndex]?.name ?? null : null;
  }

  /**
   * Build a fallback order starting at `start` and wrapping. We try the
   * most-recent child first (stickiness) but still scan the remaining
   * declaration-order candidates so a higher-priority child gets
   * promoted on its next successful run.
   */
  private fallbackOrder(start: number): number[] {
    const out: number[] = [];
    out.push(start);
    for (let i = 0; i < this.children.length; i++) {
      if (i === start) continue;
      out.push(i);
    }
    return out;
  }
}
