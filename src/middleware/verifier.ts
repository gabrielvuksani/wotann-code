/**
 * Verifier middleware — round-63 wire of the VerifierEngine into the
 * 25-layer middleware pipeline.
 *
 * Order 26.5: AFTER selfReflectionMiddleware (25) so the cheap regex
 * pre-pass runs first, BEFORE any future post-response layer. The
 * order leaves room for a 26 / 27 slot if needed without re-numbering.
 *
 * What it does:
 *   - In `after()`, builds a VerificationArtifact from the ctx + result
 *   - Calls `engine.judge(artifact)` (the engine's sampler decides
 *     whether to actually run; bypassed turns return immediately)
 *   - Maps the verdict to a VerifierAction via `engine.decide()`
 *   - Applies the action to the result:
 *       - "noop" / "surface": annotate result.content with a warning,
 *         attach verdict metadata, return
 *       - "revise-once" / "block": surface a clear error chunk via
 *         result.success=false; the runtime decides whether to retry
 *
 * QB#3 honest stub: when the engine returns `bypassed:true` (sampler
 * said skip), we treat it as a no-op — no annotation, no metadata.
 * Failure modes inside the engine surface as `judgeError` per
 * strategy and never auto-reject.
 *
 * QB#7 per-call state: a single VerifierEngine instance is captured
 * in the closure when the middleware is constructed; per-turn state
 * lives in the artifact passed through.
 */

import type { Middleware, MiddlewareContext, AgentResult } from "./types.js";
import type { VerifierEngine } from "../verification/types.js";

/**
 * Build a verifier middleware. The `engine` arg is the singleton
 * VerifierEngine the runtime constructed at startup. Per-turn state
 * (artifact construction, dispatch) is computed inside the after()
 * handler — no module-globals.
 *
 * `userTaskExtractor` lets callers customise how the user's original
 * task is recovered from the ctx; default reads ctx.userMessage.
 */
export function createVerifierMiddleware(args: {
  readonly engine: VerifierEngine;
  readonly userTaskExtractor?: (ctx: MiddlewareContext) => string;
  /**
   * Resolver for the active model id of the turn being verified. When
   * provided, the engine reads modelId off the artifact and applies the
   * small-model amplifier sampling bump (a 4B local Gemma gets verified
   * every turn at the same config rate that gives claude-opus-4-7 30%
   * sampling). Optional — when omitted, behaviour matches pre-bump
   * verifier exactly.
   */
  readonly activeModelResolver?: (
    ctx: MiddlewareContext,
    result: AgentResult,
  ) => string | undefined;
}): Middleware {
  const { engine } = args;
  const extractTask = args.userTaskExtractor ?? ((ctx) => ctx.userMessage ?? "");
  const resolveModel = args.activeModelResolver;

  return {
    name: "verifier",
    order: 26.5,

    async after(ctx: MiddlewareContext, result: AgentResult): Promise<AgentResult> {
      // Skip when there's nothing to verify (failed turn, empty result).
      // The engine's bypassed path handles config-disabled, but we
      // shortcut HERE to avoid even constructing the artifact when the
      // result is structurally empty.
      if (!result.success || typeof result.content !== "string" || result.content.length === 0) {
        return result;
      }

      const modelId = resolveModel?.(ctx, result);
      const artifact = {
        userTask: extractTask(ctx),
        primaryResponse: result.content,
        sessionId: ctx.sessionId,
        turnId: result.toolName ? `${ctx.sessionId}-tool-${result.toolName}` : ctx.sessionId,
        ...(result.filePath ? { diff: `[file: ${result.filePath}]` } : {}),
        ...(modelId !== undefined && modelId.length > 0 ? { modelId } : {}),
      };

      let verdict;
      try {
        verdict = await engine.judge(artifact);
      } catch (err) {
        // QB#3 honest stub — engine.judge() shouldn't throw (every
        // strategy handles its own errors), but defense-in-depth: if
        // it does, we surface a quiet annotation and never mutate
        // success.
        return {
          ...result,
          content: `${result.content}\n\n[verifier engine error: ${err instanceof Error ? err.message : String(err)}]`,
        };
      }

      // bypassed = sampler said skip (rate limit, risk gate). No-op.
      if (verdict.bypassed) return result;

      const action = engine.decide(verdict);

      if (action.kind === "noop") return result;

      if (action.kind === "surface") {
        return {
          ...result,
          content: `${result.content}\n\n${action.warningText}`,
        };
      }

      if (action.kind === "block") {
        return {
          ...result,
          success: false,
          content: `${result.content}\n\n[VERIFIER BLOCKED] ${action.reason}`,
        };
      }

      // revise-once — surface the correction prompt as a metadata
      // hint. The runtime's revise loop (when wired) reads this and
      // re-queries the primary model. For now, we annotate so the
      // user sees the suggestion.
      return {
        ...result,
        content: `${result.content}\n\n[VERIFIER SUGGESTS REVISION]\n${action.correctionPrompt}`,
      };
    },
  };
}
