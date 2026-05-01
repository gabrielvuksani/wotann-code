/**
 * SkillRulesProvider — per-session ToolRule registry.
 *
 * MOTIVATION
 *
 * Round 25 introduced the `ToolRule` validator. Round 29 built a
 * tool-flow-gate middleware that *consults* a `(sessionId) => ToolRule[]`
 * provider, but defaulted to `NO_RULES_PROVIDER` (always `[]`), making
 * the layer a permanent no-op. The architectural audit flagged this as
 * HIGH-severity zombie infrastructure.
 *
 * This provider is the dynamic registry that resurrects the path:
 *   - Skills/recipes parsed via parseToolRulesFrontmatter contribute
 *     their declared rules per-session via `addRulesFromSkill`.
 *   - The middleware reads the merged set per `getRulesForSession`.
 *   - Sessions can be cleared explicitly when a session ends.
 *
 * RATIONALE — why per-session, not per-skill global?
 *
 * Two concurrent agent runs may load DIFFERENT subsets of skills
 * because of progressive disclosure. Tool rules from skill A loaded
 * in session X must NOT leak into session Y where A wasn't loaded.
 * That's per-call state (QB#7) — same registry, isolated buckets
 * keyed by sessionId.
 *
 * QUALITY BARS
 *   - QB#3 honest stubs: empty session returns `[]` deliberately;
 *     never silently returns synthetic defaults.
 *   - QB#7 per-call state: rules live in an instance Map; nothing
 *     module-global. Each pipeline gets its own provider unless the
 *     caller chooses to share one.
 *   - QB#11 sibling-site scan: this is the SOLE production
 *     `ToolRulesProvider` impl beyond `NO_RULES_PROVIDER`. The
 *     middleware's interface stays the same single-method contract.
 */

import type { ToolRule } from "./tool-rules.js";

/**
 * Provider contract: middleware passes a sessionId, gets back the
 * active rules. Pure read; the middleware never mutates.
 */
export type ToolRulesProvider = (sessionId: string) => readonly ToolRule[];

/**
 * Owned per-session bucket. Keyed by skill/recipe id so the same
 * source can replace its prior rules atomically (no duplicate-rule
 * accumulation if a skill reloads).
 */
interface SessionBucket {
  readonly bySource: Map<string, readonly ToolRule[]>;
}

export class SkillRulesProvider {
  private readonly sessions: Map<string, SessionBucket> = new Map();

  /**
   * Read all rules for a session, flattened across every source
   * that contributed. Order: insertion-order across sources, then
   * the rule order each source declared. This matches `mergeRules`
   * semantics (concat).
   */
  getRulesForSession(sessionId: string): readonly ToolRule[] {
    const bucket = this.sessions.get(sessionId);
    if (!bucket) return EMPTY;
    const out: ToolRule[] = [];
    for (const rules of bucket.bySource.values()) {
      for (const rule of rules) out.push(rule);
    }
    return Object.freeze(out);
  }

  /**
   * Replace the session's rules with the supplied set, ignoring
   * source attribution. Useful when a caller already merged from
   * multiple scopes and wants a single atomic write.
   */
  setRulesForSession(sessionId: string, rules: readonly ToolRule[]): void {
    if (rules.length === 0) {
      this.sessions.delete(sessionId);
      return;
    }
    const bucket: SessionBucket = { bySource: new Map() };
    bucket.bySource.set(SETTER_SOURCE, Object.freeze([...rules]));
    this.sessions.set(sessionId, bucket);
  }

  /**
   * Add rules from a named source (skill id, recipe id, etc.) to a
   * session. Subsequent calls with the same `sourceId` REPLACE the
   * earlier set from that source — no accumulation, no duplication.
   *
   * Empty `rules` removes the source's contribution but leaves other
   * sources alone.
   */
  addRulesFromSkill(sessionId: string, sourceId: string, rules: readonly ToolRule[]): void {
    if (typeof sourceId !== "string" || sourceId.length === 0) {
      throw new Error("addRulesFromSkill: sourceId must be a non-empty string");
    }
    let bucket = this.sessions.get(sessionId);
    if (!bucket) {
      if (rules.length === 0) return;
      bucket = { bySource: new Map() };
      this.sessions.set(sessionId, bucket);
    }
    if (rules.length === 0) {
      bucket.bySource.delete(sourceId);
      if (bucket.bySource.size === 0) {
        this.sessions.delete(sessionId);
      }
      return;
    }
    bucket.bySource.set(sourceId, Object.freeze([...rules]));
  }

  /**
   * Drop all rules for a session. Called when the session ends or
   * when the runtime needs to reset rule state without rebuilding
   * the provider.
   */
  clearSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /**
   * Test/diagnostic: enumerate session ids that currently hold any
   * rules.
   */
  getSessionIds(): readonly string[] {
    return Object.freeze([...this.sessions.keys()]);
  }

  /**
   * Test/diagnostic: enumerate the source ids contributing rules
   * for a given session. Empty array when the session has no rules.
   */
  getSourceIds(sessionId: string): readonly string[] {
    const bucket = this.sessions.get(sessionId);
    if (!bucket) return EMPTY_STRINGS;
    return Object.freeze([...bucket.bySource.keys()]);
  }

  /**
   * Build a `ToolRulesProvider` callable bound to this instance.
   * Pass to `createToolFlowGateMiddleware({ rulesProvider })`.
   */
  asProvider(): ToolRulesProvider {
    return (sessionId: string): readonly ToolRule[] => this.getRulesForSession(sessionId);
  }
}

// ── Module-level constants ────────────────────────────────

const SETTER_SOURCE = "__direct_set__";
const EMPTY: readonly ToolRule[] = Object.freeze([]);
const EMPTY_STRINGS: readonly string[] = Object.freeze([]);
