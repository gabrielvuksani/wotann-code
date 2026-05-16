/**
 * Tests for the secret-redactor middleware.
 *
 * Covers the truth table:
 *   redactUserInput  |  userMessage     |  result.content   |  effect
 *   ────────────────────────────────────────────────────────────────
 *   false (default)  |  Bearer xyz...   |  echoes Bearer    |  before: noop, after: scrub
 *   false (default)  |  clean text      |  clean text       |  noop both sides
 *   true             |  Bearer xyz...   |  echoes Bearer    |  before: scrub, after: scrub
 *   true             |  clean text      |  clean text       |  noop both sides
 *
 * Immutability invariant: every input is left untouched; new objects
 * are returned when redaction changes anything.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createSecretRedactorMiddleware } from "../../src/middleware/secret-redactor.js";
import type { MiddlewareContext, AgentResult } from "../../src/middleware/types.js";

function makeContext(userMessage: string): MiddlewareContext {
  return {
    sessionId: "test",
    userMessage,
    recentHistory: [],
    workingDir: "/tmp",
  };
}

function makeResult(content: string): AgentResult {
  return {
    content,
  } as AgentResult;
}

describe("secret-redactor middleware", () => {
  // Stash and restore WOTANN_REDACT_USER_INPUT so each test gets a
  // clean env. Otherwise a stray export from the dev shell would skew
  // the default-off branches.
  let savedEnv: string | undefined;
  beforeEach(() => {
    savedEnv = process.env["WOTANN_REDACT_USER_INPUT"];
    delete process.env["WOTANN_REDACT_USER_INPUT"];
  });
  afterEach(() => {
    if (savedEnv !== undefined) process.env["WOTANN_REDACT_USER_INPUT"] = savedEnv;
    else delete process.env["WOTANN_REDACT_USER_INPUT"];
  });

  describe("before()", () => {
    it("leaves user input untouched when redactUserInput=false (default)", () => {
      const mw = createSecretRedactorMiddleware();
      const ctx = makeContext("Authorization: Bearer abcdef.ghi.jkl");
      const out = mw.before!(ctx);
      // Sync flavour: before() returns synchronously when the body is sync.
      expect((out as MiddlewareContext).userMessage).toBe(
        "Authorization: Bearer abcdef.ghi.jkl",
      );
    });

    it("scrubs user input when redactUserInput=true", () => {
      const mw = createSecretRedactorMiddleware({ redactUserInput: true });
      const ctx = makeContext("Authorization: Bearer abcdef.ghi.jkl");
      const out = mw.before!(ctx) as MiddlewareContext;
      expect(out.userMessage).toMatch(/Bearer \[redacted\]/);
    });

    it("honors WOTANN_REDACT_USER_INPUT=1 env var as opt-in", () => {
      process.env["WOTANN_REDACT_USER_INPUT"] = "1";
      const mw = createSecretRedactorMiddleware();
      const ctx = makeContext("OPENAI_API_KEY=sk-abcdefgh1234");
      const out = mw.before!(ctx) as MiddlewareContext;
      expect(out.userMessage).toMatch(/OPENAI_API_KEY=\[redacted\]/);
    });

    it("returns the same context object reference when nothing was changed", () => {
      // Implementation detail worth pinning: when no redaction
      // happens, the middleware avoids allocating a new context so
      // hot-path turns don't pay the spread cost.
      const mw = createSecretRedactorMiddleware({ redactUserInput: true });
      const ctx = makeContext("just a normal sentence with no secrets");
      const out = mw.before!(ctx);
      expect(out).toBe(ctx);
    });
  });

  describe("after()", () => {
    it("ALWAYS scrubs result.content (default behaviour)", () => {
      const mw = createSecretRedactorMiddleware();
      const ctx = makeContext("anything");
      const result = makeResult("Echo: Authorization: Bearer abc.def.ghi");
      const out = mw.after!(ctx, result) as AgentResult;
      expect(out.content).toMatch(/Bearer \[redacted\]/);
    });

    it("scrubs OpenAI key style secrets too", () => {
      const mw = createSecretRedactorMiddleware();
      const ctx = makeContext("anything");
      const result = makeResult("Try OPENAI_API_KEY=sk-abcdefgh1234efgh");
      const out = mw.after!(ctx, result) as AgentResult;
      expect(out.content).toMatch(/OPENAI_API_KEY=\[redacted\]/);
    });

    it("passes through clean result content without allocating a new object", () => {
      const mw = createSecretRedactorMiddleware();
      const ctx = makeContext("anything");
      const result = makeResult("All clear — no secrets here.");
      const out = mw.after!(ctx, result);
      expect(out).toBe(result);
    });

    it("does nothing when result.content is empty", () => {
      const mw = createSecretRedactorMiddleware();
      const ctx = makeContext("anything");
      const result = makeResult("");
      const out = mw.after!(ctx, result);
      expect(out).toBe(result);
    });

    it("never mutates the input result object", () => {
      const mw = createSecretRedactorMiddleware();
      const ctx = makeContext("anything");
      const result = makeResult("Bearer abc.def.ghi");
      mw.after!(ctx, result);
      // Original result.content should still contain the secret.
      expect(result.content).toBe("Bearer abc.def.ghi");
    });
  });

  describe("middleware metadata", () => {
    it("has the right name", () => {
      const mw = createSecretRedactorMiddleware();
      expect(mw.name).toBe("secret-redactor");
    });

    it("has order 0.5 so it runs first in before and last in after", () => {
      const mw = createSecretRedactorMiddleware();
      expect(mw.order).toBe(0.5);
    });
  });
});
