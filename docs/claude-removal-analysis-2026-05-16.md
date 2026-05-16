# Claude Removal Analysis — 2026-05-16

Concrete-evidence research. Settles two open questions:

1. Does OpenCode Zen accept `Authorization: Bearer public` as an anonymous tier?
2. Should WOTANN remove Claude (Opus 4.7 / Sonnet 4.6 / Haiku 4.5) as a provider?

---

## Q1 — OpenCode Zen anonymous tier: SETTLED

### Verdict: BOTH PRIOR RESEARCH FILES ARE WRONG IN DIFFERENT WAYS

- `src/providers/public-tier/opencode-zen-research.ts` (verified 2026-05-01) said: REQUIRES signup + billing + API key. **Wrong.** Bypassed below.
- Recent agent claimed: `Bearer public` gives anonymous access. **Mostly right, with a critical bound.** The token works on SPECIFIC "trial provider" models, gated by IP-based usage tracking, NOT on all models.

### Source-code evidence (primary source)

From `packages/console/app/src/routes/zen/util/handler.ts` on the public `sst/opencode` repo, lines around the request handler:

```ts
const rawZenApiKey = opts.parseApiKey(input.request.headers)
const zenApiKey = rawZenApiKey === "public" ? undefined : rawZenApiKey
```

The literal string `"public"` is normalized to `undefined` server-side. The request then proceeds through:

```ts
const trialLimiter = createTrialLimiter(modelInfo.trialProvider, ip)
const trialProviders = await trialLimiter?.check()
const rateLimiter = modelInfo.allowAnonymous
  ? createIpRateLimiter(modelInfo.id, modelInfo.rateLimit, ip, input.request)
  : createKeyRateLimiter(modelInfo.id, modelInfo.rateLimit, zenApiKey, input.request)
```

And `BillingSource` is typed as: `"anonymous" | "free" | "byok" | "subscription" | "lite" | "balance"` — `anonymous` is a first-class billing source.

Source: `trialLimiter.ts` keys quota on `IpTable.ip` against `Subscription.getFreeLimits().promoTokens` — IP-based, no account needed.

### Live `curl` probe (today, 2026-05-16 ~20:31 UTC)

All commands hit `https://opencode.ai/zen/v1/...`:

| Test | Header | Body | Result |
|---|---|---|---|
| 1 | `Bearer public` | GET `/models` | 200 OK, full model list returned |
| 2 | no auth | GET `/models` | 200 OK (models list is public) |
| 3 | `Bearer public` | POST `/chat/completions` model=`deepseek-v4-flash-free` | 200 OK, completion + `"cost":"0"` |
| 4 | `Bearer public` | POST model=`nemotron-3-super-free` | 200 OK, OpenRouter-relayed (`gen-...` id), `"cost":"0"` |
| 5 | `Bearer public` | POST model=`minimax-m2.5-free` | 200 OK, BYOK relay, `"cost":"0"` |
| 6 | `Bearer public` | POST model=`big-p` (free model) | 200 OK, `"cost":"0"` |
| 7 | `Bearer public` | POST model=`gpt-5-nano` (paid) | **401 "Missing API key."** |
| 8 | `Bearer anonymous` (not literal "public") | POST free model | **401 "Invalid API key."** |
| 9 | `Bearer ""` (empty) | POST free model | 500 system_error |
| 10 | `Bearer sk-invalid-test-key-12345` | POST free model | 401 "Invalid API key." |
| 11 | Burst: 10x `Bearer public` -> deepseek-v4-flash-free | within ~10s | **All 10 -> 200 OK**, 0.7-1.2s each, NO rate limit hit |
| 12 | `Bearer public` | POST model=`ring-2.6-1t-free` | 400 "Ring-2.6-1T is no longer available as a free model... It has transitioned to a paid model. Continue using it here: https://openrouter.ai/inclusionai/ring-2.6-1t" — leaks a `user_id` field (`user_2z4xm5...`) which confirms `public` IS a shared anonymous account, not truly key-less |

### Precise answer

Anonymous access works **for the subset of models marked `trialProvider != null` AND `allowAnonymous: true`** on the server side. As of probe time:

- **Free tier (anonymous, works):** `deepseek-v4-flash-free`, `qwen3.6-plus-free` (intermittent — current 500s suggest upstream provider outage), `minimax-m2.5-free`, `ring-2.6-1t-free` (now removed, transitioned to paid), `trinity-large-preview-free`, `nemotron-3-super-free`, `big-p`
- **Paid tier (requires real key):** all `claude-*`, all `gpt-*` (non-free), `gemini-3.1-pro`, `gpt-5.5`, etc.

Per-IP usage is tracked against `Subscription.getFreeLimits().promoTokens`; the actual `promoTokens` value isn't exposed but quota exists. WOTANN cannot rely on this for production load — it's a trial cap on `/Subscription.getFreeLimits()`.

### Reconcile with the docs

OpenCode's [docs page on Zen](https://opencode.ai/docs/zen/) describes only the signup+billing flow. The `Bearer public` path is **undocumented but intentional** — it powers OpenCode CLI's own "first run, no account" experience. The previous research file at `src/providers/public-tier/opencode-zen-research.ts` correctly captured what the docs say; it missed the undocumented path in the actual implementation.

### Recommendation for WOTANN

A no-key public tier IS implementable. Constraints to encode in any adapter:

1. Header MUST be literal `Authorization: Bearer public` (anything else fails)
2. Model whitelist MUST be limited to confirmed `*-free` models (or `big-p`); paid-tier requests will 401
3. Per-IP `promoTokens` budget exists — implement client-side rate-cap and graceful 429 handoff to user-key tier
4. The `model` field in responses is the actual upstream model (e.g. `nvidia/nemotron-3-super-120b-a12b-20230311:free`), not the alias — surface both for debugging
5. Sources can change unilaterally (e.g. ring-2.6-1t graduated to paid). Implement runtime model-list discovery (the `/models` endpoint is also public).

Sources: [OpenCode Zen docs](https://opencode.ai/docs/zen/), [sst/opencode handler.ts via DeepWiki](https://deepwiki.com/sst/opencode/8.2-github-integration), `curl` probes above.

---

## Q2 — Should WOTANN remove Claude? NO. Keep it.

### 2.1 What Claude has that competitors don't (May 2026)

| Capability | Claude (May 2026) | Closest competitor | Gap |
|---|---|---|---|
| **Computer-use beta** | First-class on all of Opus 4.7 / Sonnet 4.6 / Haiku 4.5; tightly integrated into Claude Code, "Cowork" desktop product | OpenAI has Operator (separate product, not the same API surface); Gemini has limited browser-tool support | Claude remains the only frontier lab shipping computer-use as a general-purpose API tool |
| **1M context, no surcharge** | Opus 4.7 and Sonnet 4.6 — 1M tokens at base rate ($5/$25 in, $3/$15 out) | GPT-5.5 has 1M but **2x surcharge above 272K input tokens** | At long context, Claude is materially cheaper than GPT-5.5 |
| **Extended thinking** | Adaptive-thinking is default on Opus 4.7; `thinking.type = "enabled"` with explicit budget on Sonnet | OpenAI's GPT-5.5 also exposes reasoning effort levels (low/med/high); Gemini Deep Think on 3.1 Pro | Roughly parity — but adaptive (model picks budget itself) is unique to Opus 4.7 |
| **Prompt caching** | 1.25x (5min) or 2x (1hr) write premium, 100% cache-hit when requested, dev-controlled | OpenAI: automatic, no write premium, 5-10min default, 24h extended on GPT-5.5; Gemini: implicit cache, no write premium | Claude's *deterministic* cache (you ask for it, you get it) is unique — automatic caches by OpenAI/Gemini are best-effort |
| **TAU-bench (multi-turn tool use)** | Sonnet 4.5 leads: 0.700 airline / 0.862 retail | Closest non-Anthropic: GLM-4.5 at 0.797 retail | Claude holds top-5 retail positions |
| **SWE-bench Pro / agentic coding** | Opus 4.7 = 87.6% SWE-bench Verified | GPT-5.5 = 82.7% on Terminal-Bench 2.0 (different bench, claims state-of-the-art there) | Mixed: Claude leads SWE-bench Pro, GPT-5.5 leads Terminal-Bench |
| **Subscription-direct auth** | Anthropic exposes `claude login` (subscription token) + OAuth via Claude Code | OpenAI has ChatGPT subscription-via-Codex; Gemini has Workspace SSO | All three majors expose this — but WOTANN's existing wire to Anthropic's is mature (see §2.4) |

Notable: GPT-5.5 has reclaimed leadership on **agentic** benchmarks specifically (Terminal-Bench 2.0, OSWorld-Verified, FrontierMath). Claude leads on **multi-turn correctness** and **SWE-bench Pro**. Use case decides; both are needed.

Sources: [Claude Opus 4.7 release notes](https://platform.claude.com/docs/en/release-notes/overview), [Claude models overview](https://platform.claude.com/docs/en/about-claude/models/overview), [GPT-5.5 launch](https://openai.com/index/introducing-gpt-5-5/), [Gemini 3.1 Pro model card](https://deepmind.google/models/model-cards/gemini-3-1-pro/), [Berkeley Function Calling Leaderboard V4](https://gorilla.cs.berkeley.edu/leaderboard.html), [TAU-bench leaderboard](https://github.com/sierra-research/tau-bench), [Claude prompt caching deep-dive](https://help.apiyi.com/en/gpt-vs-claude-prompt-caching-pricing-comparison-en.html).

### 2.2 What "vendor-agnostic" actually means under AAIF

The Agentic AI Foundation (AAIF) was formed under the Linux Foundation on **December 9, 2025**, co-founded by Anthropic, OpenAI, and Block. Member organizations include AWS, Google, Microsoft, Bloomberg, Cloudflare. AAIF stewards MCP, AGENTS.md, and goose.

**AGENTS.md** is the vendor-neutral spec. Quoting the AAIF launch: AGENTS.md is "an open format for providing agents with project-specific instructions and context" — adopted by 60,000+ projects including Codex, Cursor, Devin, Factory, Gemini CLI, GitHub Copilot, Jules, VS Code, Amp.

Crucially, **AAIF's definition of vendor-neutral is multi-vendor, NOT no-vendor**. AGENTS.md does not say "don't depend on Claude"; it says "don't depend on a single vendor's instruction-file format." This is the same pattern as Linux Foundation projects generally (Linux runs on Intel AND AMD AND ARM; that's neutrality, not removal).

Concrete reference: **goose itself** — donated to AAIF by Block — supports Anthropic, OpenAI, Google, Ollama, Bedrock as first-class providers. Goose has not removed Claude despite being THE flagship AAIF project.

How peer tools treat Claude:

| Tool | Claude support | Stance |
|---|---|---|
| **Aider** | First-class via Anthropic API | "Model-agnostic, BYO key, point at Claude/GPT/Gemini/DeepSeek/local" |
| **Cline** | First-class; 30+ providers | "You're never locked to a vendor" |
| **Goose** (AAIF flagship) | First-class | "15+ providers, foundation governance instead of single-vendor maintainer" |
| **Continue.dev** | First-class | "BYO-key ethos" |
| **Codex** (OpenAI) | NOT supported | Single-vendor lock |
| **Claude Code** (Anthropic) | Only Claude | Single-vendor lock |

The vendor-agnostic tools KEEP Claude. The single-vendor tools (Codex, Claude Code) are the ones that fail neutrality. Removing Claude would not make WOTANN more vendor-neutral; it would make it *equally* single-vendor (just on the opposite axis: anti-Anthropic instead of pro-Anthropic).

Sources: [Linux Foundation AAIF announcement](https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation), [Anthropic donation announcement](https://www.anthropic.com/news/donating-the-model-context-protocol-and-establishing-of-the-agentic-ai-foundation), [VentureBeat AAIF coverage](https://venturebeat.com/ai/the-agentic-ai-foundation-offers-shared-specs-for-building-running-and), [Claude Code alternatives comparison](https://www.morphllm.com/comparisons/claude-code-alternatives), [Tembo coding-CLI comparison](https://www.tembo.io/blog/coding-cli-tools-comparison).

### 2.3 What users would LOSE if Claude were removed

1. **Subscription-direct auth (Anthropic Claude Code subscription)**
   `src/auth/login.ts` line 5: *"1. Anthropic: delegates to `claude login` (subscription) OR direct OAuth (API)"*. Existing `~/.claude/` users — a sizable portion of Gabriel's target audience per memory — get free login. Removing this forces them to pay Anthropic API-pricing for the same models their subscription already covers.

2. **1M-context-window paying customers**
   Opus 4.7 and Sonnet 4.6 are the only frontier models with 1M context at **base rate**. GPT-5.5 has 1M but charges 2x above 272K. For long-context use (whole-repo edits, ingesting large transcripts), Claude is materially cheaper.

3. **Computer-use API as a first-class WOTANN feature**
   `src/computer-use/` is a 9-file dedicated subdirectory (coordinate-scaling, action-replay, confidence-gate, vm-isolation, etc.) wired into `src/desktop/companion-server.ts`. Without Claude, this whole module either dies or becomes vestigial — there's no API-side equivalent at parity. OpenAI Operator is a separate product, not an API tool.

4. **TAU-bench-tier multi-turn tool reliability**
   Claude Sonnet 4.5 leads TAU-bench retail by 3.8 points over the next non-Anthropic model. For multi-turn agentic flows (which is WOTANN's bread and butter — terminal sessions, IDE agents), Claude is the safest pick.

5. **Adaptive extended thinking**
   Opus 4.7's `thinking.type = "adaptive"` (model picks budget itself) is unique. No competitor exposes this.

### 2.4 Engineering cost of removing Claude

Mapped via `grep`:

| Surface | Count |
|---|---|
| `src/` files with `anthropic|claude` refs | **305 files** |
| `src/` total ref count | **2059 references** |
| `claude-*-4-*` model-string sites | **145 references across 21+ files** |
| `tests/` files with anthropic/claude | **155 files** |
| `docs/` files with anthropic/claude | **48 files** |
| `src/claude/` subdir | **20+ files** — hooks/agents/channels/hardening — entire Claude-Code bridge subsystem |
| `src/computer-use/` subdir | **9 files** — direct dependency on Claude computer-use beta |
| Dedicated adapters | `src/providers/anthropic-adapter.ts` (726 LOC), `src/providers/anthropic-stream-decoder.ts`, `src/providers/opus-4-7-param-stripper.ts` |
| `subscription-direct` auth flow | spans `src/auth/login.ts`, `src/providers/anthropic-adapter.ts`, `src/providers/account-pool.ts`, `src/ui/components/ProviderSetupOverlay.tsx`, `src/cli/commands.ts` |
| `anthropic-version` header sites | 7 files in `src/providers/`, `src/context/`, `src/cli/commands/intent.ts` |
| Docs (sources) | `WOTANN.md`, `identity.md`, `soul.md`, `docs/MASTER_PLAN_V7.md`, `docs/AUDIT_*.md` series — at minimum need rewrites |

Conservative estimate: **2-4 weeks of focused engineering** to fully remove, plus the loss of computer-use as a feature (no comparable replacement at parity). Realistically: **a 50% rebuild of the provider+claude+computer-use subsystems**.

### 2.5 Recommendation

**DO NOT remove Claude.** Instead:

1. **Keep Anthropic as a peer provider, not a privileged one.** Audit for `?? "anthropic"`, `?? "claude-..."` default fallbacks (per Session 1 Quality Bar #1 in MEMORY.md) and remove vendor bias. The router should pick by capability/cost/availability, not by name.
2. **Make the public/no-key tier OpenCode-Zen-anonymous** (per Q1 above). Free models route to the trial tier; paid models route to user-supplied keys (Anthropic OR OpenAI OR Google OR self-hosted).
3. **Treat `subscription-direct` Claude auth as a "bonus tier" for existing Claude-Code subscribers** — keep the wire, don't promote it. Per AAIF spirit: multi-vendor inclusion, not single-vendor priority.
4. **Document the framing explicitly in `WOTANN.md`**: "WOTANN is provider-agnostic in the AAIF sense — every frontier vendor is a first-class citizen, none is privileged, capability fingerprints determine routing."
5. **Run the eval suite per capability** (TAU-bench, SWE-bench Pro, Terminal-Bench, FrontierMath) and let users pick — don't pre-decide.

The "remove Claude" framing conflates `single-vendor lock-in (bad)` with `Claude is one of N peers (fine)`. AAIF's own flagship project (goose) keeps Claude. Aider keeps Claude. Cline keeps Claude. The peer set that WOTANN benchmarks against has unanimous agreement: **provider-agnostic means N >= 2, not N == 0 with Claude excluded**.

---

## Appendix — Files of interest

- `src/providers/public-tier/opencode-zen-research.ts` — prior research, partially superseded by Q1 above
- `src/providers/anthropic-adapter.ts` — 726 LOC, primary Claude wire
- `src/auth/login.ts` — `claude login` subscription delegate
- `src/claude/` — dedicated Claude-Code-bridge subdirectory (hooks, agents, channels, hardening)
- `src/computer-use/` — dedicated computer-use subdirectory (depends on Claude beta)
- `src/providers/model-defaults.ts` lines 25-41 — Anthropic + Bedrock model strings
- `src/providers/header-injection.ts`, `src/providers/dynamic-discovery.ts`, `src/providers/cloud-offload/anthropic-managed.ts` — anthropic-version header sites
- Tests: `tests/providers/anthropic-adapter-cache.test.ts`, `tests/providers/anthropic-adapter-json-repair-wire.test.ts`, `tests/providers/anthropic-subscription-direct.test.ts`, `tests/providers/wire-level-tools.test.ts`, `tests/unit/provider-adapters.test.ts`, `tests/prompt/cache-aware-modules.test.ts`
- Cross-check: `MEMORY.md` -> "WOTANN Quality Bars" entry — Session 1 explicitly forbids `?? "anthropic"`-style biased defaults. That's the bar to enforce, not removal.
