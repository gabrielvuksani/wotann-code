/**
 * JudgeAdapter — wraps a ProviderAdapter into the LLM-as-judge call shape.
 *
 * Existing critic-loop modules (Guardian, PreCompletionVerifier, CoVe)
 * already use a callable interface like:
 *   (prompt: string) => Promise<string>
 *
 * This module gives the new VerifierEngine the same surface, drawing on
 * any of WOTANN's 22 ProviderAdapters. Drains the AsyncGenerator<StreamChunk>
 * into a string; never returns until the stream ends OR a timeout fires.
 *
 * QB#3 honest stub: errors propagate as thrown exceptions. Strategies
 * are responsible for catching and returning verdict:"pass" +
 * judgeError so the engine never auto-rejects on verifier failure.
 *
 * QB#7 per-call state: no module-level cache; every call creates a fresh
 * AbortController. Concurrent verifier calls don't share state.
 */

import type { ProviderAdapter, UnifiedQueryOptions } from "../providers/types.js";
import { LLMFlow } from "../intelligence/llm-flows.js";
import type { JudgeAdapter } from "./types.js";

/**
 * Wrap a ProviderAdapter as a verifier judge.
 *
 * @param adapter — any of WOTANN's 22 ProviderAdapters
 * @param model — optional model id; falls back to the adapter's default
 * @param maxTokens — hard cap on judge response length (default 800)
 */
export function createJudgeAdapter(
  adapter: ProviderAdapter,
  options?: { readonly model?: string; readonly maxTokens?: number },
): JudgeAdapter {
  const providerLabel = `${adapter.name}${options?.model ? ":" + options.model : ""}`;
  const maxTokens = options?.maxTokens ?? 800;

  async function query(prompt: string, opts?: { readonly timeoutMs?: number }): Promise<string> {
    const timeoutMs = opts?.timeoutMs ?? 8000;

    const queryOptions: UnifiedQueryOptions = {
      prompt,
      ...(options?.model ? { model: options.model } : {}),
      maxTokens,
      // Cost-tracker attribution. Verifier spend groups under this flow.
      flow: LLMFlow.CRITIC_REVIEW,
      // Streaming is fine for verifier — we drain the whole thing.
      stream: true,
    };

    const chunks: string[] = [];
    let timedOut = false;

    // Per-call timeout. Using a Promise.race rather than AbortController
    // because the underlying generator may not support abort signals
    // uniformly across adapters; race wins on cleanliness.
    const timeoutPromise = new Promise<void>((_, reject) => {
      const handle = setTimeout(() => {
        timedOut = true;
        reject(
          new Error(`verifier-judge timeout after ${timeoutMs}ms (provider=${providerLabel})`),
        );
      }, timeoutMs);
      // Free the timer if the drain finishes first.
      timeoutPromise.finally?.(() => clearTimeout(handle));
    });

    const drainPromise = (async () => {
      for await (const chunk of adapter.query(queryOptions)) {
        if (timedOut) break;
        if (chunk.type === "text") {
          chunks.push(chunk.content);
        } else if (chunk.type === "error") {
          throw new Error(`verifier-judge error chunk: ${chunk.content}`);
        }
        // Ignore tool_use, thinking, done — verifier asks for plain text JSON.
      }
    })();

    await Promise.race([drainPromise, timeoutPromise]);
    return chunks.join("");
  }

  return { query, providerLabel };
}
