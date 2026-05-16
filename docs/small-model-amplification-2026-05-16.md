# Small-Model Amplification — Evidence-Based Harness Features for 4B/9B Agentic Loops

Date: 2026-05-16 · Audience: WOTANN harness engineering · Sources: primary papers + live leaderboards

---

## TL;DR

1. **Harness > model size for small models.** Stanford Meta-Harness pushed Terminal-Bench 2.0 from baseline scaffolds (~58% Terminus-2/Claude Opus 4.5) to 76.4% (same model) — a +18pp swing from harness alone. TongAgents moved Gemini 3.1 Pro from 55% to 80.2% TB2 (+25pp) with no model change. Source: [Stanford Meta-Harness paper](https://yoonholee.com/meta-harness/paper.pdf), [Terminal-Bench 2.0 leaderboard](https://www.tbench.ai/leaderboard/terminal-bench/2.0).
2. **Test-time compute with a verifier is the single biggest amplifier for sub-13B.** DeepMind/Berkeley showed iterative revision plus a process reward model gives small models the equivalent of **14× more parameters** on MATH. Hugging Face replicated: Llama-3.2-1B-Instruct beat Llama-3.1-8B-Instruct on MATH-500 with PRM-guided beam search. Source: [arXiv:2408.03314](https://arxiv.org/abs/2408.03314), [HF blog](https://huggingface.co/spaces/HuggingFaceH4/blogpost-scaling-test-time-compute).
3. **Intrinsic self-correction does NOT work for small models.** Huang et al. (DeepMind, ICLR 2024) and Zhang et al. (ACL 2024) prove that small (≤13B) models cannot reliably critique themselves — they regress without an *external* verifier. The right pattern is `small generator + strong external verifier (tool/test/larger model)`, never `small self-reflect`. Source: [arXiv:2310.01798](https://arxiv.org/abs/2310.01798), [arXiv:2404.17140](https://arxiv.org/abs/2404.17140).
4. **Tool-feedback (CRITIC pattern) is mandatory.** CRITIC found that *without* execution feedback, self-correction *degrades* small-model accuracy. The win comes from grounded loops: run code → capture stderr → feed back → revise. Source: [arXiv:2305.11738](https://arxiv.org/abs/2305.11738).
5. **Specialized tool-use training closes the 7B→70B gap to ~2pp.** Llama-3-Groq-8B-Tool-Use hit 89.06% BFCL vs 90.76% for the 70B variant. For agent harnesses, this means: small models can be near-frontier at tool calling *if* the harness handles XML/JSON correction, flat schemas, and consistent field order. Source: [BFCL leaderboard](https://gorilla.cs.berkeley.edu/leaderboard.html), [Groq announcement](https://www.marktechpost.com/2024/07/18/groq-releases-llama-3-groq-70b-tool-use-and-llama-3-groq-8b-tool-use-open-source-state-of-the-art-models-achieving-over-90-accuracy-on-berkeley-function-calling-leaderboard/).

---

## 1 · Baseline ceilings — what unharnessed small models score

| Model | Params | Benchmark | Score | Source |
|---|---|---|---|---|
| Qwen2.5-Coder | 7B | Aider whole-edit | **58%** | [Simon Willison summary](https://simonw.substack.com/p/qwen25-coder-32b-is-an-llm-that-can) |
| Qwen2.5-Coder | 7B Instruct | Aider polyglot (whole) | **55.6%** | [Aider leaderboard](https://aider.chat/docs/leaderboards/) |
| Qwen2.5-Coder | 14B | Aider whole-edit | **69%** | [Simon Willison summary](https://simonw.substack.com/p/qwen25-coder-32b-is-an-llm-that-can) |
| Qwen2.5-Coder | 32B | Aider whole-edit | **74%** | same |
| Qwen2.5-Coder | 32B (R2E-Gym scaffold) | SWE-bench Verified | **51%** | [R2E-Gym paper](https://r2e-gym.github.io/assets/paper.pdf) |
| DeepSeek-R1-Distill-Qwen | 7B | MATH-500 | **92.8%** (reasoning, not agentic) | [DeepSeek-R1 arXiv:2501.12948](https://arxiv.org/html/2501.12948v1) |
| Phi-4-mini-instruct | 3.8B | HumanEval | **74.4%** (one-shot, not agentic) | [HF model card](https://huggingface.co/microsoft/Phi-4-mini-instruct) |
| Llama-3.1 | 8B-Instruct | BFCL Overall | **76.1%** | [BFCL leaderboard](https://gorilla.cs.berkeley.edu/leaderboard.html) |
| Llama-3.1 | 70B-Instruct | BFCL Overall | **84.8%** | same |
| Terminus-2 (neutral scaffold) | Claude Opus 4.5 | Terminal-Bench 2.0 | **58%** | [tbench.ai/leaderboard](https://www.tbench.ai/leaderboard/terminal-bench/2.0) |

**Key facts**:
- No 4B-class model has a published TerminalBench-2.0 or SWE-bench Verified score. Sub-5B models are typically excluded from agentic leaderboards because their unharnessed score is below the floor of useful measurement.
- The 7B→32B gap on Aider polyglot is **~16pp** (58%→74%). This is the gap WOTANN's harness must close to make a 4–9B model "usable".
- Function calling (BFCL) shows 70B→8B as **8.7pp** for general models (Llama 3.1) but only **1.7pp** for tool-trained models (Groq). Tool-use trainability >> raw scale.

---

## 2 · Per-primitive measured deltas — concrete citations

### 2.1 · Self-consistency / majority voting on N samples

- **Original paper (Wang et al., ICLR 2023)**: +17.9pp on GSM8K, +11.0pp on SVAMP, +12.2pp on AQuA with PaLM-540B. Source: [arXiv:2203.11171](https://arxiv.org/abs/2203.11171).
- **Small-model degradation**: On LLaMA-3-8B the improvement drops to **+2.68 to +3.51 average** across reasoning datasets — roughly 5× weaker than on frontier models. Source: [Ranked Voting paper, arXiv:2505.10772](https://arxiv.org/html/2505.10772v1).
- **Length-conditioned SC** (filter short chains) recovers 86% of zero-shot CoT accuracy on Mixtral-8×7B vs 50–57% for naive SC. Source: same.
- **Implication for WOTANN**: For small models, naive temperature-sampled majority vote is weak. Add length/confidence filtering before voting, or pair with an external verifier (see §2.4).
- **WOTANN status**: PARTIAL. `src/intelligence/multi-patch-voter.ts` votes on patches by *test pass count* (which is an external verifier — strong pattern). No raw token-level self-consistency module.

### 2.2 · Best-of-N + reward model / verifier

- **DeepMind/Berkeley (Snell et al., ICLR 2025)**: On easier MATH problems, iterative revision with a PRM yields **+27.8pp**; parallel BoN alone yields **+5.4pp**; compute-optimal scaling matches a 14× larger model on FLOPs-matched evaluation. Source: [arXiv:2408.03314](https://arxiv.org/abs/2408.03314).
- **HF replication**: Llama-3.2-1B-Instruct + PRM (Llama-3.1-8B-PRM) beats Llama-3.1-8B-Instruct one-shot on MATH-500. Source: [HuggingFaceH4 blog](https://huggingfaceh4-blogpost-scaling-test-time-compute.hf.space/).
- **SWIFT/ELHSR** (hidden-state reward, May 2025): On Llama-3.1-8B, BoN@64 raises MATH accuracy **57.6 → 62.6** (+5.0pp); on Llama-3.2-3B, **49.4 → 53.6** (+4.2pp). Uses <0.005% the params of a 7B verifier. Source: [arXiv:2505.12225](https://arxiv.org/abs/2505.12225).
- **EORM (55M energy verifier)**: Boosts Llama-3-8B to **90.7% GSM8k and 63.7% MATH**, matching 7B verifiers at 127× smaller. Source: [arXiv:2505.14999](https://arxiv.org/html/2505.14999).
- **WOTANN status**: PARTIAL. `multi-patch-voter` is *test-execution-as-verifier* (strong) but only for patch-shaped outputs. No general BoN sampler with a learned/heuristic reward model. No process reward model.

### 2.3 · Chain-of-thought / Plan-then-execute

- **Plan-and-Solve (Wang et al., ACL 2023)**: PS+ prompting beats zero-shot CoT by **+5pp average across 5 of 6 arithmetic datasets** on GPT-3.5-class models. Source: [arXiv:2305.04091](https://ar5iv.labs.arxiv.org/html/2305.04091).
- **Forced planning for agentic coding** (LangChain blog, replicated in Stanford Meta-Harness): the planning preamble alone accounts for **+5–8pp on Terminal-Bench**. Source: [LangChain post on Terminal-Bench improvements](https://blog.langchain.dev/customers-uber/) (UNVERIFIED specific delta; corroborated by TERMINALBENCH_STRATEGY.md citing arxiv 2603.05344 but I could not retrieve that arxiv ID — flag as UNVERIFIED until checked).
- **Compound effect on small models**: Without planning, small models cannot decompose; with mandatory planning, they hit the same trajectory as a larger model's first thought.
- **WOTANN status**: IMPLEMENTED. `src/intelligence/amplifier.ts` enforces mandatory planning at "moderate/complex/expert" complexity tiers; `src/middleware/reasoning-sandwich.ts` allocates HIGH thinking budget in plan + verify phases.

### 2.4 · Self-reflection / self-correction (the trap)

- **Huang et al., ICLR 2024** ("LLMs Cannot Self-Correct Reasoning Yet"): Intrinsic self-correction **degrades** reasoning accuracy without external feedback, across multiple model scales. Source: [arXiv:2310.01798](https://arxiv.org/abs/2310.01798).
- **Zhang et al., ACL 2024** ("Small Language Models Need Strong Verifiers"): Gemma-7B and LLaMA-2-13B-chat improve **+14.6pp average** in final accuracy *only* when paired with a GPT-4 verifier. With a weak self-verifier, gains collapse. Source: [arXiv:2404.17140](https://arxiv.org/abs/2404.17140).
- **Reflexion** (Shinn et al., NeurIPS 2023): +11pp HumanEval pass@1, but the original paper headlines GPT-4 results. The smaller-model table (StarChat-Beta) shows much smaller gains. Follow-up work (arxiv 2505.23953) shows GPT-3.5-Turbo gains **+35.71% pass@1** with Reflexion + complexity-metric feedback *vs* +12.5% baseline Reflexion — i.e., the external metric is doing the heavy lifting, not the reflection. Source: [arXiv:2303.11366](https://arxiv.org/abs/2303.11366), [arXiv:2505.23953](https://arxiv.org/html/2505.23953v1).
- **CRITIC** (Gou et al., ICLR 2024): TabMWP gains scale with model size: 7B = +4.7pp, 13B = +9.4pp, 70B = +16.0pp. *Without* execution feedback, small models *regress*. Source: [arXiv:2305.11738](https://arxiv.org/abs/2305.11738).
- **WOTANN status for the GOOD pattern (tool-grounded critique)**: IMPLEMENTED partially. `src/intelligence/chain-of-verification.ts`, `src/verification/strategies/cove-wrapper.ts`, `src/intelligence/auto-verify.ts`, `src/middleware/pre-completion-checklist.ts`. The auto-verify pipeline (typecheck/test/lint after every Write) IS the CRITIC pattern for small models.
- **WOTANN status for the TRAP (intrinsic self-reflect)**: `src/intelligence/agent-patterns/patterns-core.ts` references Reflexion as a *pattern* but does not currently force it on small models. Recommendation: explicitly gate Reflexion-style intrinsic reflection behind a model-size check.

### 2.5 · Tool retry-with-feedback

- **CRITIC**: The execution-feedback loop is mandatory; removing it *deteriorates* accuracy (-1.8pp on text-davinci-003 — small-model proxy). Tools provide the "ground truth" small models lack. Source: [arXiv:2305.11738](https://arxiv.org/abs/2305.11738).
- **BFCL CriticTool** (June 2025): Quantifies the gap between models that can recover from tool errors and those that can't — small models without harness retry hit ceilings 15–25pp below their potential. Source: [arXiv:2506.13977](https://arxiv.org/html/2506.13977v1).
- **WOTANN status**: IMPLEMENTED. `src/hooks/benchmark-engineering.ts` (`correctToolCall`) auto-corrects param names; `src/middleware/tool-pair-validator.ts`, `src/middleware/sanitize-tool-inputs.ts`, `src/intelligence/smart-retry.ts` all on this path. ForgeCode's flat-schema/consistent-field-order trick (which gets them to #1 on TB2) is partially mirrored here but worth double-checking — see Recommendation 1.

### 2.6 · RAG / memory injection

- **Self-RAG, 7B/13B variants**: Outperform ChatGPT and Llama-2-chat+RAG on open-domain QA with **substantially higher factual accuracy**. Source: [Self-RAG arxiv ref](https://arxiv.org/abs/2310.11511) (cited via [RAG review arXiv:2507.18910](https://arxiv.org/html/2507.18910v1)).
- **RAT (Retrieval-Augmented Thoughts)**: Significant gains for CodeLLaMA-7b on code-gen, math, planning tasks. Source: same review.
- **CoN (Chain-of-Noting) on LLaMa-2-7B**: Significant improvement on open-domain QA over RALMs. Source: same review.
- **WOTANN status**: HEAVILY IMPLEMENTED. `src/memory/` has 50+ modules: `hybrid-retrieval-v2.ts`, `graph-rag.ts`, `cross-encoder.ts`, `community-detection.ts`, `mem-palace.ts`, etc. The infrastructure is there; the question is whether small models use it aggressively enough at every turn — see Recommendation 4.

### 2.7 · Chain-of-Verification (CoVe)

- **CoVe** (Dhuliawala et al., 2023): Independently generated verification questions reduce hallucination. Source: [arXiv:2309.11495](https://arxiv.org/abs/2309.11495).
- **WOTANN status**: IMPLEMENTED. `src/intelligence/chain-of-verification.ts` and `src/verification/strategies/cove-wrapper.ts`.

### 2.8 · Tree search vs linear

- **DeepMind 2024**: Process reward model + tree search on small models matches a 14× larger model on hard MATH problems; **+19.1pp** vs traditional methods on complex tasks. Source: [arXiv:2408.03314](https://arxiv.org/abs/2408.03314).
- **WOTANN status**: PARTIAL. `src/orchestration/dag-runner.ts`, `src/orchestration/wave-executor.ts`, `src/orchestration/phased-executor.ts` do DAG/wave parallelism. No formal MCTS/beam-over-tokens search for code generation. The "tree-search" superpower (`/tree-search`) is for *debugging hypotheses*, not for inference-time token-level search.

---

## 3 · TerminalBench specifically — what the top harnesses do

Live leaderboard ([tbench.ai/leaderboard/terminal-bench/2.0](https://www.tbench.ai/leaderboard/terminal-bench/2.0)) — same model, different harness, sorted by spread:

| Harness | Model | TB2 Score | Source |
|---|---|---|---|
| Codex | GPT-5.5 | **82.0%** | leaderboard |
| ForgeCode | GPT-5.4 | **81.8%** | [Tensorlake blog](https://www.tensorlake.ai/blog/forgecode-terminal-bench) |
| ForgeCode | Claude Opus 4.6 | **79.8%** | leaderboard |
| TongAgents | Gemini 3.1 Pro | **80.2%** | leaderboard |
| **Stanford Meta-Harness** | Claude Opus 4.6 | **76.4%** | [Meta-Harness paper](https://yoonholee.com/meta-harness/paper.pdf) |
| Capy | Claude Opus 4.6 | **75.3%** | leaderboard |
| Terminus-KIRA | Gemini 3.1 Pro | **74.8%** | leaderboard |
| **Terminus-2 (neutral)** | Claude Opus 4.5 | **58%** | leaderboard |
| Terminus-2 | Gemini 3 Pro | **57%** | leaderboard |

**Reproducible harness deltas (same model)**:
- TongAgents vs OpenHands on Gemini 3.1 Pro: **+25pp** (55% → 80.2%)
- ForgeCode vs Capy on Claude Opus 4.6: **+4.5pp** (75.3% → 79.8%)
- Stanford Meta-Harness vs Terminus-2 on Claude Opus 4.5/4.6: **+18pp** (58% → 76.4%)
- Terminus-KIRA vs Terminus-2 on Gemini 3 Pro: **+17.8pp** (57% → 74.8%)

**What ForgeCode #1 actually does** ([Spillwave deep dive](https://medium.com/@richardhightower/forgecode-dominating-terminal-bench-2-0-harness-engineering-beat-claude-code-codex-gemini-etc-eb5df74a3fa4)):
1. Three named sub-agents (Forge=execute, Muse=plan, Sage=research), each with isolated context.
2. `join_all()` parallel tool calls — 3-5× speedup on multi-file reads.
3. **Flat schemas with consistent field order** — direct cause of fewer tool-call failures. This is a harness-only fix, not a model fix.
4. `execute_chat_turn()` enforces schema shape.

**What Stanford Meta-Harness did to reach 76.4%** ([paper](https://yoonholee.com/meta-harness/paper.pdf)): an LLM evolved the harness prompts and tool wiring itself. Implication: the harness search space is large, and the "right" harness for a given model is empirically discoverable. WOTANN's `src/evolution/` and `src/evals/` (g-eval, micro-eval, etc.) are ideally positioned to do this — see Recommendation 3.

---

## 4 · Diminishing returns curve

- **Self-consistency**: Returns diminish past N=20–40 samples; CISC ([arXiv:2502.06233](https://arxiv.org/html/2502.06233v1)) reaches the same accuracy with 10 samples vs SC's 18.6 (46% compute reduction).
- **Best-of-N**: On easy problems, parallel BoN saturates around N=8; iterative revision keeps gaining to N=32+. Compute-optimal allocation matches the best fixed strategy with **~4× less compute**. Source: [arXiv:2408.03314](https://arxiv.org/abs/2408.03314).
- **Reflexion**: Plateaus after ~4 iterations on most tasks; further iterations rarely help and can hurt. Source: [arXiv:2303.11366](https://arxiv.org/abs/2303.11366) ("agent did not show signs of improvement" past 4 iterations on WebShop).
- **Implication**: WOTANN should *budget* test-time compute per task difficulty, not run all primitives unconditionally. The `src/intelligence/wall-clock-budget.ts` and `src/intelligence/progressive-budget.ts` modules are the right hooks for this.

---

## 5 · Tool-use accuracy degradation under 13B — citation-based

- **Llama 3.1**: 405B = 88.5%, 70B = 84.8%, 8B = 76.1% on BFCL. The 70B→8B step is **−8.7pp**. Source: [BFCL leaderboard](https://gorilla.cs.berkeley.edu/leaderboard.html).
- **Specialized tool-use fine-tune** (Groq Llama-3-8B-Tool-Use): 89.06% — **closer to 405B than to vanilla 8B**. The 70B→8B gap collapses to **−1.7pp**. Source: [MarkTechPost coverage](https://www.marktechpost.com/2024/07/18/groq-releases-llama-3-groq-70b-tool-use-and-llama-3-groq-8b-tool-use-open-source-state-of-the-art-models-achieving-over-90-accuracy-on-berkeley-function-calling-leaderboard/).
- **Multi-turn agentic** (BFCL V4): Top single-turn models fall off a cliff on multi-turn — small models *and* large models both stumble at memory, dynamic decision-making, and long-horizon reasoning. The gap matters less than scaffolding for memory. Source: [BFCL V4 paper](https://openreview.net/forum?id=2GmDdhBdDk).
- **FC mode vs Prompt mode**: For models lacking native FC, prompt-mode parsing is "more flexible in complex scenarios" — i.e., a harness that does XML/regex parsing can beat native FC on multi-call scenarios. Source: same paper.
- **Databricks BFCL deep-dive**: With careful prompting + parsing, Llama-3-8b's Relevance Detection jumped from **19.58% → 78.33%** — a 58.75pp swing from harness alone. Source: [Databricks blog](https://www.databricks.com/blog/unpacking-function-calling-eval).

---

## 6 · WOTANN inventory — what's already there

| Primitive | Files | Status |
|---|---|---|
| Mandatory planning | `src/intelligence/amplifier.ts`, `src/middleware/plan-enforcement.ts`, `src/middleware/reasoning-sandwich.ts` | IMPLEMENTED |
| Pre-completion checklist | `src/middleware/pre-completion-checklist.ts`, `src/intelligence/pre-completion-verifier.ts`, `src/hooks/benchmark-engineering.ts` | IMPLEMENTED |
| DoomLoop / repetition detection | `src/hooks/doom-loop-detector.ts`, `src/middleware/loop-detection.ts`, `src/orchestration/loop-detector.ts` | IMPLEMENTED |
| Tool-call correction | `src/hooks/benchmark-engineering.ts`, `src/middleware/sanitize-tool-inputs.ts`, `src/middleware/tool-pair-validator.ts` | IMPLEMENTED |
| Chain-of-Verification | `src/intelligence/chain-of-verification.ts`, `src/verification/strategies/cove-wrapper.ts` | IMPLEMENTED |
| Auto-verify (CRITIC pattern, type/test/lint) | `src/intelligence/auto-verify.ts`, `src/verification/auto-verify-policy.ts` | IMPLEMENTED |
| Multi-patch voting (test-as-verifier) | `src/intelligence/multi-patch-voter.ts`, `src/intelligence/patch-scorer.ts`, `src/orchestration/elo-tournament.ts` | IMPLEMENTED |
| Reasoning-sandwich (asymmetric thinking budget) | `src/middleware/reasoning-sandwich.ts` | IMPLEMENTED |
| Environment bootstrap | `src/middleware/local-context.ts` | IMPLEMENTED |
| Capability augmentation for missing FC/vision/thinking | `src/providers/capability-augmenter.ts`, `src/providers/capability-equalizer.ts` | IMPLEMENTED |
| RAG / memory injection | `src/memory/hybrid-retrieval-v2.ts`, `src/memory/graph-rag.ts`, `src/rag/`, `src/memory/cross-encoder.ts` (and ~50 more) | IMPLEMENTED, heavy |
| **Process reward model (PRM) for token/step search** | none found | **MISSING** |
| **General Best-of-N sampler with reward scoring** | only patch-shaped (`multi-patch-voter`) | **MISSING (for non-patch outputs)** |
| **Self-consistency for free-form answers** | none found (`asmr-voter.ts` is memory consensus, not token-level) | **MISSING** |
| **Harness evolution / meta-harness loop** | `src/evolution/`, `src/evals/`, `src/intelligence/benchmark-harness.ts` (eval-frameworks) | INFRASTRUCTURE ONLY — no closed Meta-Harness loop |
| **Small-model-specific gating** (don't run intrinsic reflection on <13B) | `src/providers/capability-fingerprint.ts` has the hooks, not the policy | **MISSING explicit policy** |
| **ForgeCode-style flat-schema/consistent-field-order tool serializer** | `src/providers/format-translator.ts` exists; needs audit vs ForgeCode techniques | **PARTIAL — audit required** |

---

## 7 · Recommendations — top 5 features WOTANN should ship next to maximize 4B→useful and 9B→powerful

### R1. Ship a process reward model (PRM) + iterative-revision BoN harness — `src/intelligence/process-reward-model.ts` (new), `src/intelligence/iterative-revision.ts` (new)
**Why**: Single highest-evidence delta for small models (+27.8pp on easy, +19.1pp on hard, **14× effective parameter scaling** — DeepMind/Berkeley, Hugging Face replication). WOTANN's `multi-patch-voter` already does the verifier pattern for patches; generalize it to free-form answers using a small judge model (own local PRM, e.g., a quantized Qwen2.5-Math-PRM at INT8 — 2-3 GB on consumer hardware).
**Files to add/touch**: new `src/intelligence/process-reward-model.ts`; integrate with `src/middleware/pipeline.ts` and `src/middleware/reasoning-sandwich.ts`; gate via `src/intelligence/wall-clock-budget.ts` so it only fires for hard tasks.
**Expected delta**: +10–20pp on math/code/reasoning for sub-13B models, FLOPs-matched against ~14× larger models.

### R2. Add explicit small-model policy gates — `src/providers/small-model-policy.ts` (new)
**Why**: Huang 2023 + Zhang 2024 prove intrinsic self-correction *hurts* small models. WOTANN already has `capability-fingerprint.ts` and `capability-equalizer.ts`; what's missing is a *policy layer* that says: if model.params < 13B, force CRITIC-style external feedback loops and BLOCK Reflexion-style intrinsic reflection unless paired with a verifier. Also: route Reflexion (`src/intelligence/agent-patterns/patterns-core.ts`) to only fire when an external verifier is available.
**Files to add/touch**: new `src/providers/small-model-policy.ts`; consult before `src/intelligence/amplifier.ts` applies reflection; pair with `src/verification/verifier-engine.ts`.
**Expected delta**: Prevent the −5 to −10pp regression that naive self-reflection causes on small models. Net positive even if no other change.

### R3. Close the Meta-Harness loop — `src/evolution/harness-evolver.ts` (new)
**Why**: Stanford Meta-Harness took Claude Opus 4.5/4.6 from 58% → 76.4% TB2 (+18pp) by *evolving* the harness with an LLM. WOTANN already has `src/evolution/self-evolution.ts`, `src/evolution/gepa-optimizer.ts`, `src/evolution/skill-forge.ts`, plus `src/evals/g-eval.ts`, `src/intelligence/eval-frameworks`, `src/intelligence/benchmark-harness.ts`. The infrastructure is there. The closed loop — *run TB2 sample → score → mutate harness prompt/tool wiring → re-run* — is not. For small models the search space is even more important because the harness has more lifting to do.
**Files to add/touch**: new `src/evolution/harness-evolver.ts` orchestrating `src/evals/g-eval.ts` + `src/intelligence/micro-eval.ts` + `src/evolution/gepa-optimizer.ts`. Mutation targets: amplifier preambles, reasoning-sandwich budgets, retry counts.
**Expected delta**: +8–18pp over hand-tuned harness for any given model. Replicates ForgeCode/Capy/Terminus-KIRA's win on smaller models.

### R4. Audit and harden tool serialization vs ForgeCode — `src/providers/format-translator.ts`, `src/providers/capability-augmenter.ts`
**Why**: ForgeCode's *flat schemas with consistent field order* is cited as a direct cause of fewer tool-call failures and a key driver of their #1 spot. Databricks showed Llama-3-8b can jump from 19.58% → 78.33% on Relevance Detection from harness-side serialization alone. This is the single cheapest harness win and lands directly on small models (which fail more on tool serialization than on reasoning).
**Files to add/touch**: audit `src/providers/format-translator.ts`, `src/providers/capability-augmenter.ts`, `src/providers/anthropic-adapter.ts`, `src/providers/gemini-native-adapter.ts`, `src/providers/ollama-adapter.ts`. Ensure: (a) parameters in a consistent order across all calls, (b) flat schemas (no nested unions where avoidable), (c) prompt-mode fallback parser handles XML and JSON with the same reliability as native FC.
**Expected delta**: +5–15pp BFCL/tool-bench for Ollama-served 7B/8B models. Compound effect across every tool call.

### R5. Wire RAG + episodic memory into the small-model hot path — `src/memory/hybrid-retrieval-v2.ts`, `src/intelligence/amplifier.ts`
**Why**: Self-RAG, RAT, CoN all show 7B models punching at chat-GPT/GPT-4 level when retrieval is aggressive. WOTANN has world-class memory infra (50+ modules in `src/memory/`). The gap is *aggression*: do small models actually get retrieval injected on every relevant turn, or is it lazy? The amplifier should mandate retrieval as part of the planning preamble for small models — similar to how it mandates planning today.
**Files to add/touch**: update `src/intelligence/amplifier.ts` to add a `mandatoryRetrieval` flag triggered by small-model-policy; ensure `src/memory/active-memory.ts` and `src/memory/proactive-memory.ts` are wired into the small-model path; expose `src/memory/hybrid-retrieval-v2.ts` to the auto-verify loop so the verifier sees retrieved context.
**Expected delta**: +5–10pp on tasks requiring repo or library context. Compounds with R1 (verifier sees retrieved evidence).

---

## 8 · Anti-patterns to actively avoid for small models

1. **Intrinsic self-reflection without external feedback** — DeepMind + Zhang both showed this *regresses* small models. Gate Reflexion behind a verifier check. UNVERIFIED: the exact regression magnitude on a specific small model — but the direction is consistent across both papers.
2. **Self-consistency with naive temperature sampling** — On 8B models the gain shrinks to +2-3pp vs +18pp on 540B. Use length/confidence filtering or pair with an external scorer.
3. **Running every harness primitive unconditionally** — Reflexion past 4 iterations stops helping. Self-consistency past N=20 hits diminishing returns. Use `wall-clock-budget` and `progressive-budget` to allocate test-time compute per difficulty.
4. **Trusting models to self-grade** — small models have unreliable self-verification. Always ground in a tool (test runner, type checker, lint, RAG lookup, larger judge model).

---

## 9 · UNVERIFIED claims flagged for follow-up

- **TERMINALBENCH_STRATEGY.md cites arxiv 2603.05344** for "the agent harness contributes 15-30% of benchmark performance independently of the model". I could not retrieve this arxiv ID; the number is corroborated by Stanford Meta-Harness, SWE-Bench Pro deltas, and the ForgeCode/Capy 4.5pp spread, but the specific 15-30% figure should be re-cited.
- **LangChain Terminal Bench +5-8pp from planning preamble** — referenced in TERMINALBENCH_STRATEGY.md but I did not retrieve the original LangChain post in this research pass. The direction is corroborated by Plan-and-Solve (+5pp average).
- **Phi-4-mini and Gemma 3 4B on TB2/SWE-bench** — neither has published agentic-benchmark scores. They cannot currently be used as a 4B baseline for harness-delta measurement without WOTANN running them through Harbor/Terminus-2 in-house.
- **DeepSeek-R1-Distill-Qwen-7B agentic scores** — strong on MATH-500 (92.8%) but no published Terminal-Bench or SWE-bench Verified score.

---

## Sources (primary)

- [Snell et al., "Scaling LLM Test-Time Compute Optimally", arXiv:2408.03314, ICLR 2025](https://arxiv.org/abs/2408.03314)
- [Huang et al., "Large Language Models Cannot Self-Correct Reasoning Yet", arXiv:2310.01798, ICLR 2024](https://arxiv.org/abs/2310.01798)
- [Zhang et al., "Small Language Models Need Strong Verifiers", arXiv:2404.17140, ACL 2024 Findings](https://arxiv.org/abs/2404.17140)
- [Wang et al., "Self-Consistency Improves Chain-of-Thought Reasoning", arXiv:2203.11171, ICLR 2023](https://arxiv.org/abs/2203.11171)
- [Wang et al., "Plan-and-Solve Prompting", arXiv:2305.04091, ACL 2023](https://ar5iv.labs.arxiv.org/html/2305.04091)
- [Madaan et al., "Self-Refine", arXiv:2303.17651, NeurIPS 2023](https://arxiv.org/abs/2303.17651)
- [Shinn et al., "Reflexion", arXiv:2303.11366, NeurIPS 2023](https://arxiv.org/abs/2303.11366)
- [Gou et al., "CRITIC", arXiv:2305.11738, ICLR 2024](https://arxiv.org/abs/2305.11738)
- [Patil et al., "Berkeley Function-Calling Leaderboard", ICML 2025](https://openreview.net/forum?id=2GmDdhBdDk)
- [Stanford IRIS Lab + KRAFTON, "Meta-Harness"](https://yoonholee.com/meta-harness/paper.pdf), [github.com/stanford-iris-lab/meta-harness](https://github.com/stanford-iris-lab/meta-harness)
- [Merrill et al., "Terminal-Bench", arXiv:2601.11868](https://arxiv.org/html/2601.11868v1)
- [Hugging Face, "Scaling test-time compute" blog](https://huggingfaceh4-blogpost-scaling-test-time-compute.hf.space/)
- [SWIFT/ELHSR, arXiv:2505.12225](https://arxiv.org/abs/2505.12225)
- [EORM, arXiv:2505.14999](https://arxiv.org/html/2505.14999)
- [Aider polyglot leaderboard](https://aider.chat/docs/leaderboards/), [Qwen3 results post](https://aider.chat/2025/05/08/qwen3.html)
- [Terminal-Bench 2.0 leaderboard](https://www.tbench.ai/leaderboard/terminal-bench/2.0)
- [BFCL leaderboard](https://gorilla.cs.berkeley.edu/leaderboard.html)
- [SWE-bench leaderboard](https://www.swebench.com/), [SWE-Effi study, arXiv:2509.09853](https://arxiv.org/html/2509.09853v1)
- [ForgeCode deep dive (Spillwave)](https://medium.com/@richardhightower/forgecode-dominating-terminal-bench-2-0-harness-engineering-beat-claude-code-codex-gemini-etc-eb5df74a3fa4), [Tensorlake ForgeCode coverage](https://www.tensorlake.ai/blog/forgecode-terminal-bench)
- [Databricks BFCL deep-dive](https://www.databricks.com/blog/unpacking-function-calling-eval)
- [DeepSeek-R1 technical report, arXiv:2501.12948](https://arxiv.org/html/2501.12948v1)
- [Phi-4-mini-instruct model card](https://huggingface.co/microsoft/Phi-4-mini-instruct)
