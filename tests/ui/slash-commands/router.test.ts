/**
 * Unit tests for the slash-command router (src/ui/slash-commands/index.ts).
 *
 * Covers registration, alias resolution, dispatch fall-through (returns
 * null when no handler), and honest-failure path (handler throw becomes
 * `{ ok: false, reason }`).
 */

import { describe, it, expect } from "vitest";
import {
  createSlashRouter,
  type SlashCommand,
  type SlashContext,
} from "../../../src/ui/slash-commands/index.js";

function makeStubContext(over: Partial<SlashContext> = {}): SlashContext {
  return {
    sysMsg: () => {},
    sessionId: "session-test",
    getLastAssistantMessage: () => undefined,
    getLastEditedFile: () => undefined,
    env: {},
    setEnv: () => {},
    setGoal: () => {},
    getGoal: () => undefined,
    renameSession: () => true,
    forkSession: () => "new-session-id",
    invokeReviewer: async () => {},
    ...over,
  };
}

function makeCmd(over: Partial<SlashCommand> & { id: string }): SlashCommand {
  return {
    id: over.id,
    description: over.description ?? "test command",
    category: over.category ?? "Misc",
    handler: over.handler ?? (() => ({ ok: true })),
    ...(over.aliases ? { aliases: over.aliases } : {}),
  };
}

describe("SlashRouter", () => {
  it("registers and resolves a command by id", () => {
    const router = createSlashRouter();
    const cmd = makeCmd({ id: "/foo" });
    router.register(cmd);
    expect(router.resolve("/foo")).toBe(cmd);
    expect(router.resolve("/bar")).toBeUndefined();
  });

  it("rejects ids without leading slash", () => {
    const router = createSlashRouter();
    expect(() => router.register(makeCmd({ id: "foo" }))).toThrow(/must start with/i);
  });

  it("resolves aliases to the canonical command", () => {
    const router = createSlashRouter();
    const cmd = makeCmd({ id: "/copy", aliases: ["/cp", "/yank"] });
    router.register(cmd);
    expect(router.resolve("/cp")).toBe(cmd);
    expect(router.resolve("/yank")).toBe(cmd);
    expect(router.resolve("/copy")).toBe(cmd);
  });

  it("rejects aliases without leading slash", () => {
    const router = createSlashRouter();
    expect(() =>
      router.register(makeCmd({ id: "/foo", aliases: ["bar"] })),
    ).toThrow(/must start with/i);
  });

  it("dispatch returns null when no handler is registered", async () => {
    const router = createSlashRouter();
    const result = await router.dispatch("/unknown", "", makeStubContext());
    expect(result).toBeNull();
  });

  it("dispatch invokes the handler and returns its result", async () => {
    const router = createSlashRouter();
    let invokedWith = "";
    router.register(
      makeCmd({
        id: "/echo",
        handler: (_ctx, arg) => {
          invokedWith = arg;
          return { ok: true, message: `echo: ${arg}` };
        },
      }),
    );
    const result = await router.dispatch("/echo", "hello world", makeStubContext());
    expect(invokedWith).toBe("hello world");
    expect(result).toEqual({ ok: true, message: "echo: hello world" });
  });

  it("dispatch converts handler throws into honest failures", async () => {
    const router = createSlashRouter();
    router.register(
      makeCmd({
        id: "/explode",
        handler: () => {
          throw new Error("boom");
        },
      }),
    );
    const result = await router.dispatch("/explode", "", makeStubContext());
    expect(result).not.toBeNull();
    expect(result!.ok).toBe(false);
    if (result && !result.ok) {
      expect(result.reason).toContain("boom");
      expect(result.reason).toContain("/explode");
    }
  });

  it("unregister removes the command and its aliases", () => {
    const router = createSlashRouter();
    router.register(makeCmd({ id: "/copy", aliases: ["/cp"] }));
    expect(router.unregister("/copy")).toBe(true);
    expect(router.resolve("/copy")).toBeUndefined();
    expect(router.resolve("/cp")).toBeUndefined();
    expect(router.unregister("/copy")).toBe(false); // already gone
  });

  it("list returns commands in insertion order", () => {
    const router = createSlashRouter();
    router.register(makeCmd({ id: "/a" }));
    router.register(makeCmd({ id: "/b" }));
    router.register(makeCmd({ id: "/c" }));
    expect(router.list().map((c) => c.id)).toEqual(["/a", "/b", "/c"]);
  });
});
