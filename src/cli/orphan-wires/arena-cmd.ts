/**
 * `wotann ow arena <verb>` — quarantined legacy multi-model arena CLI surface.
 *
 * Verbs:
 *   run --query <q>            Run an arena across N free-tier models
 *     [--providers <ids>]      Comma-separated provider list (default:
 *                              pollinations,llm7,ovh,horde)
 *     [--voting <scheme>]      longest | most-agreeing | first-ok
 *                              (default: most-agreeing)
 *     [--timeout-ms <n>]       Per-contestant timeout (default 30000)
 *     [--md|--json]            Output format (default md)
 *     [--out <path>]           Also write to file
 *   list                       List built-in free-tier providers
 *
 * The historical anonymous endpoint catalog remains as subtraction debt.
 * Arena execution is disabled until it routes through authenticated providers.
 *
 * Quality bars:
 *   - QB#3 honest: every contestant error is captured into the
 *     ContestantResult, not swallowed
 *   - QB#11 sibling-site: composes runArena + public-tier adapters
 *   - QB#13 no env reads outside provider key resolution
 */

import { promises as fs } from "node:fs";
import type { Command } from "commander";
import {
  renderArenaMarkdown,
  runArena,
  type Contestant,
  type ContestantFn,
  type VotingScheme,
} from "../../orchestration/multi-model-arena.js";

// ── Built-in provider catalog ────────────────────────────────────────

interface BuiltinProvider {
  readonly id: string;
  readonly label: string;
  readonly weight: number;
  readonly url: string;
  readonly model: string;
  readonly auth?: string; // header value if needed
}

const BUILTIN_PROVIDERS: Readonly<Record<string, BuiltinProvider>> = Object.freeze({
  pollinations: {
    id: "pollinations",
    label: "Pollinations (GPT-OSS-20B)",
    weight: 1.0,
    url: "https://text.pollinations.ai/openai/chat/completions",
    model: "openai-fast",
  },
  llm7: {
    id: "llm7",
    label: "LLM7.io (anonymous)",
    weight: 1.0,
    url: "https://api.llm7.io/v1/chat/completions",
    model: "gpt-4o-mini",
  },
  ovh: {
    id: "ovh",
    label: "OVHcloud (Llama 3.3 70B)",
    weight: 1.0,
    url: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions",
    model: "Meta-Llama-3_3-70B-Instruct",
  },
  horde: {
    id: "horde",
    label: "AI Horde (anonymous)",
    weight: 0.5,
    url: "https://aihorde.net/api/v2/generate/text/async",
    model: "koboldcpp/llama3",
  },
});

function buildContestant(p: BuiltinProvider): Contestant {
  const fn: ContestantFn = async (prompt: string) => {
    // Skip Horde for the basic OpenAI-compat path — it has its own queue
    // protocol. Surface a structured "skipped" via thrown error.
    if (p.id === "horde") {
      throw new Error("Horde requires a queue-aware client; use 'wotann ow redteam-scan' instead");
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (p.auth) headers["authorization"] = p.auth;
    const res = await fetch(p.url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: p.model,
        messages: [{ role: "user", content: prompt }],
        stream: false,
      }),
    });
    if (!res.ok) {
      throw new Error(
        `${p.id} HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`,
      );
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? "";
  };
  return { id: p.id, label: p.label, weight: p.weight, fn };
}

function isVoting(s: string): s is VotingScheme {
  return s === "longest" || s === "most-agreeing" || s === "judge-scored" || s === "first-ok";
}

// ── Verb handlers ────────────────────────────────────────────────────

function runList(): never {
  process.stdout.write("Legacy anonymous arena providers are disabled in the WOTANN trust layer.\n");
  process.exit(0);
}

interface RunOpts {
  readonly query?: string;
  readonly providers?: string;
  readonly voting?: string;
  readonly timeoutMs?: string;
  readonly md?: boolean;
  readonly json?: boolean;
  readonly out?: string;
}

const ANONYMOUS_ARENA_INFERENCE_ENABLED = false;

async function runArenaVerb(opts: RunOpts): Promise<void> {
  if (!ANONYMOUS_ARENA_INFERENCE_ENABLED) {
    throw new Error(
      "Legacy anonymous arena inference is disabled in the WOTANN trust layer. Use configured authenticated providers.",
    );
  }
  if (!opts.query || opts.query.length === 0) {
    process.stderr.write("--query <text> is required\n");
    process.exit(2);
  }
  const providerIds = opts.providers
    ? opts.providers
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : ["pollinations", "llm7", "ovh"];

  const contestants: Contestant[] = [];
  for (const id of providerIds) {
    const p = BUILTIN_PROVIDERS[id];
    if (!p) {
      process.stderr.write(
        `Unknown provider: ${id}. Available: ${Object.keys(BUILTIN_PROVIDERS).join(", ")}\n`,
      );
      process.exit(2);
    }
    contestants.push(buildContestant(p));
  }

  const voting: VotingScheme = opts.voting && isVoting(opts.voting) ? opts.voting : "most-agreeing";
  const timeoutMs = opts.timeoutMs ? Number.parseInt(opts.timeoutMs, 10) : 30_000;
  if (Number.isNaN(timeoutMs) || timeoutMs <= 0) {
    process.stderr.write(`--timeout-ms must be a positive integer\n`);
    process.exit(2);
  }

  const result = await runArena({
    query: opts.query,
    contestants,
    voting,
    timeoutMs,
  });

  let body: string;
  if (opts.json) body = JSON.stringify(result, null, 2);
  else body = renderArenaMarkdown(result);
  process.stdout.write(`${body}\n`);
  if (opts.out) {
    await fs.writeFile(opts.out, body, "utf8");
    process.stderr.write(`Wrote arena report to ${opts.out}\n`);
  }
  process.exit(result.winnerId ? 0 : 1);
}

export { runArenaVerb as _runArenaVerbForTesting };

// ── Registration ─────────────────────────────────────────────────────

export function registerArenaWire(parent: Command): void {
  const cmd = parent
    .command("arena")
    .description("Quarantined legacy arena compatibility surface");

  cmd
    .command("list")
    .description("Report that legacy anonymous arena providers are disabled")
    .action(() => runList());

  cmd
    .command("run")
    .description("Run a query across N parallel providers and produce a side-by-side report")
    .requiredOption("--query <text>", "The query to fan out")
    .option("--providers <ids>", "Legacy provider list (execution disabled)")
    .option("--voting <scheme>", "longest | most-agreeing | first-ok (default: most-agreeing)")
    .option("--timeout-ms <n>", "Per-contestant timeout (default 30000)")
    .option("--md", "Emit Markdown report (default)", true)
    .option("--json", "Emit JSON instead of Markdown", false)
    .option("--out <path>", "Also write the report to a file")
    .action(async (opts: RunOpts) => {
      try {
        await runArenaVerb(opts);
      } catch (err) {
        process.stderr.write(
          `arena run failed: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        process.exit(1);
      }
    });
}
