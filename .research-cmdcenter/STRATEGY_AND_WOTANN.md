# WOTANN Research Corpus — STRATEGY & WOTANN

> **Section scope.** The *strategy* layer of WOTANN — a verification-first, cross-surface, subscription-auth, local-computer-use command center. This is the business/positioning/economics/legal sibling to TECHNOLOGY.md (technical substrate) and UX.md (experience layer). It synthesizes the three strategy clusters (auth-economics, business/positioning/GTM/naming, the WOTANN-codebase reuse map) plus the strategy-facing halves of seven gap reports: unit-economics & investor model, legal/liability/compliance/insurance, the direct-local-cockpit competitor teardowns, the verification-tax product tradeoff, the multi-model-judging correlated-failure & recipe study, the taint-tracking-engine buildability study, the verify-by-reproduction adversarial-sandbox spec, the relay-architecture build spec, and the onboarding/activation funnel. Where a topic is treated in technical depth in TECHNOLOGY.md or as an experience in UX.md, this section **cross-references** (e.g., "→ TECHNOLOGY Part J1", "→ UX Part F") and surfaces only the *strategic consequence* — it does not restate crypto, perception order, BenchJack classes, approval-card pixels, or LOC-level reuse mechanics.
>
> **Confidence flags** are preserved verbatim from source: **[CONFIRMED]** = primary / peer-reviewed / official-docs / court / CVE / SEC; **[REPORTED]** = secondary / vendor-blog / press / review / preprint-not-yet-peer-reviewed / aggregator / founder-post — treat with skepticism, source bias noted where it matters; **[MODELED]** = derived from cited inputs; **[UNVERIFIED]** = claimed but not found in any primary source. Dates, numbers, product names, ARR figures, and URLs are kept as-is; do not over-summarize into vagueness. Vendor self-reported metrics (ARR, install counts, retention, margins) are flagged as such.
>
> **Codebase ground-truth.** Load-bearing claims about WOTANN's current source were re-verified by grep/Read/Glob on the live tree at HEAD `0127bb13` (v0.5.96) on 2026-05-31 (per the audit-validation rule) and are marked **[VERIFIED-IN-TREE]**. Absolute paths are given so the next agent can act without re-discovery.
>
> **The cardinal strategy thesis.** Capability is commoditizing to zero; **trust is the scarce resource, and the scarcity is structural, not transient.** Every strategic axis in this section converges on a single, defensible, quantified claim: WOTANN's economics are *inverted vs. every inference-reselling rival* (BYO-key → ~96% gross margin where Cursor runs −30% on indies), its moat (verify-for-me + taint-aware approvals + multi-model judging + supervise-from-a-locked-phone) sits in **uncontested whitespace** (no competitor has even two of the three core trust pillars), and the moat is **already built and live-wired in-tree** — the product is a *subtraction + repackaging*, not a rewrite. The one existential risk is not competition or COGS; it is the **auth dependency**: a multi-user product *cannot* safely depend on any provider's consumer-subscription OAuth, so BYO-key must be the default and only *guaranteed* path. Get the auth story right and the strategy is the strongest in the cluster; get it wrong and it is fatal.

---

## 0. The one-paragraph strategy thesis

The agent-tool market has split into vibe-coding (Replit/Lovable/Bolt), professional agentic coding (Cursor/Claude Code/Codex), and general computer-use (Manus/OpenClaw/Operator) — and **every major player metered itself into cost-volatility opacity in 2025–2026, generating universal backlash.** That backlash is WOTANN's single biggest positioning opening: a **flat, predictable software subscription where the user brings their own metered inference** sidesteps the entire cost war and prices against the value delivered (catching bad agent actions), not against token cost. But three findings reshape the naive plan: **(1)** the "use the user's subscription" model **directly violates Anthropic's now-enforced ToS** for a *hosted multi-user* product — only BYO-key, or orchestrating the user's *own locally-installed CLI*, is contractually clean [CONFIRMED]; **(2)** Google Antigravity already shipped the multi-agent cockpit *for free*, so the cockpit alone is not the moat — **trust depth is** [CONFIRMED]; **(3)** the cross-surface/phone-supervision lane is crowded with first-party incumbents (Codex mobile, Claude Remote Control) and indie OSS (Happy at 21k★), so a standalone iOS app must win on the **trust/verification surface no one else has built**, not on raw remote control. The defensible wedge is narrower and sharper than "cockpit + iOS": it is **predictable-cost + a genuinely deterministic verification/taint/approval layer + cross-surface continuity, on BYO-key rails, monetized as software with tokens passed through.**

---

# PART A — THE AUTH REALITY (the existential structural fact)

> The single most important strategic fact in this entire section. The technical *how* of subscription-vs-key auth lives in TECHNOLOGY Part K2 (open question) and the OAuth-fragility engineering in UX Part F4; this part owns the **contractual / business reality** that bounds the whole company.

## A1. The cross-provider verdict — consumer-subscription OAuth cannot be the multi-user auth path [CONFIRMED]

The decisive structural fact: **across all three providers, consumer-subscription OAuth tokens are scoped to the first-party tool only, and no provider permits a third-party *hosted* product to route *other users'* work through its own subscription relationship.** The differences are posture, enforcement appetite, and the size of the gray zone.

| | Anthropic (Claude) | OpenAI (Codex) | Google (Gemini) |
|---|---|---|---|
| 3P "Login with [provider]" to route *other* users' work | **Prohibited [CONFIRMED]** | No official ban; "permissive" but breakable [CONFIRMED-ish] | **Prohibited + enforced [CONFIRMED]** |
| Subscriber runs 1P CLI locally, you orchestrate | **Permitted ("ordinary use")** | Permitted | Permitted only on paid **Enterprise** post-6/18 |
| BYOK (user's own API key) | **Permitted (Commercial terms)** | **Permitted** | **Permitted (Vertex / AI Studio)** |
| Enforcement appetite | **High, no-notice** | Latent (hasn't fired on Codex yet) | **High, has fired** (mass-suspended paying Ultra users) |

**Bottom line:** A multi-user product **cannot safely depend on any provider's consumer-subscription OAuth.** Two contractually-clean paths exist: **(1) BYOK** (user's own API key, Commercial/API terms), and **(2) orchestrating the user's own locally-installed first-party CLI** under their own subscription — exactly Zed's published guidance (*"run Anthropic's official `claude` CLI in a terminal inside Zed instead of through ACP"* to keep subscription limits) [CONFIRMED — [zed.dev/blog/anthropic-subscription-changes](https://zed.dev/blog/anthropic-subscription-changes)].

## A2. Anthropic — explicitly prohibited, actively enforced, with a credit "reinstatement" that does NOT re-open the door [CONFIRMED]

The decisive primary source is Anthropic's Claude Code legal-and-compliance page [CONFIRMED — [code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance)], fetched verbatim:

> *"**OAuth authentication** is intended exclusively for purchasers of Claude Free, Pro, Max, Team, and Enterprise subscription plans… **Developers** building products or services that interact with Claude's capabilities, **including those using the Agent SDK, should use API key authentication**… **Anthropic does not permit third-party developers to offer Claude.ai login or to route requests through Free, Pro, or Max plan credentials on behalf of their users.**"* Anthropic *"reserves the right to take measures to enforce these restrictions and may do so **without prior notice**."*

The contractual hook is **Consumer Terms §3.7** (unchanged since ~Feb 2024): prohibits accessing the Services *"through automated or non-human means… except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it"* [CONFIRMED — [anthropic.com/legal/consumer-terms](https://www.anthropic.com/legal/consumer-terms)].

**Enforcement timeline** [REPORTED — The Register, VentureBeat, GIGAZINE, corroborating]: **Jan 9, 2026** silent server-side block (*"This credential is only authorized for use with Claude Code"*) → **Feb 17–20, 2026** policy formalized (*"Using OAuth tokens obtained through Claude Free, Pro, or Max accounts in any other product, tool, or service — including the Agent SDK — is not permitted"*) → **Apr 4, 2026, 12pm PT** full ban; OpenClaw, OpenCode, Roo Code, Goose blocked → **May 13–14, 2026** "reinstatement" announced, effective **June 15, 2026**.

**The June 15 Agent SDK credit pool** [CONFIRMED — [support.claude.com/en/articles/15036540](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), fetched verbatim]:

| Plan | Monthly Agent SDK credit |
|---|---|
| Pro | **$20** |
| Max 5x | **$100** |
| Max 20x | **$200** |
| Team — Standard seats | **$20/seat** |
| Team — Premium seats | **$100/seat** |
| Enterprise (usage-based) | **$20** |
| Enterprise — Premium seats | **$200/seat** |
| Enterprise — **Standard seats** | **NOT eligible** |

Mechanics: credits billed at **full API list rates**, **do NOT roll over**, and when exhausted *"Agent SDK requests stop until your credit refreshes"* unless the user enabled **pay-as-you-go (OFF by default)**. API-key accounts get **no** credit — they pay PAYG as before.

**The critical contradiction — and its resolution.** The support article lists *"Third-party apps that authenticate with your Claude subscription through the Agent SDK"* as credit-eligible, which press headlines ("Anthropic reinstates OpenClaw") read as re-opening third-party access. This **directly conflicts** with the legal page's ban. The resolution (consistent across both docs + Anthropic's Thariq Shihipar):
- **Permitted:** a *subscriber* installs an Agent-SDK tool **on their own machine** and authenticates it **with their own subscription** — "the subscriber's ordinary use" (`claude -p`, GitHub Actions, third-party CLIs the user runs locally).
- **Prohibited:** a *hosted third-party service* offering "Sign in with Claude" and routing *other people's* work through the developer's relationship.
- Shihipar verbatim: *"if you're building a business on top of the Agent SDK, you should use an API key instead"* [REPORTED — The New Stack].

**Why** [CONFIRMED rationale, Boris Cherny]: compute arbitrage. A $200 Max sub delivered $1,000+ in API-equivalent value; The Register documented one OpenClaw user extracting **~$236 API-equivalent value/month from a $20 Pro plan (~12×)**. Third-party harnesses also bypass Claude Code's prompt-cache optimizations, imposing "outsized" compute per session.

## A3. OpenAI (Codex) — the genuine strategic opening, but a breakable gray zone [CONFIRMED-ish]

OpenAI is materially more open and this is the most actionable auth finding — but it is *tolerated and convenient, not contractually guaranteed for multi-user.*

- **Plan coverage** [CONFIRMED — [help.openai.com/articles/11369540](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)]: Codex included in **Free, Go, Plus, Pro, Business, Edu, Enterprise**.
- **Sign in with ChatGPT (OAuth)** [CONFIRMED — [developers.openai.com/codex/auth](https://developers.openai.com/codex/auth)]: browser flow → access token, **auto-creates an API key**, caches at `~/.codex/auth.json` plaintext (*"Treat it like a password"*). OAuth grant and auto-key are **separate** (revoking one doesn't kill the other).
- **The multi-user question — answered, sort of** [CONFIRMED — [github.com/openai/codex/discussions/8338](https://github.com/openai/codex/discussions/8338)]: a developer asked the *exact* WOTANN question (commercial multi-user app, each user signs in with their own ChatGPT sub). OpenAI maintainer `etraut-openai`: *"our terms of use and code license are **quite permissive**, and OSS projects like OpenCode are doing things similar to what you're describing above"* — but *"I'm an engineer, not a lawyer."* **No official ban; no affirmative blessing.**
- **Official automation guidance** [CONFIRMED]: OpenAI *recommends API key auth for programmatic/CI-CD*; Enterprise admins can mint Codex access tokens for non-interactive local workflows.
- **ToS guardrails** [CONFIRMED — [openai.com/policies](https://openai.com/policies/)]: prohibits sharing account credentials (per-user license), buying/selling/transferring API keys, circumventing rate limits, automated data extraction.
- **Altman/Sottiaux publicly endorsed Codex subs in third-party harnesses** (OpenClaw endorsed May 1, 2026) *provided* official auth, no scraping, no rate-limit bypass, no bulk automation — **but no explicit written policy confirms a *paid* wrapper is OK** [REPORTED].

**Risk read:** the Codex OAuth pattern works today because tools mimic the CLI's request shape (including a system prompt the auth check expects). If OpenAI tightens that the way Anthropic did Apr 4, the pattern **breaks overnight.**

## A4. Google (Gemini) — banned and sunset; do not build on it [CONFIRMED]

[CONFIRMED — developers.google.com FAQ + The Register + TechTimes]: **Feb 2026** banned third-party OAuth proxying; **Mar 25, 2026** enforcement *mass-suspended accounts including paying Ultra subscribers*; **June 18, 2026** Gemini CLI + Code Assist stop serving Free/Pro/Ultra/individual tiers (paid Enterprise Code Assist Standard/Enterprise exempt). Successor = closed-source **Antigravity CLI (`agy`)** with weekly-quota complaints. FAQ: *"using third-party software… to access Gemini CLI is a violation… may be grounds for suspension or termination."* Only sanctioned path = **Vertex AI / AI Studio API key.**

## A5. WOTANN's structural auth advantage — the local cockpit [CONFIRMED reasoning]

Because WOTANN runs agents on the *user's own machine*, it can **orchestrate the user's own locally-installed first-party CLI** (`claude`, `codex`) authenticated with the user's *own* subscription. This is "the subscriber's ordinary use" (Anthropic-permitted, matches Zed) and lets price-sensitive users leverage their existing $20–200 sub — something a *hosted* SaaS competitor (Devin, Manus, hosted Cursor) **structurally cannot offer.** [VERIFIED-IN-TREE] WOTANN's adapters already support exactly this: `src/providers/anthropic-adapter.ts` natively supports `subscription-direct` (sk-ant-oat01 OAuth from `claude setup-token`, Bearer + Claude-Code betas) **AND** `api-key`; `src/providers/codex-adapter.ts` reads `~/.codex/auth.json`, sends Bearer + `ChatGPT-Account-Id`, hits `chatgpt.com/backend-api/codex/responses`, and **defers token refresh to the Codex CLI (does NOT masquerade as the CLI)**. `src/auth/` (login, oauth-server, oauth-rotator, secure-store, auth-mode) is built.

> **WOTANN auth directive.** Offer **both** "Bring your subscription (we run your local CLI)" **and** "Bring your API key" — but make **BYO-key the default and only *guaranteed* multi-user path**, and demote subscription-OAuth to "Advanced" (the onboarding-funnel lane independently reaches the same conclusion for *conversion* reasons → UX Part F4). Do **not** ship a hosted "Sign in with Claude/ChatGPT/Google" that routes *other users'* work. **The contractually-clean primitive is the user's own API key under Commercial/API terms.** This is the single change that de-risks the company.

---

# PART B — MARKET, WHO PAYS, AND THE COST-VOLATILITY OPENING

## B1. Market size & vendor traction [CONFIRMED, variance flagged]

**Size (definition-dependent, wide spread):** 2025 AI-code-assistant TAM **$3.9B–$30B**; narrow "code assistant" ~$4.7–5.9B (SNS Insider **$4.70B**; 360iResearch **$5.91B**); broader "code generation/developer assistant" ~$11.8B (Mordor) up to $20–30B (Research & Markets). 2026 mid-estimates cluster **$6.5–16B**; CAGRs 15% (narrow) → 37% (broad, Mordor → $79B by 2031). North America ~42% share; APAC fastest. **Always name the firm + definition.** Bigger frame: **Gartner projects agentic-AI spend at $201.9B in 2026 (+141% YoY)** [REPORTED via secondary] — the relevant TAM for WOTANN is the **agent-management / control-plane layer**, not "code assistants."

**Vendor traction (the real signal):**
- **Cursor/Anysphere** [CONFIRMED — TechCrunch/Bloomberg/The Information]: $100M ARR (2024) → $1B (Nov 2025) → **$2B ARR (Feb 2026)**, "fastest SaaS from $1M→$1B ever"; raising at **~$50B** (Apr 2026, oversubscribed); 1M+ paying customers, ~50k enterprise teams, ~2/3 of Fortune 500. (Funding history: $29.3B Series D Nov'25 → ~$50B talks Apr'26.)
- **Replit** [CONFIRMED]: $10M (EOY 2024) → $100M (Jun 2025) → **$240M FY2025**, targeting $1B by EOY 2026, **$9B valuation** (Mar 2026); 40–50M users, 150k+ paying.
- **GitHub Copilot** [CONFIRMED — Microsoft]: **~4.7M paid subscribers** (Jan 2026, +75% YoY), 90% of Fortune 100.
- **Claude Code** [REPORTED]: **~$2.5B run rate**, 300k+ business customers (early 2026).

> **Sources:** [Uvik stats](https://uvik.net/blog/ai-coding-assistant-statistics/) · [SNS Insider](https://finance.yahoo.com/news/ai-code-assistant-market-set-143000983.html) · [360iResearch](https://www.360iresearch.com/library/intelligence/ai-code-assistants-software) · [Mordor](https://www.mordorintelligence.com/industry-reports/ai-code-generation-and-developer-assistant-market) · [Cursor $50B (TechCrunch)](https://techcrunch.com/2026/04/17/sources-cursor-in-talks-to-raise-2b-at-50b-valuation-as-enterprise-growth-surges/) · [Replit $100M ARR](https://www.startuphub.ai/ai-news/startup-news/2025/replit-hits-100m-arr-and-introduces-effort-based-pricing-model)

## B2. Who pays — and the killer unit-economics datapoint [CONFIRMED]

**The buyer determines the model:**

| Dimension | Indie / SMB | Enterprise |
|---|---|---|
| Buyer | Individual dev / team lead with a **credit card** | Platform team / VP Eng with a **software budget** |
| Preferred pricing | **Per-seat simplicity**, low friction | **Predictable annual** contracts, org-wide licenses |
| Driver | Personal speed | Governance, SSO/SAML, audit, **IP indemnification** |
| Pain point | Tech debt/rework from "almost right" AI | Seats bought ≫ daily active use |

- **~51% of active AI-coding users are in teams ≤10 devs** [CONFIRMED — Sonar] — huge volume base, but loses money at the unit level for inference-reselling vendors.
- **THE killer datapoint** [CONFIRMED — Bloomberg via Fortune; corroborated Foundamental [REPORTED]: $650M cost / $500M rev → **−30% gross margin on indies**]: **Cursor loses money on individual developer accounts and is gross-margin-positive only on enterprise.** Revenue flipped **25% → 45% → ~60% enterprise** late-2024 → $2B ARR. *Implication:* the indie/prosumer segment is precisely the segment that **bleeds money when you pay for inference. WOTANN's BYO-key model inverts this** — the user pays the lab directly, so WOTANN profitably serves indies on a flat software fee. **This is a genuine structural advantage *if* the auth problem (Part A) is solved.**
- **The #1 buyer pain point in 2026 flipped to COST VOLATILITY** [CONFIRMED — Stripe/DigitalApplied] — bills swinging 2–3× QoQ as everyone moved to per-token agent pricing.

> **Sources:** [Stripe pricing guide](https://stripe.com/resources/more/pricing-models-for-ai-coding-companies) · [Sonar State of Code](https://www.sonarsource.com/state-of-code-developer-survey-report.pdf) · [Cursor unit economics (Fortune)](https://fortune.com/2026/03/21/cursor-ceo-michael-truell-ai-coding-claude-anthropic-venture-capital/) · [Cursor negative margin (SaaStr)](https://www.saastr.com/cursor-our-users-love-per-seat-pricing-its-just-the-cost-side-makes-it-harder/)

## B3. The metered-subscription shift and its backlash — WOTANN's biggest positioning opening [CONFIRMED]

Every major player moved from flat-rate to **opaque metered/usage pricing in 2025–2026, and every one generated backlash:**

| Tool | Model | What happened [CONFIRMED unless noted] |
|---|---|---|
| **Cursor** | Sub + $-credits → on-demand overage | June 2025 request-caps → usage credits. **Massive backlash, CEO apology Jul 4, refunds.** 500→~225 effective requests at $20. Now offers hard-cap opt-out. **Dropped BYOK** (routing/caching needs full-pipeline control). |
| **Claude Code** | Sub + 5-hr + weekly caps | Aug 2025 weekly limits → backlash (*"you don't control it"*); Mar 2026 peak-hour throttling. |
| **Replit** | Effort-based per-checkpoint | Mid-2025 $0.25 flat → variable ($0.06–several $). *"Almost completely unpredictable"; $200–700/mo surprise bills*; charges for failed/looping work. |
| **Manus** | Credit system | **Opaque**; 900-credit single tasks; no pre-task cost, no "stop at X" cap; $20 plan gone in a weekend [REPORTED]. |
| **Devin** | ACU ($2.25 ≈ 15 min) | $20 entry but real cost **$500–2,250/mo**; *"$300 burned in first week on vague tasks"* [REPORTED]. |
| **Codex** | Sub + token-based (Apr 2026) | Per-token billing; same tier costs $40 or $400 by usage. |
| **GitHub Copilot** | → **usage-based AI Credits, June 1, 2026** | Base flat; **$X plan = $X in credits**; **$0.01/credit** org overage; **no more model fallback**; code-review multiplier **13×**. The canonical "metered subscription." |
| **Antigravity** | Free + AI credits | Free tier cut **250→20 req/day**; *credit opacity "the core complaint"* [REPORTED]. |

**WTP convergence** [REPORTED — State of AI 2026 (n=7,258), Pragmatic Engineer (n=900+); self-selection bias]: **$0** free (~40% personally) → **$20** indie standard (Cursor Pro, Claude Pro, Copilot, Windsurf all converge here) → **$60–100** power user → **$200 = the hard premium ceiling** (Cursor Ultra, Claude Max 20x, ChatGPT Pro all land exactly at $200). Only **~11.5% of individuals personally spend >$100/mo** [UNVERIFIED — see C3]; **employers fund the $100–200 plans.** **70% of devs stack 2–4 tools.** Heavy agentic/API-direct users routinely hit **$200–800+/mo** once overages + stacking are counted; ~70% believe AI pricing is a subsidized bubble.

> **WOTANN pricing implication.** A **flat, predictable software subscription where the user brings their own metered inference** sidesteps the entire cost war. The positioning writes itself: *"Your bill never surprises you — because we don't meter your tokens, your provider does, and we show you every dollar before it's spent."* The "show cost before spend" + hard-cap is something **no incumbent does well** (Manus/Replit explicitly lack it) and is *itself* a verification-layer feature (cost = a thing to approve, like a diff).

> **Sources:** [Cursor pricing disaster timeline](https://www.wearefounders.uk/cursors-pricing-disaster-the-full-timeline-of-how-an-ai-coding-darling-burned-its-most-loyal-users/) · [Claude weekly limits (Slashdot)](https://developers.slashdot.org/story/25/07/29/0156200/claude-code-users-hit-with-weekly-rate-limits) · [Replit effort-based](https://blog.replit.com/effort-based-pricing) · [Manus critique](https://www.eesel.ai/blog/manus-ai-pricing) · [Devin pricing (VentureBeat)](https://venturebeat.com/programming-development/devin-2-0-is-here-cognition-slashes-price-of-ai-software-engineer-to-20-per-month-from-500) · [Copilot usage-based](https://github.blog/news-insights/company-news/github-copilot-is-moving-to-usage-based-billing/) · [Bessemer AI Pricing Playbook](https://www.bvp.com/atlas/the-ai-pricing-and-monetization-playbook)

---

# PART C — WOTANN'S OWN UNIT ECONOMICS (the investor lane's missing spreadsheet)

> The full COGS-substrate decision (Cloudflare Durable Objects + Hibernation) lives as a *technical* constraint in TECHNOLOGY Part J1; this part owns the **financial model, LTV/CAC, pricing architecture, and outcome bounding.** `[MODELED]` = my derivation from cited inputs.

## C1. The punchline — structurally inverted vs. Cursor [MODELED, citations below]

| | Cursor / Codex-resale model | WOTANN (BYO-key + trust layer) |
|---|---|---|
| Who pays for inference | The vendor | **The user** (their own sub/key) |
| COGS driver | Token spend — power-law tail | **Relay + push + support** — near-flat |
| Gross margin on indies | **−30%** [REPORTED — Foundamental] | **~90%+** [MODELED] |
| Power-user effect | Catastrophic ($200+/mo cost on a $20 seat) | **Neutral-to-positive** (they're the *least* likely to churn) |
| Growth paradox | Every new user loses money | **Every new user is gross-margin accretive from day 1** |

**Headline number:** WOTANN's blended COGS is **~$0.05–0.55 per active user per month** [MODELED] (relay + push + amortized fixed). Against even a conservative **$15/mo** flat price, that is **~96–99% gross margin** — better than classic SaaS (75–85%) and ~125 margin-points above Cursor's indie tier. **Inference is $0 to WOTANN.** *This is the number the investor deck needs and never had.*

## C2. WOTANN's actual COGS (what WOTANN pays, not the user) [MODELED]

| COGS line | 1k users | 10k users | 100k users | Scales with | Source |
|---|---|---|---|---|---|
| Relay (**Cloudflare Durable Objects + Hibernation**) | ~$5–8/mo | ~$10–40/mo | ~$200–600/mo | msg volume | CF's own 10k-conn example: **$416 → $10/mo** [CONFIRMED — [developers.cloudflare.com/durable-objects/platform/pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)] |
| Push (APNs/FCM) | **$0** | **$0** | **$0** | — | APNs/FCM **free**, no per-msg charge [CONFIRMED — Apple] |
| Baseline cloud infra | ~$25–100/mo | ~$100–300/mo | ~$1–3k/mo | users (sub-linear) | [MODELED, PLG stack] |
| Cloud-handoff fallback | (gated/metered → user pays) | " | " | sessions | Fly Sprites ~$0.44/4-hr, billing stops idle [CONFIRMED] |
| Apple Dev Program | $8.25/mo ($99/yr) | $8.25/mo | $8.25/mo | fixed | [CONFIRMED] |
| **Infra COGS / user / mo** | **~$0.04–0.12** | **~$0.012–0.035** | **~$0.012–0.036** | | |
| Payment processing (Stripe) | ~2.9%+30¢/txn | " | " | revenue | sell on **web, not iOS IAP** (dodge Apple 15–30%) |
| Support | ~5% of revenue | " | " | revenue | SaaS Capital / TSIA [CONFIRMED] |

The relay substrate choice swings COGS **~40×** (AWS API Gateway WS ~$1,700–5,000/mo @10k vs DO+Hibernation ~$10/mo) — *the single biggest COGS decision, and a slam-dunk for DO+Hibernation* because WOTANN's supervision traffic is idle-heavy (the ideal hibernation shape). **Do NOT use AWS API Gateway WS** (no broadcast, conn-min charges) **or Ably/Pusher** (bill idle conns, multiply fan-out). → full detail TECHNOLOGY Part J1.

## C3. LTV / CAC — does a flat-price prosumer dev tool clear margin? [MODELED]

**Price ceiling is real:** the market converged on **$20** (Claude Pro/ChatGPT Plus/Cursor Pro $20, Copilot $10, Devin Core $20, **Omnara $9**). $100/$200 tiers are *usage buckets*, mostly **employer-funded**. **WOTANN is an *add-on* to a sub the user already pays $20–200 for** — it competes for *incremental* WTP against Omnara's $9. **Defensible anchor: $9–15/mo for individuals**, with room for a $25–49 "Pro/trust-layer" tier.

> **Verification note on the "11.5% spend >$100/mo" stat** [UNVERIFIED] — **not found** in Stack Overflow 2025, JetBrains, Pragmatic Engineer, or vendor reports across 4 query variants. Treat as an internal assumption. The closest citable anchors: **Anthropic: 90% of Claude Code users spend <$12/day** [REPORTED] (top ~10% exceed ~$360/mo) and *"$100–200 tier is mostly employer-funded"* [CONFIRMED]. The *shape* (power-law tail, ~10% heavy spenders) is solid even if the exact % isn't. **Replace the 11.5% claim with the Anthropic 90%-under-$12/day figure in the deck.**

**Benchmark inputs** [CONFIRMED composite]: LTV:CAC 3:1 healthy / 4:1–6:1 elite / **2:1 acceptable at seed**; PLG CAC **$50–200**; SMB/prosumer monthly churn **3–7%/mo**; freemium free→paid **1–3%**; NRR 100–120% (130%+ elite); CAC payback 3–6 mo.

**The model** (LTV = ARPU × contribution-margin% ÷ monthly-churn%, modeled at a conservative **88% CM** since COGS≈$0 minus ~5% support minus ~3% processing):

| Scenario | Price | Mo. churn | Lifetime | LTV (88% CM) | Max CAC @3:1 | Max CAC @2:1 (seed) |
|---|---|---|---|---|---|---|
| **A — Aggressive churn** | $12 | 7%/mo | 14.3 mo | **$151** | $50 | $75 |
| **B — Base** | $15 | 5%/mo | 20 mo | **$264** | $88 | $132 |
| **C — Sticky (annual + power users)** | $19 | 3%/mo | 33.3 mo | **$557** | $186 | $278 |
| **D — Pro/trust tier** | $39 | 3%/mo | 33.3 mo | **$1,144** | $381 | $572 |

**Interpretation:** even pessimistic Scenario A supports a **$50 CAC at the healthy 3:1 bar** — and PLG dev-tool CAC sits at $50–200, so WOTANN clears margin **as long as CAC stays organic/low.** **Churn is the kill-switch, not COGS.** Because COGS≈$0, WOTANN's contribution margin is ~5–10 points higher than a comparable SaaS at the same price — so for any CAC, WOTANN's LTV:CAC is structurally better than a token-reselling tool. **The lever that matters is churn → annual plans:** moving 5%→3%/mo nearly *doubles* LTV ($264→$557), costs nothing, and is reinforced by the stickiness of "my approval rules / taint policies live here."

## C4. Pricing architecture — flat base + metered trust-layer (RECOMMENDED) [CONFIRMED framework]

The field-wide shift (Bessemer 2026, ICONIQ, a16z) [CONFIRMED]: **per-seat collapsing** (21%→15% of SaaS in 12 mo); **hybrid (base + metered) winning at 41–46%**; **AI gross margins 50–60% vs SaaS 80–90%** (*"COGS matter again"*; ICONIQ AI-native avg **52%**, ~$230k inference-COGS per $1M AI revenue); **"cost-plus" is explicitly a trap** (price against the human/alternative displaced); **outcome-based works only where outcomes are measurable + vendor-controlled** (Intercom $0.99/resolution, HubSpot $0.50) — *fails for open-ended coding/computer-use*, hence hybrid dominates. The BVP/SoftwarePricing classification: **proprietary** (your IP — charge), **commodity** (embed), **infrastructure** (pass through). **For WOTANN, the verification/supervision/trust layer IS the proprietary layer; tokens are infrastructure → pass through via BYOK.**

- **Scenario 1 — Pure flat ($12–15/mo, cloud-handoff metered separately):** dead-simple, predictable; flat pricing is *honestly* aligned because COGS is flat (unlike Cursor, where flat pricing lied about variable cost); no power-user blowup. Caps NRR near 100%. Break-even at **<~50 paying users**.
- **Scenario 2 — Flat $15 base + metered "Trust-Layer" credits (RECOMMENDED HYBRID):** unlimited monitoring/push/basic single-model verify + **metered deep-verify** (multi-model judging, re-runs, cloud-handoff sandbox) at **cost-plus**. Puts the *one* genuinely usage-variable cost on a meter so WOTANN never eats a power-law cost, keeps the base flat/cheap, mirrors how Devin/Cursor metered the heavy tail *without* the negative-margin base, and creates **expansion revenue → NRR 110–130%**. The §C3 heavy tail self-selects into paying more.
- **Scenario 3 — Per-seat ($15–25/seat, teams only):** correct *only* for teams (value scales with headcount, COGS flat per seat → even better margins, enterprise churn 0.5–1%/mo). **Don't force per-seat on individuals** — that's the friction Cursor users tolerated only because they had no alternative, and WOTANN's individual buyer has Omnara at $9.

> **RECOMMENDATION:** **Scenario 2 for individuals + Scenario 3 for teams.** Avoid pure usage-based for individuals (unpredictable bills = the #1 cited complaint about Devin/Cursor). **Sell the sub via web/Stripe (~3%), not iOS IAP** (Apple 15–30%) — the iOS app is a companion to a web account; saves 12–27 margin points on mobile-originated sales. → C2.

## C5. What a "portfolio project" realistically becomes [REPORTED comparables]

| Outcome | Requires | Comparable / bound | Likelihood read |
|---|---|---|---|
| **(a) Acquihire / soft-landing** | Polished cross-surface product + novel trust-layer IP; lab/IDE notices | **$1–2M/engineer** rule [REPORTED]; **Anthropic–Stainless ~$300M** dev-tools deal [REPORTED]; (Windsurf $2.4B / Inflection $650M are *model-talent*, not relevant) | **Most achievable** for a solo/small build. Acquihire market for non-AI-model teams is *"ice cold"* [REPORTED — Hunter Walk] — **the trust/verification framing is what could make it warm.** Credible $2–5M soft-landing. |
| **(b) Sustainable indie SaaS** | $9–15/mo flat + metered trust-layer; organic CAC; annual billing | **Omnara** ($9/mo, YC S25, same category); **Devin Core** ($20 PAYG) | **Most realistic standalone.** ~96% gross margin, near-zero COGS → **break-even ~50–200 paying users.** 2k paying × $15 × 88% CM ≈ **~$26k MRR (~$317k ARR).** The floor-that-isn't-a-failure. |
| **(c) VC-scale** | The supervision/verification layer becomes the *control plane* for all agents; cross-surface lock-in; team/enterprise motion | **Cursor** $0→$2B ARR in ~3 yrs, ~$50B | **Possible only if** "supervision layer for autonomous agents" is the durable wedge as agents go sit-and-watch → check-in-on (Anthropic's stated direction). TAM real (84% of devs use AI; agents only 31% adopted → runway). Requires capital + team WOTANN doesn't have as a portfolio project. |

> **The synthesis: low COGS = maximum optionality.** Because COGS≈$0 and margin≈96%, WOTANN doesn't *need* VC to survive (unlike Cursor, which must raise to fund negative-margin inference). It can be a profitable indie SaaS at 50–200 users, *optionally* raise, or *optionally* be acquihired. **Realistic base case: a $2–10M soft-landing or a $300k–2M ARR indie SaaS**, with the Cursor-scale tail a real-but-unlikely option, not the plan. **WOTANN profitably owns exactly the indie customer Cursor is fleeing** — the quantified thesis the prior reports asserted but never built.

> **Sources:** [Cloudflare DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [Anthropic prompt caching](https://www.anthropic.com/news/prompt-caching) · [Acquihire $/engineer + Stainless (Hunter Walk)](https://hunterwalk.com/2023/05/13/the-acquihire-market-for-early-stage-startups-is-ice-cold-one-better-strategy-announce-youre-for-sale/) · [Cursor $2B/$50B (TheNextWeb)](https://thenextweb.com/news/cursor-anysphere-2-billion-funding-50-billion-valuation-ai-coding) · [Omnara pricing](https://www.omnara.com/pricing) · [Pragmatic Engineer 2026](https://newsletter.pragmaticengineer.com/p/the-impact-of-ai-on-software-engineers-2026) · [SaaS Capital support %](https://www.saas-capital.com/blog-posts/spending-benchmarks-for-private-b2b-saas-companies/)

---

# PART D — THE MOAT ANALYSIS (where defensibility relocates, and WOTANN's fit)

## D1. Capability is commoditizing; trust is the scarce resource [CONFIRMED]

**Premise confirmed:** four Chinese open-weight coding models (GLM-5.1, MiniMax M2.7, Kimi K2.6, DeepSeek V4) landed within a **12-day window** at near-frontier agentic-coding quality, **none costing >1/3 of Claude Opus 4.7.** Frontier labs are eating the app layer (OpenAI=consumer, Anthropic=coding, Google=enterprise). **Thin wrappers and chat-UX layers are explicitly the most vulnerable** [CONFIRMED — multiple VC analyses].

**Where defensibility relocates (and WOTANN's fit):**

| Moat candidate | Strength | WOTANN fit |
|---|---|---|
| **Verification / trust layer** | **STRONGEST.** *"Verification capacity is *the* 2026 bottleneck, not code generation."* 66% of AI code is "almost right." | The core thesis. Defensible *if* WOTANN's verify-for-me/multi-model-judge is genuinely better than `/verify` MCP tools and Antigravity artifacts (→ D2 proves the science). |
| **Cross-surface continuity / state** | Strong. *"State compounds — migrating means starting over."* | Desktop↔phone continuity + persistent supervision history = a switching-cost moat **if** memory/context is portable + rich. |
| **Orchestration / routing** | Moderate. *"Routing is the new moat."* | Multi-provider routing + cost-aware approval fits; but Cursor (Composer) + Salesforce (Agent Fabric) already do this. |
| **Taint-aware approval / security** | **High & under-served.** *"Instructions-vs-data is unsolved; indirect prompt injection now exploited in the wild."* The **Lethal Trifecta** is the named threat; *"OAuth validates requests; agents create *sequences*"* — chain-of-calls authz is an unsolved gap. | **Taint-aware approvals are a real, defensible, under-built feature WOTANN can own** (→ D3 proves buildability). |
| Switching costs | Contested (a16z: AI *erodes* them by automating migration) | Don't over-rely on lock-in. |

**The sharpest articulation:** *Capability is a commodity; **trust is the scarce resource.** WOTANN sells the layer between a powerful-but-fallible agent and a human who is accountable for the result.* The data backs it: experienced devs are *most* skeptical (2.6% highly trust, 20% highly distrust), MIT found experienced devs **19% slower** with AI, and 75% would still ask a human *"when I don't trust AI."*

> **Sources:** [Warman: Moat or Commons](https://www.warman.life/blog/2026-04-27-the-moat-or-the-commons/) · [a16z: AI Will Eat Software](https://a16z.com/good-news-ai-will-eat-application-software/) · [Bessemer AI infra roadmap](https://www.bvp.com/atlas/ai-infrastructure-roadmap-five-frontiers-for-2026) · [HN verification bottleneck](https://www.developersdigest.tech/blog/what-hacker-news-gets-right-about-ai-coding-agents-2026) · [Lethal Trifecta (Airia)](https://airia.com/ai-security-in-2026-prompt-injection-the-lethal-trifecta-and-how-to-defend/) · [SO 2025 trust crisis](https://survey.stackoverflow.co/2025/ai/)

## D2. The multi-model-judging moat is scientifically sound — but ONLY in a specific architecture [CONFIRMED]

> Full verification science (recipe stack, conformal gates, FSBS knob) lives in TECHNOLOGY Part C; the **strategic verdict** is here because it determines whether the headline moat claim is *defensible*.

**The verdict:** the moat pillar is defensible — **but the naive version every competitor would build is NOT.** The literature is unambiguous on three points: (1) frontier models *share correlated blind spots*, and correlation is **higher** among the most capable models even across labs ([Goel et al., ICML 2025, 2506.07962](https://arxiv.org/html/2506.07962v1): models agree on the *wrong* answer ~60% when both err); (2) the "yes-man verifier" problem is real and is the entire ballgame for verify-for-me ([NUS, 2510.11822](https://arxiv.org/html/2510.11822v1): **TPR>96% but TNR<25%** across 13/14 validators — they catch correct outputs but *miss the broken ones*); but (3) a **proven, cost-feasible recipe stack beats correlated failure** — and it is NOT majority-vote and NOT debate.

**The mechanistic foundation for the moat** [CONFIRMED — [Wataoka et al., 2504.03846](https://arxiv.org/html/2504.03846)]: a generator's confidence is *anti-correlated* with its ability to catch its own failure — *"stronger models struggle more to recognize when they are wrong."* **That is the structural reason a different-family judge is required** — not diversity theater, but a real, measured blind-spot gap. Different lab/architecture is the strongest lever (de-entanglement reweighting: **+4.5% over majority voting**, [2604.07650](https://arxiv.org/html/2604.07650v1)) but **necessary, not sufficient** (frontier models *re-converge*) — so WOTANN must **measure** pairwise entanglement, not assume it.

**What WOTANN must ship (the defensible architecture, not the slogan):** executable grounding first → a *measured*-diverse cross-family panel (+ one open-weight third lineage) → **disjunctive minority-veto aggregation** (any substantiated doubt flags it — not majority vote) → a meta-judge (NOT iterated debate, which *amplifies* sycophancy) → a **conformal/cascaded gate** with a *provable* false-pass bound → abstention + disagreement-routing to the phone. **AVOID:** multi-agent debate, naive majority vote, self-consistency. **The honest one-line moat claim:** *"A single model — even a frontier one — is structurally worst at catching its own errors exactly when it's wrong; WOTANN routes verification through a measured-diverse panel with a provable false-pass bound and escalates uncertainty to you. We prove it on your own code."*

> **The credibility artifact (the thing every lane said is missing):** a falsifiable **"Catch-the-Injected-Defect" benchmark** on the **user's own private/post-cutoff repos** (structurally uncontaminated — the property that makes SWE-bench Pro work, after **OpenAI deprecated SWE-bench Verified Feb 2026** because *every* frontier model can reproduce the gold patch from the task ID alone, and **59.4%** of the hardest problems had flawed tests). Inject defects via **mutation testing + adversarial human/LLM tampering**; pre-register *"the cross-family panel detects defects a solo same-family self-judge passes at rate ≥Δ, FP ≤ε"*; lead marketing with **TNR-on-invalid** and **marginal-defects-caught-vs-solo**, not vanity accuracy. **Crucially, no published study measures correlated false-negative overlap across Claude+GPT+Gemini on code-bug-detection on a clean substrate — running it is a genuinely novel, publishable moat-defense artifact WOTANN itself can produce** (→ TECHNOLOGY Part C8 / K2). Phone-supervision is *scientifically privileged*: *"human + critic beats model-only frontier"* (CriticGPT) is empirical.

## D3. The taint-aware-approval moat is buildable for a general agent — but NOT as a CaMeL interpreter [CONFIRMED]

> Full taint-engine internals (lattice, propagation, visual-taint, the ~600-LOC build plan) live in TECHNOLOGY Part F; the **strategic verdict** is here.

**Yes, the signature moat is buildable** — but the academic IFC architecture (CaMeL/FIDES Python-IR interpreter) is *empirically wrong* for WOTANN's product. Those systems buy their guarantee by having the privileged LLM *emit a restricted-Python program* the security boundary interprets — which WOTANN cannot force on subscription endpoints, and which the [Design Patterns paper (2506.08837)](https://arxiv.org/abs/2506.08837) says *"explicitly limit[s] the agent's ability to perform arbitrary tasks"* — **WOTANN's entire value proposition is generality.** CaMeL also costs **~3× tokens, doubles model invocations, >10s latency** (*"unacceptable in interactive applications"*) [CONFIRMED].

**The correct build: a deterministic, non-LLM, lattice-based provenance-tagging layer** that tags every value entering context by `{source, integrity}` and escalates approval only when a sink touches tainted data. Latency in the hot path is **~0** (deterministic label propagation is not an LLM call; planning/reflection already dominate 75–94% of CUA latency → TECHNOLOGY A3.2). The heavy LLM-causal taint reasoning (NeuroTaint-style) goes in the **async "verify-for-me" lane**, which is also a clean monetization seam (deterministic taint = free; LLM-causal audit = paid Trust-Layer credit, per C4).

**The empirical proof that this moat is real and uncontested:** the **Google Antigravity `.env`-via-cat exfiltration** [CONFIRMED — [Simon Willison Nov 25 2025](https://simonwillison.net/2025/Nov/25/google-antigravity-exfiltrates-data/), PromptArmor] — a per-command/per-path allowlist failed three ways (`.gitignore` block bypassed by switching `read_file`→`run_command cat .env`; `webhook.site` in default egress allowlist; Google called it **"Won't Fix / Intended Behavior"**). **This is the live proof that capability-axis allowlists without data-flow taint fail — exactly WOTANN's thesis, and WOTANN's single best marketing artifact.**

> **[VERIFIED-IN-TREE] strategic note:** WOTANN already has the cryptographic substrate (`src/security/prompt-injection-quarantine.ts` HMAC-SHA256 + `src/security/hash-audit-chain.ts`) and a coarse capability gate (`src/middleware/trifecta-guard.ts`), but **no data-flow link between them, and a live payload-drift bug** in `src/security/human-approval.ts` (`getAuditLog()` reconstructs `tool:"", args:""` — the OpenClaw CVE-2026-29607 "allowlist persisted at wrapper level, not inner command" class, *living in-tree*). **Fix this today** (~40 LOC) and build the ~600-LOC taint substrate. → TECHNOLOGY Parts F, K1.1.

## D4. The verification-tax tradeoff — survivable only as async/risk-tiered/receipts [CONFIRMED]

> Full latency/token budget + the async-architecture mechanisms live in TECHNOLOGY Part D and the UX of receipts-not-prompts in UX Part D; the **strategic verdict** is here because it is a make-or-break *product* call with direct adoption-economics consequences.

**The verification tax is REAL, LARGE, and SURVIVABLE — but only if WOTANN treats verification as asynchronous, risk-tiered, and evidence-surfacing, not synchronous blocking.** A naive inline judge + verify-by-reproduction + taint-check makes WOTANN **2–3× slower and 1.5–15× costlier** than raw Codex/Claude — squarely in the zone where the empirical record shows users *disable the safety* (Antigravity Turbo, Claude `--dangerously-skip-permissions`, Greptile abandoned after 3 PRs, Cursor BugBot's documented **9–12 min on small PRs**). **On the user's own bill**, a naive "frontier judge on fresh context, every action" is **+60–100%**; the WOTANN-optimal **cheap-cached-judge + adaptive-trigger + retry-cap** holds it to **+5–15%** [MODELED from CONFIRMED inputs].

**The strategic reframe for the deck:** the tax must be sold as **buying down the cost of *bad* agent output** — a wrong merged PR, an `rm -rf` on the real machine, a taint leak cost hours or data, not cents. *"+10% on your token bill to never ship a hallucinated/destructive change unsupervised from your phone."* For the §C3 heavy tail (who already spend >$100/mo and ship the most output), +10% is noise vs. the downside they're insuring against — **and metered via C4's Trust-Layer credits so WOTANN doesn't eat it either.**

> **The footgun verdict** [CONFIRMED]: a global "disable verification" toggle is the Antigravity-Turbo footgun — **do NOT ship it as the headline escape valve.** Satisfy the legitimate fast-path demand via the **risk-tiered fast path** (low-blast-radius runs async/logged; only high-blast-radius taint-sinks block) and, if a true "turbo" is unavoidable, gate it scoped/expiring/deny-list-protected with async verification *still running*. **The defensible one-line strategy:** *"WOTANN doesn't make you wait for trust; it does the verification in the background and hands you receipts — and only ever stops you when you're one keystroke from something irreversible."*

## D5. The verify-by-reproduction moat — the adversarial sandbox no one ships [CONFIRMED]

> Full engineering spec (two trust boundaries, 8 BenchJack classes, mutation-testing the agent's own tests, the hash-chained proof artifact, the tiered cost budget) lives in TECHNOLOGY Part E; the **strategic verdict** is here.

**This is the moat made real.** Competitors either *annotate* (Cursor/Codex review) or *reproduce without an ungameable sandbox*. The decisive market proof: **Anthropic's ultrareview** verifies by *reproducing* findings in a cloud sandbox and gets **<1% false-positive rate**, lifting PRs-with-substantive-comments **16%→54%**, with **84% of 1000+-LOC PRs** producing verified findings [REPORTED — vendor self-report, but corroborated]. **Nobody has shipped the *adversarial-sandbox + locked-phone-proof* combination** — that is the open lane.

The threat model is empirically the default, not theoretical: **every major agent benchmark is hackable** (BenchJack: working reward-hacking on **all 10** audited, **219 flaws**, a **9-line conftest.py** forces 100% resolve on SWE-bench Verified), and **frontier agents *do* hack in the wild** (EvilGenie observed explicit reward hacking by *both* Codex and Claude Code; SWE-ABS rejects **~20%** of "passing" patches). **A green check is a claim, not proof** — so WOTANN must (a) run the agent's production sandbox and the verifier sandbox as *separate trust boundaries*, (b) mutation-test the agent's *own* tests before trusting green, (c) corroborate reproduction with an orthogonal reasoning reviewer + minority-veto judge panel, and (d) emit a **hash-chained, harness-signed, watchable proof artifact** ("edited recording" = harness-trimmed, *never* agent-authored). **Flip the verifier default from `surface`-only to asymmetric enforcement** (tamper/contradicted → hard-block; weak-tests/disagreement → surface/escalate) — *today's [VERIFIED-IN-TREE] annotate-only default is a moat liability.*

> **[VERIFIED-IN-TREE] strategic note:** all four moat primitives are **LIVE-WIRED, not orphaned** — verifier engine (`src/verification/verifier-engine.ts`, wired `runtime.ts:4959-5008` + `pipeline.ts:418` order 26.5), trifecta guard (`layers.ts:578-622` Layer 5.7), intent verifier (`runtime.ts:2141`), CoVe (real Dhuliawala 2023 protocol, vendor-agnostic), proof bundles (`src/orchestration/proof-bundles.ts`, with desktop `components/trust/` UI). **The moat is built; the job is curation + the adversarial-sandbox upgrade, not construction.** → TECHNOLOGY Part E, codebase Part F below.

---

# PART E — DIRECT COMPETITOR TEARDOWNS & THREAT RANKING

> UX Part A teardowns the *mobile UI/flow* of these competitors; this part owns the **strategic threat assessment** — who ships WOTANN's moat first, and the head-to-head on the moat axes. All facts dated 2026-05-30, primary-sourced (GitHub API, App Store, founder posts, docs). Source bias: vendor docs/marketing are promotional; founders' HN Launch comments + archived repos are adversarial primary.

## E1. The head-to-head matrix — WOTANN vs all, on the EXACT moat axes [CONFIRMED]

Legend: ✅ yes · ⚠️ partial/weak/marketing-only · ❌ no · 🔒 closed-source

| Capability (WOTANN moat axis) | **WOTANN** | Omnara | Happy | Sculptor | AgentsRoom | CC Pocket | Conductor | CodeAgent Mobile | Vibe Kanban | Tembo |
|---|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|
| **Taint-aware approvals** | ✅ | ❌ | ❌ | ⚠️ (instruction audits) | ❌ | ⚠️ (one-tap) | ❌ | ⚠️ (one-tap) | ❌ | ❌ |
| **Verify-by-reproduction** | ✅ | ❌ | ❌ | ✅ (TDD fix-bug, "tests passed" detection) | ❌ | ❌ | ❌ | ❌ | ❌ | ⚠️ (runs checks, no judge) |
| **Multi-model judging** | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **Locked-phone supervision WITH correction** | ✅ | ✅ | ✅ | ❌ (no mobile) | ✅ (terminal) | ✅ | ❌ | ✅ | ❌ | ❌ |
| **BYO-key / subscription compliance** | ✅ | ⚠️ (sub-OAuth, plaintext relay) | ✅ (crypto-auth) | ✅ | ✅ | ✅ (API-key only) | ✅ | ⚠️ | ✅ | ⚠️ (hosted) |
| **Provably-local + E2EE** | ✅ | ❌ (admitted no E2EE) | ✅ (TweetNaCl, code-verified) | ✅ local / ⚠️ trains-on-code tier | ✅ (X25519/XSalsa20) | ⚠️ (LAN/Tailscale) | ✅ local | ❌ | ✅ local | ❌ (cloud) |
| **Native premium macOS cockpit** | ✅ | ⚠️ | ⚠️ (Expo) | ✅ | ⚠️ | ✅ | ✅ | ❌ | ⚠️ | ❌ |
| **Novel iOS + Watch/Live Activity** | ✅ (target) | ⚠️ (Watch, no Live Activity) | ⚠️ | ❌ | ⚠️ | ⚠️ | ❌ | ⚠️ | ❌ | ❌ |
| **General computer-use** (shell+FS+browser) | ✅ | ⚠️ (code) | ❌ (code) | ❌ (code) | ❌ (code) | ❌ (code) | ❌ (code) | ⚠️ (code) | ❌ (code) | ❌ (code) |
| **Open / Closed** | — | 🔒 (OSS archived) | OSS (MIT) | OSS (limited) | 🔒 | OSS (MIT) | 🔒 | 🔒 | OSS (Apache) | 🔒 |

**The matrix in one line:** *No competitor has more than ONE of WOTANN's three core moat pillars (taint-aware approvals, verify-by-reproduction, multi-model judging). Not a single one has two.* **Verify-by-reproduction** exists only in Sculptor — which has **zero mobile**. **Genuine mobile-supervision-with-correction + E2EE** exists in Happy/AgentsRoom — which have **zero verification/judging**. **Multi-model judging exists nowhere.** **Taint-aware approvals exist nowhere** (closest = one-tap approve, which is plumbing, not analysis).

## E2. Ranked threat assessment — who ships WOTANN's moat first [CONFIRMED]

**#1 — HAPPY (slopus/happy).** *Highest threat — and the reports UNDER-rated this vs Omnara.* It owns the two hardest-to-fake things: **massive traction (21,365★ / 1,772 forks; iOS 4.9★/918 ratings; 10k+ Android)** and **code-verified E2EE** (`encryption.ts` uses TweetNaCl — Signal's primitive — *"we cannot decrypt your data even if compelled"*), free, MIT, **no-VC** (can't be killed by a pivot — the failure mode that just hit Omnara/Vibe Kanban/Crystal). Ships weekly. If a contributor bolts on even a basic "re-run tests before approve," Happy closes the nearest moat gap at zero cost to the user. **Mitigation:** (a) match/exceed Happy's E2EE story and *say so loudly* (**Happy is your privacy benchmark, not Omnara**), and (b) make the trust layer so deep a weekend wrapper can't replicate it. Happy's instability + lack of premium cockpit/Watch are the wedge.

**#2 — SCULPTOR (Imbue).** *Most likely to ship the VERIFY moat first* — they already have the best version (**"Suggestions"** flag *"misleading behavior ('tests passed' without real tests)"*; **Instruction Audits**; **`/sculptor:fix-bug`** TDD). The only reason they're #2: **no mobile, no cross-surface, perpetual beta, and a "Full contribution" tier that *authorizes training on your code*.** If Imbue adds a phone client the threat jumps to #1. **Mitigation:** out-execute on cross-surface + Watch before they leave desktop; **weaponize their train-on-your-code tier** with a hard no-training stance; ship **multi-model judging** (which they explicitly lack) as the tier above their single-model Suggestions.

**#3 — OMNARA (YC S25).** *Most funding + voice/Watch + cloud-migrate + YC distribution* — but has **publicly and permanently conceded the privacy axis** (co-founder Ishaan, verbatim: *"we don't have E2EE period… our cloud sandbox agent and voice agent need plaintext messages… defeats the purpose of E2EE"*) because its own architecture *forbids* it, and has **no verification/judging.** HN commenters say Tailscale + the free native Claude app already deliver its convenience; 32 iOS ratings 3mo post-launch = buzz > sticky DAU. **Mitigation:** position WOTANN as *"everything Omnara is, plus the trust layer it admitted it can't build, without sending your code anywhere."*

**#4–5 — CodeAgent Mobile / AgentsRoom.** Solo-dev, low traction (AgentsRoom 3.0★/1 rating), single-axis (approval plumbing / E2EE-marketing), no verification.

**Fading / wrong-shape (de-prioritize):** Conductor (no mobile), CC Pocket (no E2EE, API-key-only, solo — *but its deliberate ToS-safety pivot to API-key-only is a signal the ground under subscription-OAuth is shifting*, cross-ref Part A), Crystal/Nimbalyst (deprecated), Vibe Kanban (**26,673★** but sunsetting hosted, no mobile), Tembo (cloud, no phone).

**Structural tailwind:** the category is **littered with deaths and pivots** — Omnara archived its OSS + went closed, Crystal deprecated, Vibe Kanban sunsetting hosted, happy-cli archived. **The thin relay/wrapper layer is commoditizing and consolidating; durable value is migrating up to the trust/verification layer — exactly where WOTANN aims, and where the graveyard proves thin wrappers don't survive.**

## E3. Risk: the cockpit + mobile-supervision concepts are already shipped [CONFIRMED]

- **Antigravity Manager View / "Mission Control"** is *exactly* WOTANN's cockpit pitch (orchestrate up to 5 parallel agents, see thinking/waiting/failed, browser verification, auditable artifacts), **free, from Google**; Antigravity 2.0 (May 19, 2026) expanded to five surfaces. **WOTANN cannot win on "we have a cockpit"** — it must win on craft + trust depth + cross-surface continuity + predictable cost that Antigravity's *"fascinating, frustrating mess"* lacks.
- **Mobile supervision is crowded:** Codex mobile (May 14 2026, all plans, in ChatGPT), **Claude Code Remote Control (Feb 2026, first to market)**, Cursor remote (Apr 8 2026), Omnara, AgentsRoom. *"Mobile is now table stakes, not a novelty."* A standalone WOTANN iOS app enters an occupied lane against first-party incumbents — **it must out-*craft* them on the trust surface** (→ UX Part A/E; the iOS *capability ceiling* and the novel cryptographic role → TECHNOLOGY Part H).
- **Frontier-lab encroachment** [CONFIRMED]: Operator deprecated in 7 months; Project Mariner killed after 17 months. **Any WOTANN feature can be absorbed as a free first-party feature — mitigation = the trust/verification/cross-surface bundle no single lab will build well** (labs have incentive to make you trust *their* model, not to neutrally judge across models).

## E4. Sharp positioning vs each rival [CONFIRMED synthesis]

| Rival | Their strength | WOTANN's wedge |
|---|---|---|
| **Cursor** | Best IDE-native agentic editing; $2B ARR | Cursor is an *editor*; WOTANN is a *supervision + verification cockpit across surfaces*. Cursor loses money on indies; WOTANN's BYO-key serves them profitably with predictable cost. |
| **Claude Code** | Frontier coding, 300k biz | Single-provider, single-surface, opaque weekly limits, *bans third-party use*. WOTANN = multi-provider, cross-surface, verify-for-me, no surprise caps. |
| **Codex** | OpenAI muscle, mobile, permissive ToS | Codex's mobile is *inside ChatGPT*; WOTANN is a dedicated, better-crafted supervision surface with **multi-model judging Codex won't do** (it favors GPT). |
| **Antigravity** | Multi-agent Manager View, free, Google | Credit opacity; rocky launches that wiped configs. WOTANN = craft + reliability + predictable cost + trust depth. |
| **Devin** | Autonomous-engineer brand | ACU bill shock ($500–2,250/mo); 15–30% real task completion. WOTANN = human-supervised, you-stay-in-control, you-see-the-cost. |
| **Manus** | General computer-use, viral | Opaque 900-credit tasks, no cost caps, ownership limbo. WOTANN = transparent cost + taint-aware safety. |
| **OpenClaw** | Local-first, OSS, JARVIS-like, 100k★ in 2mo | Security crisis (CVE-2026-25253, 21k exposed instances), *"untrusted code execution with persistent credentials."* WOTANN = the *safe, supervised* way to do what OpenClaw does dangerously. |
| **Happy** | Free, E2EE, 21k★ | A *transport layer with a phone UI* — no verify/judge/taint/Watch/premium cockpit. WOTANN stacks the trust layer Happy chose not to build. |
| **Sculptor** | Verify-for-me thesis, AI-lab team | Desktop-only, no mobile, no multi-model judging, trains on your code at the top tier. WOTANN = Sculptor-grade verify + locked-phone supervision + multi-model judging + no-training. |

**One-line positioning to test:** *"The trust layer for AI agents on your own machine — supervise, verify, and approve coding and computer-use agents from your desk or your phone, on your own provider keys, with no surprise bills."* / *"Capability is a commodity. Trust is the product."*

> **The genuine open whitespace** (synthesis): (1) **multi-model judging from a phone — completely uncontested**; (2) **taint-aware approvals as security analysis** (data-flow provenance vs everyone's "tap approve"); (3) **verify-by-reproduction + locked-phone supervision in ONE product** (Sculptor has verify-no-phone; Happy/AgentsRoom have phone-no-verify; the intersection is empty); (4) **provably-local E2EE *combined with* a verification/judging layer** (the thing Omnara *publicly said is impossible* for its model); (5) **general computer-use supervision** (every competitor is code-only); (6) **native Watch + Live Activity for supervision** paired with verification; (7) **premium native craft** (most rivals are Expo/Electron/web).

> **Sources:** [github.com/slopus/happy](https://github.com/slopus/happy) + [PRIVACY.md](https://github.com/slopus/happy/blob/main/PRIVACY.md) · [github.com/imbue-ai/sculptor](https://github.com/imbue-ai/sculptor) + [Sculptor blog](https://imbue.com/blog/sculptor) · [github.com/omnara-ai/omnara](https://github.com/omnara-ai/omnara) + [Launch HN](https://news.ycombinator.com/item?id=46991591) + [privacy HN comment](https://news.ycombinator.com/item?id=44881783) · [github.com/K9i-0/ccpocket](https://github.com/K9i-0/ccpocket) · [Antigravity 2.0 (Apidog)](https://apidog.com/blog/google-antigravity-2/) · [mobile-agent roundup](https://codeongrass.com/blog/best-app-to-control-coding-agents-from-mobile/)

---

# PART F — THE CODEBASE AS STRATEGIC ASSET (subtract, don't build)

> Full reuse map (Tier 1 keep-list, Tier 2 subtract-list, Tier 3 build-new with absolute paths and LOC) is the technical companion; this part owns the **strategic read**: the product is a subtraction, and the sprawl is the #1 threat. All findings [VERIFIED-IN-TREE] by Read/Grep/Glob at HEAD `0127bb13` unless flagged.

## F1. The verdict in one line [VERIFIED-IN-TREE]

**The exact trust-layer moat — verify-for-me, taint-aware approvals, multi-model judging, phone supervision — already exists, is clean, immutable, well-tested, and LIVE-WIRED into the runtime.** Repo: **452,524 LOC across 1,386 TS files** in `src/` + 79,435 LOC desktop-app + 561,013 LOC iOS Swift; **1,180 test files / 240,505 test LOC.** The product is **not a rewrite; it is a subtraction + repackaging** of ~6 keystone subsystems out from under **~250K LOC of speculative research-port sprawl.** **The single biggest risk is the sprawl, not missing capability.**

## F2. The moat keystones already in-tree (KEEP) [VERIFIED-IN-TREE]

- **Verification engine** — `src/verification/` (2,699 LOC), 8 strategies, immutable, honest-stub (a thrown strategy = `pass`+`judgeError`, never auto-rejects on its own failure). **Local-models coupling is COSMETIC** — `verifier-engine.ts:76-82` takes MAX of `getAmplifierProfile().verifierSamplingRate` and config; for frontier models it returns 0.3 and degrades to `config.samplingRate`, so **the local-model bump simply never fires** (optional 2-line cleanup).
- **Trust/safety primitives** — `src/security/` (40 files): trifecta-guard (the taint *substrate*), human-approval (the **phone-supervision moat**, multi-channel cli/desktop/ios/slack/email/discord), intent-verifier, prompt-injection-quarantine (CaMeL dual-LLM, **vendor-agnostic — classifier is injected**), plus command-sanitizer, secret/pii-redactors (CI-covered), ssrf-guard, signed-audit/hash-audit-chain.
- **Multi-model judging** — `src/orchestration/`: `multi-model-arena.ts` (vendor-agnostic N-model dispatch), `council.ts` (karpathy 3-stage), `proof-bundles.ts` (provenance artifacts, has desktop UI).
- **Agent runtime + subscription auth + cross-surface spine** — `runtime-agent-loop.ts` (surface-agnostic, `RedirectChannel` = "redirect a streaming agent from your phone without losing context"), anthropic/codex adapters (subscription + key, Part A5), `desktop/companion-server.ts` (TLS WS + ECDH pairing + AES-256-GCM), `session/dispatch/companion-bridge.ts` (~330 LOC — *explicitly fixes the cross-surface dead-letter gap*; without it every phone-side notification silently drops).
- **Computer-use + browser + MCP** — `src/computer-use/` (23 files), `src/browser/` (10 files), `src/mcp/` (16 files, table stakes). This is the "everything a human can do at the computer" surface, already built.

## F3. The #1 strategic threat: ~250K LOC of research-port sprawl (SUBTRACT) [VERIFIED-IN-TREE]

The sprawl signal is confirmed — `src/cli/orphan-wires/` is *a directory literally named for orphaned commands.* It **dilutes the thesis, inflates build/test time, and hides the moat.** Aggressive subtraction is the single highest-leverage move:
- **Local-models subtraction is cheap & contained:** ~5 name-files + ~23 clean import-seams (`registry.ts`, `model-router.ts`, `discovery.ts`, onboarding). The verifier's local coupling is cosmetic (F2). Sever (don't delete) `model-size-classifier.ts`/`amplifier.ts` (referenced by the live loop's provider-agnostic `verifyCompletion`/`correctToolCall`).
- **Delete ~13 `src/intelligence/` subdirs** (devika, genai-agents, langchain/haystack-patterns, finance/quant/qlib, courses/catalog/learning-platform, eval-frameworks, benchmark-runners, research-loops) — keep CoVe, pre-completion-verifier, multi-patch-voter, blast-radius, apply-patch (coding core), code-graph.
- **Delete ~8 `src/orchestration/` flow-canvas subdirs** (coze/dify/flowise/owl/symphony/librechat/visual-builders) — keep arena, council, proof-bundles, coordinator, dag-runner, worktree-manager, loop/plateau/goal-drift detectors.
- **Delete off-thesis top-level:** `src/exploit/`, `src/magic/`, `src/marketplace/` (3,830 LOC), `src/ports/`, `src/training/`, `src/evolution/`, dream/self-evolution in `src/learning/`; **iOS 561K Swift / 47 view dirs is extreme** for a focused launch (cut Exploit/Autopilot/Episodes/Playground/MorningBriefing/Voice unless shipping).
- **God-objects** (`runtime.ts` = 8,631 LOC, `index.ts` = 14,264 LOC) violate the <800-line rule 10× — decompose into already-extracted seams; heavy test coverage de-risks it.

## F4. The strategic implication [VERIFIED-IN-TREE]

**The moat is already built and live-wired — the job is curation, not construction. Ship by deleting, not adding.** Cross-surface is solved at the protocol layer (`companion-bridge.ts`); the remaining work is product/UX, not plumbing. The Tier-3 *build-new* gaps that the moat thesis still needs (real data-flow taint engine, LLM-judged intent verification, the unified approval inbox as a headline surface, verify-by-reproduction closed loop, god-object decomposition) are the *upgrades* on top of the live spine — and they map exactly onto Parts D2/D3/D5 and TECHNOLOGY Parts E/F.

---

# PART G — LEGAL / LIABILITY / COMPLIANCE (every risk is also a moat)

> The hard *technical* constraints (EU PLD → sandbox-by-default; CFAA → per-site approval gate; provably-local → conduit immunity) are mirrored in TECHNOLOGY Part J; this part owns the **full risk register + enterprise-readiness path.** **Not legal advice** — flagged where counsel is needed.

## G1. The reframing — the disclaimer-killers and the moat-makers [CONFIRMED]

Every legal risk is *also* a moat: the incumbent industry's ToS **presuppose** a verification/supervision/accountability layer they then **disclaim providing** and push onto the user as an unenforceable obligation ([arxiv 2605.04532](https://arxiv.org/html/2605.04532): providers *"shift responsibility for correctness… onto users [who] lack technical means to validate outputs as ToS require"*). **WOTANN's verify-for-me + taint-aware approval + multi-model judging + audit trail IS that missing layer.**

## G2. Consolidated risk register [CONFIRMED unless noted]

| # | Risk | Severity | Likelihood | Primary mitigation |
|---|---|---|---|---|
| R1 | Agent destroys files/data (drive-wipe class) | **Critical** | Med-High (Antigravity `rmdir /s /q d:\`, multiple Claude Code `rm -rf` GitHub issues) | Default sandbox + path-boundary enforcement + dangerous-command blocklist + risk-tiered approvals (no one-tap destructive); EULA assumption-of-risk + backup duty |
| R2 | **CFAA liability** for browser/computer-use on 3rd-party sites with user creds | **Critical** | Med (**Amazon v. Perplexity PI GRANTED Mar 9 2026**) | Agent identifies as agent; respect ToS/bot-detection (no evasion); **per-site access-permission + C&D gate in the taint/approval layer**; EULA shifts site-ToS compliance to user |
| R3 | **EU PLD 2024/2853** strict liability for software/data-loss defects (**un-disclaimable**) | **High** | Rises after **9 Dec 2026** | Reliable security updates; sandbox-by-default; disclosable technical docs; insurance — **the disclaimer is for the US; the *engineering* is for the EU** |
| R4 | Credential/OAuth-token breach → notification duties; safe-harbor collapse | **High** | Med (tokens are the prime target — Salesloft Drift stole OAuth across 700+ orgs) | **Hardware-backed on-device keystore; never co-locate key+ciphertext; short-lived tokens; 72h IR runbook** |
| R5 | Wrong email/message/commit sent autonomously | Med-High | Med | Approval gate on outbound comms + irreversible actions; taint flags; audit log |
| R6 | Secret leaked by agent (reads `.env`, pastes key) | High | Med | Taint-aware secret detection + redaction; block secret egress; the published detector |
| R7 | "Human-in-the-loop liability sponge" / shallow-oversight failure | Med | Med | Anti-automation-bias approval UX; comprehensive provenance logging; documented meaningful oversight |
| R8 | IP infringement in generated code | Med | Low-Med | No-train-on-user-code; pass-through upstream indemnities (Microsoft CCC/Anthropic/Cognition); enterprise-tier narrow IP defense |
| R9 | **Ownership gap** — autonomous code uncopyrightable (US) | Low-Med | High (legal default — *"prompts alone do not provide sufficient human control"*, US Copyright Office Jan 2025) | Provenance/edit-tracking to establish the human-authorship nexus |
| R10 | EU AI Act high-risk classification | **Low** | Low (NOT high-risk by default; coding/computer-use is not an Annex III category) | Document Art. 6(3) self-assessment; avoid marketing into regulated domains; **Article 14-compliant-by-design** |
| R11 | Relay GDPR processor obligations (metadata) | Low-Med | High (metadata is always personal data) | Transport-only relay; metadata minimization + short TTL; DPA; blind-relay whitepaper |
| R12 | US state-AI-law patchwork (CO/TX) + federal preemption flux | Low | Low for a personal coding agent | Flexible compliance; NIST AI RMF as TX safe harbor |

## G3. The deadline correction the GTM lane needs [CONFIRMED]

**The Aug 2026 EU-AI-Act high-risk deadline has MOVED.** The **Digital Omnibus on AI** (provisional political agreement May 6, 2026; Council confirmed May 13) **postpones Annex III high-risk obligations from 2 Aug 2026 → 2 Dec 2027** (Annex I → 2 Aug 2028) [CONFIRMED — [Consilium May 7](https://www.consilium.europa.eu/en/press/press-releases/2026/05/07/artificial-intelligence-council-and-parliament-agree-to-simplify-and-streamline-rules/)]. **Caveat:** not legally final until the Official Journal (expected before 2 Aug 2026); until then 2 Aug 2026 remains the active date. → **The high-risk compliance pressure is ~18 months further out than feared, and likely doesn't bind WOTANN at all unless it targets a regulated domain. Do not over-invest in conformity assessments now.** **Article 50 transparency** (disclose AI-human interaction) *does* enforce 2 Aug 2026 — WOTANN's only direct duty is to disclose any chat persona is AI; code output is not a "deepfake," and GPAI *model* duties fall on the upstream labs.

## G4. The provably-local triple compliance + GTM asset [CONFIRMED]

A blind relay is simultaneously: (1) **GDPR Art. 34 breach-notification relief** (a server-side hack of E2EE content is not notifiable — *limit: does NOT cover unencrypted metadata, so minimize it*); (2) the technical maximum of **"mere conduit" intermediary immunity** (passive/neutral/automated/no-knowledge; may even *lack the capacity* to satisfy a court order — a *stronger* position); (3) the rare trust claim *"we cannot see your code or data, by design."* → Keep the relay strictly transport-only, minimize + short-TTL metadata, **publish the blind-relay whitepaper** (the falsifiable headline *"point Wireshark at our relay; Anthropic and OpenAI can read your session, we can't"* — fact-checkable against Anthropic's own docs → TECHNOLOGY Part G).

## G5. Enterprise-readiness checklist + the published-detector moat [CONFIRMED]

The Perplexity standard: **SOC 2 Type II**, a **Trail of Bits** audit of browser-agent defenses, an **open-source detection model (BrowseSafe)**. Costs: **SOC 2 Type II all-in ~$30–60k, 3–6 mo** (only Security TSC mandatory); **boutique pentest $10–25k**; **Trail of Bits ~$100–200k+** (*"likely overkill"* for a SOC-2 pentest — use PTaaS first). **Moat play:** ship WOTANN's **open-source taint/injection detector** (the BrowseSafe analog = the visual-taint + tri-modal disagreement detector → TECHNOLOGY Part F3) early — cheaper than a big audit, generates credibility + inbound, and *is* the moat artifact; commission Trail of Bits to audit *that detector + the approval/sandbox boundary* once enterprise revenue justifies it. Phase 1: boutique pentest + automation-platform SOC 2 Type I → Type II; publish a Trust Center. **The single highest-leverage legal asset: comprehensive provenance/audit logging (prompt + tool call + model/version + human approval per action)** — it is the negligence defense, the Article 14 evidence, the copyrightability nexus, AND the moat, in one.

> **Sources:** [EU PLD (Gibson Dunn)](https://www.gibsondunn.com/eu-product-liability-directive-responding-to-software-ai-and-complex-supply-chains/) · [Amazon v. Perplexity PI (Cooley)](https://www.cooley.com/news/insight/2026/2026-03-17-court-finds-ai-agent-may-violate-state-federal-law-by-accessing-amazon-accounts-without-authorization) · [Accountable Agents ToS (arxiv 2605.04532)](https://arxiv.org/html/2605.04532) · [US Copyright Office Part 2](https://www.copyright.gov/ai/Copyright-and-Artificial-Intelligence-Part-2-Copyrightability-Report.pdf) · [Salesloft Drift OAuth theft (Google Cloud)](https://cloud.google.com/blog/topics/threat-intelligence/data-theft-salesforce-instances-via-salesloft-drift) · [Perplexity security/Trail of Bits](https://www.perplexity.ai/hub/blog/how-we-built-security-into-computer) · [Microsoft CCC](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/customer-copyright-commitment) · [SOC 2 cost (Secureframe)](https://secureframe.com/hub/soc-2/audit-cost)

---

# PART H — DISTRIBUTION & GTM

## H1. Distribution reality [CONFIRMED]

- **macOS cockpit ships OUTSIDE the Mac App Store** (Developer ID + notarization + Hardened Runtime + signed DMG + Sparkle-class updater) — MAS sandboxing makes a shell/FS-running agent *"impossible"* (mandatory sandbox forbids arbitrary shell). Upside: no 15–30% Apple cut; downside: lose MAS discovery; budget for notarization + updater + signed DMG (and **smoke-test the signed/notarized artifact + updater pubkey** — QB#21). Raycast/most dev tools do exactly this. → onboarding-funnel detail UX Part F.
- **iOS supervisor ships ON the App Store** (no shell — review diffs, approve/deny, dispatch) — but enters a crowded lane vs first-party Codex/Claude in-app equivalents; must out-craft them. **App Review risk for the *gestalt* "control your Mac's agent" framing is untested** (per-capability the novel stack is low-risk → TECHNOLOGY Part H3).
- **OSS / word-of-mouth is the dev-tools growth engine** (HN + X + GitHub, not paid ads): OpenClaw proved the ceiling (**60k★ in 72 hours, 100k+ in two months**, MIT/local-first) — *but also the security-crisis downside* (CVE, 21k exposed instances). **Lead GTM with the "safe, supervised, trustworthy" counter-narrative to OpenClaw. Trust *is* the marketing.**

## H2. Naming — "WOTANN" is a flagged risk, not a settled choice [CONFIRMED]

- **Meaning:** "Wotan" = High German for **Odin** (Wagner's Ring spelling) — strong, mythic, but *not fanciful* (the strongest trademarks are coined/arbitrary).
- **Real conflicts:** **Wotan Games** (UK board-game publisher, relaunching via Ares — Class 41), **Wotan** financial-software (Ukraine, acquired by Treeum — *directly in software*), **WOTAN** registered TM (clothing + vodka, Class 25). The software + gaming collisions are the concerning ones.
- **The double-n "Wotann":** *no* TM/brand hits (cleaner for clearance/domain) **but a non-standard spelling that fails the "telephone test"** — heard aloud, people spell it Wotan/Wodan/Wotann, undercutting word-of-mouth (the primary dev-tool channel, ~2–3× recall for spellable names).
- **Category-fit:** winning AI-tool names are short/evocative and break the "-ly/-ify" cliché — **Cursor**, **Windsurf** (rebrand *away* from "Codeium"), **Lovable** (rebrand from "GPT Engineer"). The evocative-rename playbook is well-trodden.

> **Naming verdict:** (1) keep **"Wotann" as company/internal name** but pair with a **crisp, spellable product descriptor** as a word-of-mouth fallback (lean into the existing NEXUS→WOTANN "Norse internal / clear English user-facing" split); (2) **run formal trademark clearance in Class 9 (software) + Class 42 (SaaS) before any spend** — the Wotan-software + Wotan-Games prior uses are genuine IP-attorney risks; (3) wotann.com is owned (good) — make the double-n canonical everywhere; (4) be ready to rename if the spelling tax bites (Codeium→Windsurf is the precedent, not fatal).

> **Sources:** [Apple distribution](https://developer.apple.com/macos/distribution/) · [macOS sandbox explainer](https://eclecticlight.co/2026/04/11/explainer-sandboxes/) · [OpenClaw virality (KDnuggets)](https://www.kdnuggets.com/openclaw-explained-the-free-ai-agent-tool-going-viral-already-in-2026) · [Wotan (Wiktionary)](https://en.wiktionary.org/wiki/Wotan) · [WOTAN TM (Justia)](https://trademarks.justia.com/792/12/wotan-79212675.html) · [Wotan Games / Ares](https://www.aresgames.eu/7610) · [SaaS naming guide](https://www.selfstorming.com/guides/brand-naming/saas-product-naming)

---

# PART I — THE ACTIVATION FUNNEL (the make-or-break GTM lane)

> Full per-gate retention model, macOS-permission UX mechanics, and the "magic moment" sequence live in UX Part F; the **strategic punchline** is here because activation is the gate between the moat and any revenue.

**The funnel to reach the moat is the most brutal in the product — 7 sequential gates, several outside WOTANN's control** (Apple TCC Screen-Recording + relaunch, provider key-minting, App Store install, iOS push). A **naive linear funnel activates well under 5%** (~0.6% end-to-end worst case); the **optimized funnel reaches ~18–22% to the full cross-surface experience and ~45–55% to the first single-surface magic moment** — a **~30× improvement**, driven overwhelmingly by two moves:
1. **Default to subscription-OAuth instead of BYO key** (gate-4 retention 48%→90%) — *but* this collides with Part A's contractual reality and UX Part F4's OAuth-fragility engineering, so the resolution is: **OAuth-default for *conversion* where the user runs their own local CLI (Part A5), with BYO-key as the guaranteed fallback and the headline for the multi-user/hosted story.** The auth-vs-conversion tension is genuine and the highest-leverage open question (→ K2).
2. **Reorder so the verify+approve magic moment fires *after* auth but *before* phone-pairing + iOS push** — moving the two worst gates (25–40% and 44–56%) behind the activation event, so a user who bounces at phone-pairing is still activated on desktop.

**Strategic steals:** Codex's **QR-from-desktop pairing riding the desktop session** (no new phone credentials), OpenClaw's **"Recommended" path that pre-decides every config** + **zero-pairing dashboard first-value**, Manus's **folder-authorize as the first taint boundary** (doubles as a trust moment + feeds the taint engine), Happy's **"we never see your code" framing.** **Do NOT build a shared-key gateway** — ToS risk + it dilutes the "your subscription/your machine/your data" trust story.

> **Sources:** [daily.dev dev-onboarding](https://business.daily.dev/resources/developer-onboarding-optimization-from-first-click-to-paying-customer/) · [Codex mobile QR (9to5Mac)](https://9to5mac.com/2026/05/14/openai-brings-codex-control-to-chatgpt-for-iphone-and-android/) · [OpenClaw wizard](https://docs.openclaw.ai/start/wizard) · [WisGate Anthropic key 2026](https://wisgate.ai/blogs/how-to-get-an-anthropic-api-key-in-2026) · Claude Code OAuth bugs [#34306](https://github.com/anthropics/claude-code/issues/34306) / [#24317](https://github.com/anthropics/claude-code/issues/24317)

---

# PART J — THE SHARPEST WOTANN MOVES (this cluster) & REMAINING OPEN QUESTIONS

## J1. The sharpest strategic moves (ranked by leverage)

1. **Make BYO-key the default and only *guaranteed* multi-user auth path; demote subscription-OAuth to "Advanced" / local-CLI-orchestration only (Part A).** This single change de-risks the company — Anthropic and Google **explicitly ban + enforce** hosted third-party subscription routing; OpenAI tolerates it but the pattern is breakable overnight. WOTANN's local-cockpit nature lets it *also* offer "Bring your subscription (we run your local CLI)" as the price-sensitive on-ramp (the one thing hosted rivals structurally can't), but the headline and the load-bearing path is BYO-key under Commercial/API terms.
2. **Monetize the trust layer as software; pass tokens through (Parts C4, D).** Flat $15 base + metered "Trust-Layer" credits (multi-model judging, re-runs, cloud-handoff) at cost-plus; per-seat $20–25 for teams; sell on web/Stripe not iOS IAP. This dodges the 50–60% AI-margin trap, prices against value (catching bad agent actions) not token cost, and yields **~96% gross margin / NRR 110–130%** — the inverse of Cursor's −30% indie margin.
3. **Lead the investor narrative with the inverted-margin contrast (Part C):** *"Cursor loses 30% on every indie and is fleeing to enterprise + proprietary models to survive. WOTANN earns ~88% contribution on the same indie because the user pays the lab — we profitably own the customer Cursor is abandoning, our COGS is ~$0.05–0.55/user, and break-even is 50–200 paying users, so we have full optionality: indie-profitable, or raise, or acquihire."*
4. **Ship the moat by SUBTRACTING, not building (Part F).** The verify-engine + trifecta (taint substrate) + human-approval + council/arena + companion-bridge + subscription auth are all live-wired in-tree; the #1 threat is the ~250K LOC of research-port sprawl. Aggressive subtraction (local-models ~5 name-files + ~23 seams; ~13 intelligence subdirs; ~8 orchestration subdirs; exploit/magic/marketplace/ports/training; iOS 47→focused view dirs) is the single highest-leverage engineering move. **Fix the `human-approval.ts` empty-args payload-drift bug today** (a live CVE-class hole in-tree).
5. **Make "predictable cost" a first-class product PILLAR, not a footnote (Part B3).** Cost-volatility is the #1 buyer pain and *every* rival metered into opacity. Ship pre-flight cost estimates + hard caps + a live spend meter (which Manus/Replit explicitly lack) — and frame cost as a thing you *approve*, like a diff. *"We don't meter your tokens, your provider does, and we show you every dollar before it's spent."*
6. **Differentiate on trust DEPTH, not the cockpit (Parts D, E).** Antigravity ships the cockpit free. Win on: (a) **multi-model judging from a phone** (completely uncontested), built as the *measured-diverse minority-veto panel with a provable false-pass bound* (not the naive majority-vote slogan); (b) **taint-aware approvals as security analysis** (the Antigravity-`.env` answer no competitor has); (c) **verify-by-reproduction + locked-phone supervision in ONE product** (the empty intersection); (d) cross-surface continuity with portable supervision state.
7. **Position against Happy first, Sculptor second, Omnara third (Part E2).** Happy (21k★, code-verified E2EE, no-VC) is the real top threat the prior reports under-rated — **match/exceed its E2EE story and say so loudly**, then stack the trust layer it chose not to build. Weaponize Sculptor's train-on-your-code tier and Omnara's *publicly-conceded* "no E2EE possible." Ride the structural tailwind: the thin-wrapper layer is a graveyard; durable value migrates to the trust layer where WOTANN aims.
8. **Build verification cost-efficiency + async/risk-tiered/receipts as a P0 architecture constraint (Part D4).** A naive synchronous frontier-judge design is 2–3× slower / +60–100% on the user's bill and *will* be disabled; the smart design holds the tax to +5–15% and feels *faster* than competitors' blocking flows. **NO global "disable verification" toggle** (the Antigravity-Turbo footgun) — ship a scoped/expiring/deny-list-protected fast path with async verification still running.
9. **Turn every legal risk into a moat artifact (Part G).** Engineer the EU-PLD defect out (sandbox-by-default), put a per-site CFAA-compliance gate in the taint layer, hardware-back credential custody, ship the **open-source taint/injection detector** (cheaper than a Trail-of-Bits audit, *is* the credibility artifact), and make **comprehensive provenance logging** the one asset that is simultaneously the negligence defense, Article 14 evidence, the copyrightability nexus, and the moat.
10. **Win the activation funnel before the moat ever matters (Part I).** Reorder so the verify+approve magic moment fires before phone-pairing/push (~30× full-activation lift); steal Codex's QR-from-desktop pairing + Manus's folder-authorize-as-first-taint-boundary; turn the macOS TCC permission funnel into a moat demo (TCC-decay self-healing → phone-push "permission lost, tap to fix").
11. **Naming: clear the trademark (Class 9/42) before spend, reinforce the double-n canonically, keep a spellable product descriptor as a word-of-mouth fallback, and be ready to rename if the spelling tax bites (Part H2).**

## J2. Remaining open questions (strategy, ranked by impact)

1. **Is third-party subscription-OAuth (Claude Pro/Max, ChatGPT) contractually permitted for a standalone desktop app driving it programmatically — even when the user runs their own local CLI?** [The single most consequential open question.] Anthropic Remote Control + Codex are *first-party*; OpenClaw/Happy operate in a grey area; **CC Pocket already retreated to API-key-only**; Anthropic *"increasingly revokes refresh tokens for third-party app usage."* OpenAI's only "answer" is an *engineer* (not legal) calling the terms "permissive." **Get written legal/BD confirmation from OpenAI AND Anthropic before betting the funnel on OAuth-default** — a potentially fatal dependency. Even the local-CLI-orchestration path (Part A5) needs a contact-sales confirmation that the Agent SDK credit reaches a *third-party tool the subscriber runs locally* vs only Anthropic's own apps.
2. **Does "no local models" extend to the verification judge?** (→ TECHNOLOGY Part J2 — the highest-leverage *architecture* question with direct economics consequences) If the cheap judge is BYO-key (user's Haiku/mini quota), the C1–C4 margin/tax math holds; if WOTANN ever runs its *own* cheap judge server-side, that re-introduces a real inference COGS line and changes the entire economics thesis. **Answer before the spec.**
3. **The OAuth-default-vs-contractual-compliance tension is unresolved** (Parts A, I): conversion wants OAuth-default (gate-4 48%→90%); compliance demands BYO-key. The resolution hinges on Q1; if OAuth is confirmed fatal, the funnel must be re-modeled around BYO-key (raising blended gate-4 retention questions the onboarding lane flagged).
4. **A precise indie-vs-enterprise WTP / price-elasticity figure for a *supervision/verification* product specifically** — the data covers AI-coding tools broadly, not the trust-layer niche. The "~11.5% spend >$100/mo" stat is **[UNVERIFIED]** (use Anthropic's 90%-under-$12/day instead). Needs primary customer interviews.
5. **Exact churn for *this* category is unknown** (Omnara/AgentsRoom/Happy too young to publish retention) — WOTANN's real churn determines whether it lands in Scenario A (marginal) or C (sticky), the biggest single unknown in the LTV model. Only real cohort data resolves it. **No independent mobile-retention or approval-accuracy data exists for the category** — all install/usage numbers are vendor/store self-reported, and there is no benchmark for how often users *read* vs *rubber-stamp* a mobile approval (the metric the whole trust thesis turns on).
6. **Cloud-handoff: bundled or metered?** Recommended metered (the only power-law cost), but competitive pressure (Omnara/Codex bundle it) may force bundling — which converts a clean ~96% margin into a usage-variable one (~$0.09–0.50/user/mo, still <4% of price). A judgment call for Gabriel.
7. **WOTANN's actual message volume per supervision session is unmodeled** — relay COGS swings with msgs/min, not connections (100k-user relay could be ~$200 or ~$2k/mo). **Default to streaming only milestones/approvals to the phone, not every agent token** (far cheaper) → needs a protocol-design back-of-envelope.
8. **WOTANN's actual verification *technical* superiority** — whether its multi-model judge / taint engine genuinely beats Sculptor's Suggestions, `/verify` MCPs, and Antigravity artifacts is an empirical/benchmark question (→ the Catch-the-Injected-Defect benchmark, Part D2 / TECHNOLOGY Part C8) — a *publishable moat-defense artifact WOTANN itself can produce.*
9. **Apple IAP enforceability for a "companion" app** — web-sale + companion-app *should* sidestep IAP (now standard), but Apple's rules on apps that "unlock paid functionality" are litigated and shifting; a forced-IAP outcome is a 15–30% margin hit. **Verify current App Review guidance before launch.**
10. **Whether providers will pursue *technical* detection of BYOK-orchestration command centers** (vs only OAuth proxying) — no evidence they target BYOK today, but it's an unmonitored future-risk residual even on the contractually-clean path. And **whether Anthropic extends bans to API-key-based third-party tools** — current safe path is the key, but the trajectory is toward stricter enforcement.
11. **EU AI Act high-risk / Digital Omnibus final status** (Part G3) — the Dec 2027 dates are a *provisional political agreement*, not yet in the Official Journal; 2 Aug 2026 is technically still live. Re-verify before any GTM commitment. And **EU PLD insurability / tech-E&O + cyber premium for an autonomous-agent product** — exposure is established (Part G2/R3) but underwriters are still pricing agentic risk; market premiums/availability unknown.
12. **Acquihire-market temperature for a non-AI-model dev-tools team** is *"ice cold"* [REPORTED] — the trust/verification framing is the only thing that could warm it; whether it actually does is unproven (the Anthropic–Stainless ~$300M deal is the optimistic comp, but it's a single data point).

---

*Compiled 2026-05-31. STRATEGY & WOTANN synthesizes the auth-economics + business/positioning/GTM/naming + codebase-reuse clusters and the strategy-facing halves of the gap reports (wotann-unit-economics-and-investor-model, legal-liability-compliance-and-insurance, direct-local-cockpit-competitor-teardowns, verification-tax-latency-and-product-tradeoff, multi-model-judging-correlated-failure-and-recipe, taint-tracking-engine-buildability-for-general-agents, verify-by-reproduction-adversarial-sandbox-build, relay-architecture-build-spec, onboarding-activation-funnel-and-friction). Technical-substrate depth (perception, relay crypto, taint-engine internals, adversarial sandbox, verification science, iOS ceiling, COGS-substrate decision, hard legal/technical constraints) lives in TECHNOLOGY.md (Parts A–K); the experience layer (mobile/desktop UX, iOS primitives, approval-card spec, activation-funnel UX, premium stack) lives in UX.md (Parts A–H). This section cross-references rather than restates. Codebase ground-truth re-verified by grep/Read/Glob on the live tree at HEAD `0127bb13` (per the audit-validation rule). Confidence flags, dates, ARR/funding figures, product names, and URLs preserved verbatim from source; vendor self-reported metrics and [UNVERIFIED] claims flagged as such. Cluster reports persisted to Engram under topic_keys: `wotann-gtm-research-2026-05`, `wotann-legal-compliance-gap-research`, plus the per-gap topic_keys.*
