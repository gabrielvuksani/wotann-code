/**
 * RTK output-compression — selective token reduction for shell tool output.
 *
 * Inspired by rtk-ai/rtk's claim of 60-90% token reduction on common
 * shell commands (git/npm/docker/k8s/test) via intelligent
 * filter+group+truncate+dedupe rules. The agent-loop pays per-token;
 * a 100-line `git status` consumed verbatim costs ~400-600 tokens, but
 * the agent only really needs "5 modified files, 2 untracked" + the
 * filenames — that's ~50 tokens.
 *
 * Pure utility — runs locally before output enters the agent's context,
 * never modifies the actual shell command. Rules are pattern-matched
 * against the command string; first matching rule wins. Generic
 * "head + tail" fallback applies when no specific rule matches and
 * output is over the byte threshold.
 *
 * QB#3 honest stub: when compression would lose information critical
 * to the agent's decision (e.g., a full diff), the rule emits a
 * `[truncated — N more lines]` breadcrumb so the agent knows the output
 * was abridged. Full output remains accessible via re-run with explicit
 * args.
 *
 * QB#7 per-call state: rules are looked up freshly per call; no
 * module-global mutation.
 */

export interface CompressionRule {
  /** Human-readable name for telemetry. */
  readonly name: string;
  /** Match against the command string. First matching rule wins. */
  matches(command: string): boolean;
  /** Transform raw output into compressed form. */
  compress(output: string): string;
}

export interface CompressionResult {
  readonly compressed: string;
  readonly originalBytes: number;
  readonly compressedBytes: number;
  readonly ratio: number;
  readonly ruleApplied: string;
  readonly truncated: boolean;
}

const COMPRESSION_THRESHOLD_BYTES = 50_000;
const GENERIC_HEAD_LINES = 30;
const GENERIC_TAIL_LINES = 30;

/**
 * Default compression rules. Order matters — first match wins, so
 * narrower patterns must come before broader ones.
 *
 * Each rule keeps the SIGNAL (filenames, error markers, summary
 * counts) and drops the NOISE (passing test names, every commit
 * subject in a 10000-entry log, etc.).
 */
const BUILT_IN_RULES: readonly CompressionRule[] = Object.freeze([
  // git status — keep status lines, drop untracked file count if huge.
  {
    name: "git-status",
    matches: (cmd) => /\bgit\s+status\b/.test(cmd),
    compress: (output) => {
      const lines = output.split("\n");
      const statusLines = lines.filter((l) => /^\s*[MADRCU?!]\s/.test(l) || /^\?\?\s/.test(l));
      if (statusLines.length === 0) return output;
      const firstLine = lines[0] ?? "";
      // Cap to 100 status lines + summary counts.
      const kept = statusLines.slice(0, 100);
      const dropped = statusLines.length - kept.length;
      const summary = dropped > 0 ? `\n[+${dropped} more changed files]` : "";
      return `${firstLine}\n${kept.join("\n")}${summary}`;
    },
  },
  // git log — limit to first 50 entries.
  {
    name: "git-log",
    matches: (cmd) => /\bgit\s+log\b/.test(cmd) && !/--graph|-p\b|--patch/.test(cmd),
    compress: (output) => {
      const lines = output.split("\n");
      if (lines.length <= 50) return output;
      const kept = lines.slice(0, 50);
      return `${kept.join("\n")}\n[+${lines.length - 50} more commits — use --max-count=N to get a specific window]`;
    },
  },
  // npm test / vitest / jest — keep failures, summarize passing.
  {
    name: "test-runner",
    matches: (cmd) => /\b(?:npm\s+(?:t|test)|npx\s+vitest|npx\s+jest|vitest\s|jest\s)\b/.test(cmd),
    compress: (output) => {
      const lines = output.split("\n");
      // Two patterns — the case-sensitive class catches FAIL/× markers
      // exactly; the case-insensitive Error-prefix pattern catches stack
      // traces. Splitting them avoids the /i flag widening the bracket
      // class to match any line containing F/A/I/L (which would match
      // "passing" — letter "a" — and treat every line as a failure).
      const failureMarker = /[✘❌×]|\bFAIL\b/;
      const errorPrefix = /^\s*(?:Error:|AssertionError|TypeError|ReferenceError)/i;
      const failureLines: string[] = [];
      let inFailure = false;
      let failureContextLines = 0;
      for (const line of lines) {
        if (failureMarker.test(line) || errorPrefix.test(line)) {
          inFailure = true;
          failureContextLines = 0;
          failureLines.push(line);
        } else if (inFailure && failureContextLines < 8) {
          failureLines.push(line);
          failureContextLines++;
          if (line.trim() === "") inFailure = false;
        }
      }
      // Always keep the final 12 lines (test summary, totals, duration).
      const tail = lines.slice(-12);
      if (failureLines.length === 0) {
        // No failures detected — compress to head+tail only.
        const head = lines.slice(0, 5);
        return `${head.join("\n")}\n[…passing test names elided — ${lines.length} total lines…]\n${tail.join("\n")}`;
      }
      return `${failureLines.join("\n")}\n[…passing tests elided…]\n${tail.join("\n")}`;
    },
  },
  // ls -la / ls -l — cap entry count.
  {
    name: "ls-listing",
    matches: (cmd) => /\bls\s+-[la]+\b/.test(cmd),
    compress: (output) => {
      const lines = output.split("\n");
      if (lines.length <= 100) return output;
      // First line is "total N", keep it. Then first 80 + last 10 + drop count.
      const head = lines.slice(0, 81);
      const tail = lines.slice(-10);
      const dropped = lines.length - 91;
      return `${head.join("\n")}\n[+${dropped} more entries]\n${tail.join("\n")}`;
    },
  },
  // docker ps / kubectl get — keep header + entries up to 50, summarize.
  {
    name: "table-listing",
    matches: (cmd) =>
      /\bdocker\s+(?:ps|images|volume\s+ls|network\s+ls)\b/.test(cmd) ||
      /\bkubectl\s+get\b/.test(cmd),
    compress: (output) => {
      const lines = output.split("\n");
      if (lines.length <= 50) return output;
      const header = lines[0] ?? "";
      const entries = lines.slice(1, 50);
      const dropped = lines.length - 50;
      return `${header}\n${entries.join("\n")}\n[+${dropped} more rows]`;
    },
  },
  // npm install / npm ci — drop the per-package progress noise, keep
  // version + warnings + totals.
  {
    name: "npm-install",
    matches: (cmd) => /\bnpm\s+(?:i|install|ci)\b/.test(cmd),
    compress: (output) => {
      const lines = output.split("\n");
      const kept = lines.filter(
        (l) =>
          /\b(?:added|removed|changed|audited|funding|warning|error|deprecated|notice)\b/i.test(
            l,
          ) || /^npm /.test(l),
      );
      if (kept.length < 5) return output; // not enough signal — pass through
      return kept.join("\n");
    },
  },
  // find — cap output count.
  {
    name: "find-output",
    matches: (cmd) => /^\s*find\s/.test(cmd),
    compress: (output) => {
      const lines = output.split("\n").filter((l) => l.trim() !== "");
      if (lines.length <= 200) return output;
      const head = lines.slice(0, 100);
      const tail = lines.slice(-50);
      return `${head.join("\n")}\n[+${lines.length - 150} more matches]\n${tail.join("\n")}`;
    },
  },
]);

/**
 * Generic head+tail fallback. Runs when no rule matches AND output
 * exceeds the byte threshold. Keeps first GENERIC_HEAD_LINES + last
 * GENERIC_TAIL_LINES with a "[…N lines elided…]" marker between.
 */
function genericHeadTail(output: string): string {
  const lines = output.split("\n");
  if (lines.length <= GENERIC_HEAD_LINES + GENERIC_TAIL_LINES + 10) return output;
  const head = lines.slice(0, GENERIC_HEAD_LINES);
  const tail = lines.slice(-GENERIC_TAIL_LINES);
  const elided = lines.length - GENERIC_HEAD_LINES - GENERIC_TAIL_LINES;
  return `${head.join("\n")}\n[…${elided} lines elided…]\n${tail.join("\n")}`;
}

/**
 * Compress a shell command's output. Selects a built-in rule via
 * pattern match against the command. When no rule matches and the
 * output is above the threshold, falls back to head+tail. When output
 * is small, returns as-is (no compression overhead).
 */
export function compressShellOutput(
  command: string,
  output: string,
  options?: { readonly extraRules?: readonly CompressionRule[] },
): CompressionResult {
  const originalBytes = Buffer.byteLength(output, "utf-8");
  const rules: readonly CompressionRule[] = options?.extraRules
    ? [...options.extraRules, ...BUILT_IN_RULES]
    : BUILT_IN_RULES;
  for (const rule of rules) {
    if (rule.matches(command)) {
      const compressed = rule.compress(output);
      const compressedBytes = Buffer.byteLength(compressed, "utf-8");
      return {
        compressed,
        originalBytes,
        compressedBytes,
        ratio: originalBytes === 0 ? 1 : compressedBytes / originalBytes,
        ruleApplied: rule.name,
        truncated: compressedBytes < originalBytes,
      };
    }
  }
  // No specific rule — apply generic threshold check.
  if (originalBytes < COMPRESSION_THRESHOLD_BYTES) {
    return {
      compressed: output,
      originalBytes,
      compressedBytes: originalBytes,
      ratio: 1,
      ruleApplied: "passthrough",
      truncated: false,
    };
  }
  const compressed = genericHeadTail(output);
  const compressedBytes = Buffer.byteLength(compressed, "utf-8");
  return {
    compressed,
    originalBytes,
    compressedBytes,
    ratio: compressedBytes / originalBytes,
    ruleApplied: "generic-head-tail",
    truncated: true,
  };
}

/**
 * Programmatic API: register additional rules at runtime. Rules are
 * NOT mutated — we return a fresh closure that consults the union of
 * built-ins + extras. Reflects QB#7 (no module-global mutation).
 */
export function withExtraRules(
  extraRules: readonly CompressionRule[],
): (command: string, output: string) => CompressionResult {
  return (command, output) => compressShellOutput(command, output, { extraRules });
}

/** Expose the built-in rules so callers can introspect or test them. */
export function getBuiltInRules(): readonly CompressionRule[] {
  return BUILT_IN_RULES;
}
