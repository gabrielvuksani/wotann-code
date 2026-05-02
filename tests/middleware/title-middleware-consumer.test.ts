/**
 * TitleMiddleware consumer test — proves `ctx.title` produced by the
 * middleware reaches the session manager.
 *
 * Background: TitleMiddleware was previously a zombie — it stamped
 * `ctx.title` in its before-hook but no consumer ever read it, so
 * `wotann session list` rendered raw session ids. Round 1 wired the
 * SessionState consumer so `setTitle()` persists the stamped title.
 *
 * The middleware itself is provider-agnostic — the test uses a
 * deterministic stub generator so the assertion is reproducible.
 */

import { describe, it, expect } from "vitest";
import {
  createSession,
  addMessage,
  setTitle,
  formatSessionLabel,
  saveSession,
  restoreSession,
} from "../../src/core/session.js";
import {
  TitleMiddleware,
  createTitleMiddleware,
  type TitleGeneratorInput,
} from "../../src/middleware/title.js";
import type { MiddlewareContext } from "../../src/middleware/types.js";
import type { AgentMessage } from "../../src/core/types.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function userMsg(content: string): AgentMessage {
  return { role: "user", content };
}
function assistantMsg(content: string): AgentMessage {
  return { role: "assistant", content };
}

function buildCtx(history: readonly AgentMessage[]): MiddlewareContext {
  return {
    sessionId: "session-1",
    userMessage: "How do I cancel a stuck Vitest fork?",
    recentHistory: history,
    workingDir: "/tmp",
  };
}

describe("TitleMiddleware consumer wiring", () => {
  it("stamps ctx.title via the middleware before-hook", async () => {
    const middleware = new TitleMiddleware({
      generator: async (input: TitleGeneratorInput) => `Re: ${input.userMessage.slice(0, 24)}`,
    });
    const adapter = createTitleMiddleware(middleware);
    const ctx = buildCtx([
      userMsg("How do I cancel a stuck Vitest fork?"),
      assistantMsg("Use the Stop tool with the Bash shellId."),
      userMsg("Thanks!"),
    ]);
    const next = await adapter.before!(ctx);
    expect(next.title).toBeDefined();
    expect(next.title).toMatch(/Re: How do I cancel a stuck/);
  });

  it("falls back to the local heuristic when no generator is supplied", async () => {
    const middleware = new TitleMiddleware();
    const adapter = createTitleMiddleware(middleware);
    const ctx = buildCtx([
      userMsg("Implement the Trifecta Guard"),
      assistantMsg("Got it — drafting the audit."),
      userMsg("Push when ready."),
    ]);
    const next = await adapter.before!(ctx);
    expect(next.title).toBe("Implement the Trifecta Guard");
  });

  it("setTitle persists the title onto the immutable SessionState", () => {
    const session = createSession("anthropic", "claude-opus-4-7");
    expect(session.title).toBeUndefined();

    const stamped = setTitle(session, "Refactor the cache layer");
    expect(stamped.title).toBe("Refactor the cache layer");

    // Immutability — the original session is unchanged.
    expect(session.title).toBeUndefined();
    expect(stamped).not.toBe(session);
  });

  it("setTitle is a no-op for empty / whitespace-only titles", () => {
    const session = createSession("anthropic", "claude-opus-4-7");
    expect(setTitle(session, "")).toBe(session);
    expect(setTitle(session, "   ")).toBe(session);
    expect(setTitle(session, undefined)).toBe(session);
  });

  it("setTitle does not bump the session reference when title is unchanged", () => {
    const session = setTitle(createSession("ollama", "llama3"), "Same title");
    const same = setTitle(session, "Same title");
    expect(same).toBe(session); // identity — no extra allocation
  });

  it("formatSessionLabel renders the title when present", () => {
    const session = createSession("anthropic", "claude-opus-4-7");
    expect(formatSessionLabel(session)).toMatch(/^session-/);

    const stamped = setTitle(session, "  Cancel stuck Vitest fork  ");
    // setTitle trims leading/trailing whitespace.
    expect(stamped.title).toBe("Cancel stuck Vitest fork");
    expect(formatSessionLabel(stamped)).toBe("Cancel stuck Vitest fork");
  });

  it("saveSession + restoreSession round-trip preserves the title", () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-title-"));
    try {
      const session = setTitle(
        addMessage(createSession("anthropic", "claude-opus-4-7"), userMsg("hi")),
        "Wire the title consumer",
      );
      const path = saveSession(session, dir);
      const restored = restoreSession(path);
      expect(restored).not.toBeNull();
      expect(restored!.title).toBe("Wire the title consumer");
      expect(formatSessionLabel(restored!)).toBe("Wire the title consumer");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("end-to-end: middleware emits ctx.title -> setTitle persists -> save/restore preserves", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-title-e2e-"));
    try {
      // 1. Middleware stamps ctx.title from history.
      const middleware = new TitleMiddleware();
      const adapter = createTitleMiddleware(middleware);
      const ctx = buildCtx([
        userMsg("Fix the Ollama URL hardcode in router"),
        assistantMsg("On it — checking provider-equalizer.ts."),
        userMsg("Also fix the fallback bias"),
      ]);
      const next = await adapter.before!(ctx);
      expect(next.title).toBeDefined();

      // 2. Runtime consumer wire: setTitle() reflects ctx.title onto the session.
      const session = setTitle(
        createSession("anthropic", "claude-opus-4-7"),
        next.title,
      );
      expect(session.title).toBe(next.title);

      // 3. Persistence preserves the title across save/restore.
      const path = saveSession(session, dir);
      const restored = restoreSession(path);
      expect(restored!.title).toBe(next.title);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("incognito-style flag should NOT be enforced inside setTitle (caller responsibility)", () => {
    // setTitle is content-only; the runtime guards incognito at the
    // call-site (see runtime.ts wire). This test pins that contract so
    // future refactors don't accidentally smuggle the check into the
    // helper and break test ergonomics.
    const session = createSession("anthropic", "claude-opus-4-7", { incognito: true });
    const stamped = setTitle(session, "Should still attach if explicitly requested");
    expect(stamped.title).toBe("Should still attach if explicitly requested");
  });
});
