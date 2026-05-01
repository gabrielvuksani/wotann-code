/**
 * Tool-rules — declarative tool-flow enforcement.
 *
 * MOTIVATION
 *
 * Modern LLM agents make free-form tool-call sprees: read 10 files
 * "just in case," then never read the right one. WOTANN's loop-
 * detector catches identical-signature repetition, but doesn't model
 * the SHAPE of a healthy tool flow. tool-rules.ts adds that shape:
 * declare four kinds of rules and a validator checks every tool
 * sequence against them.
 *
 * Rule types (ported from letta-ai/letta's letta_agent_v3.py)
 *
 *   InitToolRule(tool)          — `tool` must be the FIRST tool call
 *                                  in a turn. No prior tool calls
 *                                  allowed before it.
 *   ContinueToolRule(after,     — when `after` is called, the next
 *                    allowed)     tool MUST be one of `allowed` (or
 *                                  no further tool — turn end).
 *   TerminalToolRule(tool)      — once `tool` is called, no more
 *                                  tool calls in this turn.
 *   ChildToolRule(parent, child) — `child` may only be called AFTER
 *                                  `parent` has been called at least
 *                                  once in the current turn.
 *
 * USAGE
 *
 *   const rules: ReadonlyArray<ToolRule> = [
 *     { kind: "init", tool: "explore_dir" },
 *     { kind: "continue", after: "read_file", allowed: ["edit_file", "write_file"] },
 *     { kind: "terminal", tool: "commit" },
 *     { kind: "child", parent: "explore_dir", child: "read_file" },
 *   ];
 *
 *   const verdict = validateToolSequence(["explore_dir", "read_file", "edit_file"], rules);
 *   if (verdict.kind === "violation") { ... }
 *
 * INTEGRATION
 *
 * The validator is pure — caller integrates with the middleware
 * pipeline by calling validateToolSequence([...prior, nextTool],
 * rules) BEFORE dispatching `nextTool`. On violation, the agent's
 * proposed tool call is rejected and the agent receives a feedback
 * message describing the rule that was violated. See middleware/
 * tool-flow-gate.ts (queued for follow-up wire).
 *
 * Quality bars:
 *   - QB#3 honest stubs: the validator returns a typed verdict; no
 *     silent success paths.
 *   - QB#7 per-call state: rules are passed in, not module-global.
 *     Same rule set + same sequence → same verdict (referentially
 *     transparent).
 */

// ── Types ──────────────────────────────────────────────────

export type ToolRule =
  | { readonly kind: "init"; readonly tool: string }
  | {
      readonly kind: "continue";
      readonly after: string;
      readonly allowed: ReadonlyArray<string>;
    }
  | { readonly kind: "terminal"; readonly tool: string }
  | { readonly kind: "child"; readonly parent: string; readonly child: string };

export type ToolFlowVerdict =
  | { readonly kind: "ok" }
  | {
      readonly kind: "violation";
      readonly rule: ToolRule;
      /**
       * Index in the input sequence where the violation occurred.
       * Always >= 0 and < sequence.length.
       */
      readonly atIndex: number;
      /** Human-readable single-line summary. */
      readonly reason: string;
    };

// ── Validator ──────────────────────────────────────────────

/**
 * Check `sequence` against `rules` IN ORDER. Returns the FIRST
 * violation, or `{kind:"ok"}` if every rule is satisfied at every
 * step.
 *
 * The validator is intentionally per-turn — it does NOT carry state
 * across turns. If the caller wants cross-turn enforcement (e.g.
 * "tool X may only be called once per session"), they pass the full
 * session-tool-call list as `sequence`.
 */
export function validateToolSequence(
  sequence: ReadonlyArray<string>,
  rules: ReadonlyArray<ToolRule>,
): ToolFlowVerdict {
  // 1. InitToolRule — if any init rule exists, the first tool MUST
  //    match one of the init tools. (Multiple init rules == any-of.)
  const initRules = rules.filter(
    (r): r is Extract<ToolRule, { kind: "init" }> => r.kind === "init",
  );
  if (initRules.length > 0 && sequence.length > 0) {
    const first = sequence[0]!;
    const validInits = initRules.map((r) => r.tool);
    if (!validInits.includes(first)) {
      const rule = initRules[0]!;
      return {
        kind: "violation",
        rule,
        atIndex: 0,
        reason: `init rule violated: first tool must be one of [${validInits.join(", ")}], got "${first}"`,
      };
    }
  }

  // 2. TerminalToolRule — once a terminal tool is called, no more
  //    tools in this sequence.
  const terminalRules = rules.filter(
    (r): r is Extract<ToolRule, { kind: "terminal" }> => r.kind === "terminal",
  );
  for (let i = 0; i < sequence.length - 1; i++) {
    const current = sequence[i]!;
    const matchingTerminal = terminalRules.find((r) => r.tool === current);
    if (matchingTerminal) {
      return {
        kind: "violation",
        rule: matchingTerminal,
        atIndex: i + 1,
        reason: `terminal rule violated: "${current}" must end the turn, but "${sequence[i + 1]!}" was called after`,
      };
    }
  }

  // 3. ContinueToolRule — when `after` is called, the next tool must
  //    be in `allowed` (or absent — turn end).
  const continueRules = rules.filter(
    (r): r is Extract<ToolRule, { kind: "continue" }> => r.kind === "continue",
  );
  for (let i = 0; i < sequence.length - 1; i++) {
    const current = sequence[i]!;
    const next = sequence[i + 1]!;
    const matchingContinue = continueRules.find((r) => r.after === current);
    if (matchingContinue && !matchingContinue.allowed.includes(next)) {
      return {
        kind: "violation",
        rule: matchingContinue,
        atIndex: i + 1,
        reason: `continue rule violated: after "${current}", must call one of [${matchingContinue.allowed.join(", ")}], got "${next}"`,
      };
    }
  }

  // 4. ChildToolRule — `child` may only be called after `parent` has
  //    appeared at least once earlier in the sequence.
  const childRules = rules.filter(
    (r): r is Extract<ToolRule, { kind: "child" }> => r.kind === "child",
  );
  if (childRules.length > 0) {
    const seen = new Set<string>();
    for (let i = 0; i < sequence.length; i++) {
      const tool = sequence[i]!;
      const matchingChild = childRules.find((r) => r.child === tool);
      if (matchingChild && !seen.has(matchingChild.parent)) {
        return {
          kind: "violation",
          rule: matchingChild,
          atIndex: i,
          reason: `child rule violated: "${matchingChild.child}" requires "${matchingChild.parent}" to be called first`,
        };
      }
      seen.add(tool);
    }
  }

  return { kind: "ok" };
}

/**
 * Convenience: build a fresh ruleset by merging multiple rule
 * arrays. Useful for stacking session-level rules + skill-level
 * rules + caller-level rules.
 */
export function mergeRules(
  ...rulesets: ReadonlyArray<ReadonlyArray<ToolRule>>
): ReadonlyArray<ToolRule> {
  return rulesets.flat();
}

/**
 * Predicate: is the given next tool valid given the prior sequence
 * and rules? Convenience wrapper for the common pre-dispatch check
 * site in the middleware pipeline.
 */
export function isNextToolAllowed(
  prior: ReadonlyArray<string>,
  next: string,
  rules: ReadonlyArray<ToolRule>,
): ToolFlowVerdict {
  return validateToolSequence([...prior, next], rules);
}
