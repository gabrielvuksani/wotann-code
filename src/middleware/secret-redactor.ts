/**
 * Secret redactor middleware — closes Warp-parity finding #2 from the
 * 2026-05-16 competitor audit (docs/competitor-features-2026-05-16.md).
 *
 * Wiring contract
 * ───────────────
 * `before(ctx)`: scans `ctx.userMessage` for secrets and replaces them
 * with `[redacted]` markers BEFORE the LLM sees the prompt. Off by
 * default (`WOTANN_REDACT_USER_INPUT` opt-in) so the legitimate "help
 * me validate this token format" use case still works. When enabled,
 * the redacted version is what reaches the model — every downstream
 * layer (cache, memory persist, transcript) sees the same scrubbed
 * value, no drift.
 *
 * `after(ctx, result)`: ALWAYS scans `result.content` for secrets and
 * replaces them. Models sometimes echo back tokens that arrived in the
 * context — the after-hook ensures those echos never reach the persist
 * layer / channel sink / TUI transcript / iOS push payload.
 *
 * Order placement
 * ───────────────
 * Order 0.5 puts this middleware BEFORE every other before-hook so the
 * scrubbed text propagates everywhere downstream (cache keys, memory
 * lookups, etc. all hash the redacted string). On the after side, 0.5
 * runs LAST (reverse order) so anything an upstream after-hook might
 * have appended also gets scrubbed.
 *
 * Quality bars
 *   - QB#1 immutability: returns NEW context / result objects.
 *   - QB#6 honest fallback: when redaction would empty the message,
 *     keep the marker — never silently drop a turn.
 *   - QB#7 per-call state: pure middleware closure; no module globals.
 */

import { redactSecretText } from "../security/secret-redactor.js";
import type { Middleware, MiddlewareContext, AgentResult } from "./types.js";

/**
 * Build the secret-redactor middleware. `redactUserInput` defaults to
 * `false` so user-pasted token-shaped strings reach the model unchanged
 * (legit "validate this format" use case). Set
 * `WOTANN_REDACT_USER_INPUT=1` to opt in OR pass `redactUserInput: true`
 * here from a config loader.
 */
export function createSecretRedactorMiddleware(
  args: {
    readonly redactUserInput?: boolean;
  } = {},
): Middleware {
  const redactUserInput = args.redactUserInput ?? process.env["WOTANN_REDACT_USER_INPUT"] === "1";

  return {
    name: "secret-redactor",
    order: 0.5,

    before(ctx: MiddlewareContext): MiddlewareContext {
      if (!redactUserInput) return ctx;
      const scrubbed = redactSecretText(ctx.userMessage);
      if (scrubbed === ctx.userMessage) return ctx;
      // Return a NEW context with the scrubbed message; preserve every
      // other field via spread so downstream layers can mutate their
      // own slots without colliding with us.
      return { ...ctx, userMessage: scrubbed };
    },

    after(_ctx: MiddlewareContext, result: AgentResult): AgentResult {
      // Always scrub result.content — even when user-input redaction
      // is off, model-emitted echoes of context secrets should never
      // make it to persistence / channel sinks / TUI.
      if (typeof result.content !== "string" || result.content.length === 0) {
        return result;
      }
      const scrubbed = redactSecretText(result.content);
      if (scrubbed === result.content) return result;
      return { ...result, content: scrubbed };
    },
  };
}
