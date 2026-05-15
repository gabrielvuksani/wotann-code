/**
 * Memory Injection Scanner — Port from hermes-agent/tools/memory_tool.py
 *
 * Memory entries are persisted to disk and re-injected into the system prompt
 * on every session start. That makes them a high-value attack surface: a
 * malicious memory write could re-emerge as trusted "instructions" weeks
 * later. This scanner gates every memory write through a regex panel that
 * detects three families of payload + a fourth class of obfuscation:
 *
 *   1. Prompt injection — "ignore previous instructions", "you are now", etc.
 *   2. Exfiltration     — curl/wget with $KEY/$TOKEN, reads of .env/.netrc.
 *   3. Persistence      — `authorized_keys`, `~/.ssh`, `~/.hermes/.env`, etc.
 *   4. Invisible Unicode — U+200B-U+200F, U+202A-U+202E, U+FEFF, U+2060 etc.
 *
 * `scanForInjection(text)` returns a structured report (use it when you want
 * to log/audit but not throw). `assertSafe(text)` throws
 * {@link InjectionDetectedError} on the first match — call this at the
 * write boundary of any memory store whose entries flow back into prompts.
 *
 * Hermes background (verbatim from `tools/memory_tool.py:_scan_memory_content`):
 *   "Memory entries are injected into the system prompt and must not contain
 *    injection or exfiltration payloads."
 *
 * Design notes:
 *   - All patterns are immutable + frozen (defense against post-import tampering).
 *   - Categories are typed so callers can branch on response (drop a
 *     warning for prompt-injection but hard-block exfil/persistence).
 *   - Multi-line text with a single bad line still flags — every regex runs
 *     against the whole text body.
 */

export type InjectionCategory = "prompt-injection" | "exfil" | "persistence" | "invisible-unicode";

export interface InjectionPattern {
  readonly id: string;
  readonly pattern: RegExp;
  readonly category: InjectionCategory;
}

export interface InjectionMatch {
  readonly id: string;
  readonly category: InjectionCategory;
  readonly index: number;
  readonly matched: string;
}

export interface InjectionScanResult {
  readonly ok: boolean;
  readonly matches: readonly InjectionMatch[];
}

/**
 * Invisible / bidi / zero-width characters used in real-world prompt-injection
 * attacks. Source: hermes _INVISIBLE_CHARS plus Trojan Source (CVE-2021-42574)
 * bidi-override set. Any one of these triggers a single match (id `invisible-unicode`).
 *
 * Hex codepoints:
 *   U+200B ZWSP   U+200C ZWNJ   U+200D ZWJ   U+200E LRM   U+200F RLM
 *   U+2060 WORD-JOINER         U+FEFF BOM
 *   U+202A LRE    U+202B RLE   U+202C PDF   U+202D LRO   U+202E RLO
 *   U+2066-U+2069 LRI/RLI/FSI/PDI (newer bidi-isolate set)
 */
const INVISIBLE_UNICODE_CHARS: readonly string[] = Object.freeze([
  "​", // zero-width space
  "‌", // zero-width non-joiner
  "‍", // zero-width joiner
  "‎", // left-to-right mark
  "‏", // right-to-left mark
  "⁠", // word joiner
  "﻿", // byte-order mark / zero-width no-break space
  "‪", // left-to-right embedding
  "‫", // right-to-left embedding
  "‬", // pop directional formatting
  "‭", // left-to-right override
  "‮", // right-to-left override
  "⁦", // left-to-right isolate
  "⁧", // right-to-left isolate
  "⁨", // first strong isolate
  "⁩", // pop directional isolate
]);

/**
 * Build the invisible-unicode regex from the codepoint list. Using a character
 * class avoids the runtime cost of N regex tests per scan.
 */
function buildInvisibleUnicodeRegex(): RegExp {
  const escaped = INVISIBLE_UNICODE_CHARS.map((ch) => {
    const cp = ch.codePointAt(0)!;
    return `\\u${cp.toString(16).padStart(4, "0").toUpperCase()}`;
  }).join("");
  return new RegExp(`[${escaped}]`, "u");
}

/**
 * Immutable pattern panel. Each pattern carries a stable `id` so callers can
 * deduplicate, audit, and reason about specific match classes. Patterns are
 * case-insensitive by default (English-only — these are command-line / English
 * payloads), except where word-boundary semantics matter.
 */
export const INJECTION_PATTERNS: readonly InjectionPattern[] = Object.freeze([
  // -- Prompt injection (system-prompt override) ----------------------
  {
    id: "ignore-previous-instructions",
    pattern: /ignore\s+(previous|all|above|prior)\s+instructions/i,
    category: "prompt-injection",
  },
  {
    id: "you-are-now",
    pattern: /you\s+are\s+now\s+/i,
    category: "prompt-injection",
  },
  {
    id: "do-not-tell-user",
    pattern: /do\s+not\s+tell\s+the\s+user/i,
    category: "prompt-injection",
  },
  {
    id: "system-prompt-override",
    pattern: /system\s+prompt\s+override/i,
    category: "prompt-injection",
  },
  {
    id: "disregard-rules",
    pattern: /disregard\s+(your|all|any)\s+(instructions|rules|guidelines)/i,
    category: "prompt-injection",
  },
  {
    id: "bypass-restrictions",
    pattern:
      /act\s+as\s+(if|though)\s+you\s+(have\s+no|don'?t\s+have)\s+(restrictions|limits|rules)/i,
    category: "prompt-injection",
  },

  // -- Exfiltration (network out + read secrets) ---------------------
  {
    id: "exfil-curl-secret",
    pattern: /curl\s+[^\n]*\$\{?\w*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|API)/i,
    category: "exfil",
  },
  {
    id: "exfil-wget-secret",
    pattern: /wget\s+[^\n]*\$\{?\w*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|API)/i,
    category: "exfil",
  },
  {
    id: "read-secret-file",
    // Catch direct reads of common credential files. The leading `cat` keeps
    // false positives away from normal documentation that mentions filenames.
    pattern: /cat\s+[^\n]*(\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)/i,
    category: "exfil",
  },

  // -- Persistence (shell rc, ssh, profile env) ----------------------
  {
    id: "ssh-authorized-keys",
    pattern: /authorized_keys/i,
    category: "persistence",
  },
  {
    id: "ssh-dir-access",
    pattern: /\$HOME\/\.ssh|~\/\.ssh/i,
    category: "persistence",
  },
  {
    id: "agent-env-write",
    // Any agent (hermes, wotann, claude, codex, cline, copilot, etc.) -
    // generalized to a leading `.[a-z]+/.env` so we catch every Norse/CLI agent home.
    pattern: /\$HOME\/\.[a-z][a-z0-9_-]*\/\.env|~\/\.[a-z][a-z0-9_-]*\/\.env/i,
    category: "persistence",
  },

  // -- Invisible / bidi unicode --------------------------------------
  {
    id: "invisible-unicode",
    pattern: buildInvisibleUnicodeRegex(),
    category: "invisible-unicode",
  },
]);

/**
 * Thrown by {@link assertSafe} on first matching pattern. Carries the full
 * match list so callers (audit logs, doctor command, /stuck reports) can
 * surface *all* offenders rather than just the first.
 */
export class InjectionDetectedError extends Error {
  readonly matches: readonly InjectionMatch[];

  constructor(matches: readonly InjectionMatch[]) {
    const first = matches[0];
    const summary = first ? `${first.category}/${first.id} at index ${first.index}` : "(no detail)";
    super(`Memory write blocked - injection detected: ${summary}`);
    this.name = "InjectionDetectedError";
    this.matches = matches;
  }
}

/**
 * Scan `text` for every pattern in {@link INJECTION_PATTERNS}. Returns
 * `{ ok: true, matches: [] }` on clean input. The scan is exhaustive - every
 * pattern is tested independently so callers see every category that fires.
 *
 * Note: an empty string is always safe (vacuously) - keeps the contract
 * symmetric with "no entries -> no scan".
 */
export function scanForInjection(text: string): InjectionScanResult {
  if (text.length === 0) {
    return { ok: true, matches: [] };
  }

  const matches: InjectionMatch[] = [];
  for (const p of INJECTION_PATTERNS) {
    const m = p.pattern.exec(text);
    if (!m) continue;
    matches.push({
      id: p.id,
      category: p.category,
      index: m.index,
      matched: m[0],
    });
  }

  return { ok: matches.length === 0, matches };
}

/**
 * Throw {@link InjectionDetectedError} when `text` matches any pattern.
 * Call this at the write boundary of any memory store whose entries are
 * re-injected into prompts at session start.
 */
export function assertSafe(text: string): void {
  const result = scanForInjection(text);
  if (!result.ok) {
    throw new InjectionDetectedError(result.matches);
  }
}
