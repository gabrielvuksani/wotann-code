/**
 * /hooks browser wire test (TASK B verification).
 *
 * Proves the previously-zombie HookEngine ↔ hooks-browser surface is
 * now load-bearing:
 *
 *   1. Enablement state of `false` for a hook MUST skip that handler
 *      entirely (no fire, no stats bump). Absent / true keys MUST
 *      let the handler run (opt-out semantics, QB#3).
 *   2. Every successful fire MUST flow through `recordHookFire`,
 *      capturing sessionId, event, hookName, timestamp, and the
 *      length of any returned `contextPrefix`.
 *   3. A `record` implementation that throws MUST NOT break the
 *      hook fire — the engine has to swallow the error and return
 *      the original HookResult (production-equivalent contract).
 *
 * Tests inject a stub `HookBrowserHooks` so we never touch
 * $HOME/.wotann — the real reader/writer are exercised separately
 * by tests/cli/hooks-browser.test.ts (if/when added).
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  HookEngine,
  type HookBrowserHooks,
} from "../../src/hooks/engine.js";
import type { HookEnablementMap } from "../../src/cli/hooks-browser.js";

interface FireRecord {
  readonly sessionId: string;
  readonly hookName: string;
  readonly event: string;
  readonly timestamp: number;
  readonly contextPrefixLength: number;
  readonly error?: string;
}

function makeStubBrowser(opts: {
  readonly enablement?: HookEnablementMap;
  readonly throwOnRecord?: boolean;
}): { readonly hooks: HookBrowserHooks; readonly fires: FireRecord[] } {
  const fires: FireRecord[] = [];
  const enablement = opts.enablement ?? Object.freeze({});
  const hooks: HookBrowserHooks = {
    getEnablement: async () => enablement,
    record: async (record) => {
      if (opts.throwOnRecord === true) {
        throw new Error("record-sink down");
      }
      fires.push({ ...record });
    },
  };
  return { hooks, fires };
}

describe("HookEngine /hooks browser wire", () => {
  describe("enablement", () => {
    it("skips a hook when enablement[name] === false", async () => {
      const { hooks, fires } = makeStubBrowser({
        enablement: Object.freeze({ DisabledHook: false }),
      });
      const engine = new HookEngine("standard", hooks);
      let invocations = 0;
      engine.register({
        name: "DisabledHook",
        event: "PreToolUse",
        profile: "standard",
        handler: () => {
          invocations++;
          return { action: "block", message: "should never see this" };
        },
      });

      const result = await engine.fire({ event: "PreToolUse" });
      expect(invocations).toBe(0);
      expect(result.action).toBe("allow");
      // No fire happened, so no record was emitted either.
      expect(fires).toHaveLength(0);
      // Stats should NOT be bumped for a skipped hook.
      const stats = engine.getHookStats("DisabledHook");
      expect(stats?.fires).toBe(0);
    });

    it("runs a hook when enablement is missing entirely (opt-out default)", async () => {
      const { hooks, fires } = makeStubBrowser({});
      const engine = new HookEngine("standard", hooks);
      let invocations = 0;
      engine.register({
        name: "EnabledByDefault",
        event: "PreToolUse",
        profile: "standard",
        handler: () => {
          invocations++;
          return { action: "allow" };
        },
      });

      await engine.fire({ event: "PreToolUse", sessionId: "s1" });
      expect(invocations).toBe(1);
      expect(fires).toHaveLength(1);
      expect(fires[0]?.hookName).toBe("EnabledByDefault");
    });

    it("runs a hook when enablement[name] === true (explicit on)", async () => {
      const { hooks, fires } = makeStubBrowser({
        enablement: Object.freeze({ ExplicitOn: true }),
      });
      const engine = new HookEngine("standard", hooks);
      let invocations = 0;
      engine.register({
        name: "ExplicitOn",
        event: "PreToolUse",
        profile: "standard",
        handler: () => {
          invocations++;
          return { action: "allow" };
        },
      });

      await engine.fire({ event: "PreToolUse", sessionId: "s1" });
      expect(invocations).toBe(1);
      expect(fires).toHaveLength(1);
    });

    it("only skips the disabled hook, not its siblings", async () => {
      const { hooks, fires } = makeStubBrowser({
        enablement: Object.freeze({ Off: false }),
      });
      const engine = new HookEngine("standard", hooks);
      let onCalls = 0;
      let offCalls = 0;
      engine.register({
        name: "Off",
        event: "PreToolUse",
        profile: "standard",
        priority: 1,
        handler: () => {
          offCalls++;
          return { action: "allow" };
        },
      });
      engine.register({
        name: "On",
        event: "PreToolUse",
        profile: "standard",
        priority: 2,
        handler: () => {
          onCalls++;
          return { action: "allow" };
        },
      });

      await engine.fire({ event: "PreToolUse", sessionId: "s1" });
      expect(offCalls).toBe(0);
      expect(onCalls).toBe(1);
      // Only the active sibling produced a fire record.
      expect(fires).toHaveLength(1);
      expect(fires[0]?.hookName).toBe("On");
    });
  });

  describe("recordHookFire", () => {
    it("records every successful fire with sessionId, event, name, timestamp, prefix length", async () => {
      const { hooks, fires } = makeStubBrowser({});
      const engine = new HookEngine("standard", hooks);
      engine.register({
        name: "WithPrefix",
        event: "SessionStart",
        profile: "standard",
        handler: () => ({
          action: "allow",
          contextPrefix: "WAL recovered: 12345",
        }),
      });

      const before = Date.now();
      await engine.fire({ event: "SessionStart", sessionId: "session-XYZ" });
      const after = Date.now();

      expect(fires).toHaveLength(1);
      const rec = fires[0]!;
      expect(rec.sessionId).toBe("session-XYZ");
      expect(rec.hookName).toBe("WithPrefix");
      expect(rec.event).toBe("SessionStart");
      expect(rec.contextPrefixLength).toBe("WAL recovered: 12345".length);
      expect(rec.timestamp).toBeGreaterThanOrEqual(before);
      expect(rec.timestamp).toBeLessThanOrEqual(after);
      expect(rec.error).toBeUndefined();
    });

    it("records a fire with contextPrefixLength === 0 when the result has no prefix", async () => {
      const { hooks, fires } = makeStubBrowser({});
      const engine = new HookEngine("standard", hooks);
      engine.register({
        name: "NoPrefix",
        event: "PreToolUse",
        profile: "standard",
        handler: () => ({ action: "allow" }),
      });

      await engine.fire({ event: "PreToolUse", sessionId: "s1" });
      expect(fires).toHaveLength(1);
      expect(fires[0]?.contextPrefixLength).toBe(0);
    });

    it("records an error path when the handler throws", async () => {
      const { hooks, fires } = makeStubBrowser({});
      const engine = new HookEngine("standard", hooks);
      engine.register({
        name: "Throws",
        event: "PreToolUse",
        profile: "standard",
        handler: () => {
          throw new Error("boom");
        },
      });

      const result = await engine.fire({ event: "PreToolUse", sessionId: "s1" });
      // Engine swallows the throw and surfaces it as a warning.
      expect(result.action).toBe("warn");
      expect(result.message).toContain("boom");
      // But the fire was recorded with the error message attached.
      expect(fires).toHaveLength(1);
      expect(fires[0]?.error).toBe("boom");
      expect(fires[0]?.contextPrefixLength).toBe(0);
    });

    it("preserves the empty sessionId on records when payload omits sessionId", async () => {
      const { hooks, fires } = makeStubBrowser({});
      const engine = new HookEngine("standard", hooks);
      engine.register({
        name: "NoSession",
        event: "PreToolUse",
        profile: "standard",
        handler: () => ({ action: "allow" }),
      });

      await engine.fire({ event: "PreToolUse" });
      expect(fires).toHaveLength(1);
      expect(fires[0]?.sessionId).toBe("");
    });
  });

  describe("recorder failure isolation", () => {
    it("does NOT break the hook fire when recordHookFire throws", async () => {
      const { hooks } = makeStubBrowser({ throwOnRecord: true });
      const engine = new HookEngine("standard", hooks);
      let invocations = 0;
      engine.register({
        name: "RobustHook",
        event: "PreToolUse",
        profile: "standard",
        handler: () => {
          invocations++;
          return { action: "block", message: "still works" };
        },
      });

      // The engine MUST swallow the recorder error and still return
      // the hook's actual block result — observability is never
      // load-bearing.
      const result = await engine.fire({ event: "PreToolUse", sessionId: "s1" });
      expect(invocations).toBe(1);
      expect(result.action).toBe("block");
      expect(result.message).toBe("still works");
      expect(result.hookName).toBe("RobustHook");
    });

    it("does NOT break a fire when getEnablement throws", async () => {
      const hooks: HookBrowserHooks = {
        getEnablement: async () => {
          throw new Error("disk on fire");
        },
        record: async () => {},
      };
      const engine = new HookEngine("standard", hooks);
      let invocations = 0;
      engine.register({
        name: "StillRuns",
        event: "PreToolUse",
        profile: "standard",
        handler: () => {
          invocations++;
          return { action: "allow" };
        },
      });

      const result = await engine.fire({ event: "PreToolUse", sessionId: "s1" });
      // getEnablement failed → fall back to all-enabled → hook runs.
      expect(invocations).toBe(1);
      expect(result.action).toBe("allow");
    });
  });

  describe("per-fire enablement caching", () => {
    it("calls getEnablement exactly once per fire call (memoised within a fire)", async () => {
      let getCalls = 0;
      const hooks: HookBrowserHooks = {
        getEnablement: async () => {
          getCalls++;
          return Object.freeze({});
        },
        record: async () => {},
      };
      const engine = new HookEngine("standard", hooks);
      engine.register({
        name: "A",
        event: "PreToolUse",
        profile: "standard",
        priority: 1,
        handler: () => ({ action: "allow" }),
      });
      engine.register({
        name: "B",
        event: "PreToolUse",
        profile: "standard",
        priority: 2,
        handler: () => ({ action: "allow" }),
      });
      engine.register({
        name: "C",
        event: "PreToolUse",
        profile: "standard",
        priority: 3,
        handler: () => ({ action: "allow" }),
      });

      await engine.fire({ event: "PreToolUse", sessionId: "s1" });
      // Three handlers fired in one call — must only have queried
      // enablement once for the whole fire.
      expect(getCalls).toBe(1);
    });
  });

  describe("paused engine integration", () => {
    let baseHooks: HookBrowserHooks;
    let baseFires: FireRecord[];

    beforeEach(() => {
      const stub = makeStubBrowser({});
      baseHooks = stub.hooks;
      baseFires = stub.fires;
    });

    it("does not query enablement or record fires when paused", async () => {
      let getCalls = 0;
      const hooks: HookBrowserHooks = {
        ...baseHooks,
        getEnablement: async () => {
          getCalls++;
          return {};
        },
      };
      const engine = new HookEngine("standard", hooks);
      engine.register({
        name: "WontRun",
        event: "PreToolUse",
        profile: "standard",
        handler: () => ({ action: "block" }),
      });
      engine.pause();

      const result = await engine.fire({ event: "PreToolUse", sessionId: "s1" });
      expect(result.action).toBe("allow");
      expect(getCalls).toBe(0);
      expect(baseFires).toHaveLength(0);
    });
  });
});
