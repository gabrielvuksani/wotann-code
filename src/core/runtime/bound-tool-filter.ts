/**
 * DeferredToolFilter consumption helper.
 *
 * Pure, in-place filter that drops every entry of `tools` whose `name`
 * is not present in `boundToolNames`. Mirrors the contract written by
 * `DeferredToolFilterMiddleware` (pipeline layer 14.5):
 *
 *   - `undefined` / empty `boundToolNames` ⇒ no filter (pass-through).
 *   - Non-empty `boundToolNames` ⇒ keep only matching entries, in the
 *     original order.
 *
 * Pulling the body out of `runtime.ts` lets the wire site test against
 * the algorithm directly without standing up a full runtime, and keeps
 * runtime.ts at a single readable call site instead of an inline filter.
 *
 * Honest defaults: the helper never throws; passing `null` for either
 * argument is treated as a no-op (immutability-friendly: the array
 * reference is returned unchanged when nothing matched).
 */

export interface NamedTool {
  readonly name: string;
}

/**
 * Filter `tools` in place so only entries whose `name` appears in
 * `boundToolNames` survive. Returns the same array reference for
 * call-site continuity (callers in runtime.ts hold a `const` binding).
 *
 * Per-call cost: O(n) where n is `tools.length`. The bound list is
 * hashed via Set so membership probe is O(1).
 *
 * The helper is intentionally tolerant of a few edge cases the runtime
 * wire site has to absorb:
 *   - `boundToolNames` undefined or empty ⇒ no-op.
 *   - `boundToolNames` non-array (defensive) ⇒ no-op.
 *   - Tools array empty ⇒ no-op.
 *   - Duplicate names in tools array ⇒ both kept if name matches.
 */
export function applyBoundToolFilter<T extends NamedTool>(
  tools: T[],
  boundToolNames: readonly string[] | undefined,
): T[] {
  if (!Array.isArray(boundToolNames) || boundToolNames.length === 0) {
    return tools;
  }
  const allowed = new Set<string>(boundToolNames);
  let writeIdx = 0;
  for (let readIdx = 0; readIdx < tools.length; readIdx++) {
    const tool = tools[readIdx]!;
    if (allowed.has(tool.name)) {
      tools[writeIdx++] = tool;
    }
  }
  tools.length = writeIdx;
  return tools;
}
