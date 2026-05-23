# WOTANN Benchmarks

Public benchmark runs for WOTANN's memory, retrieval, and terminal-agent
stack. Updated nightly by `.github/workflows/benchmark-nightly.yml` when
the prerequisite secrets and repo variables are configured; otherwise this
page stays at the last good snapshot.

## TerminalBench 2.0

TerminalBench is the flagship "agent in a real terminal" benchmark. The
nightly workflow runs the upstream `tb` harness only when
`TERMINAL_BENCH_ENABLED=1`, at least one provider API key is configured,
the `terminal-bench` CLI installs successfully, and the official corpus
downloads from `laude-institute/terminal-bench`.

### TerminalBench Configuration

- **Corpus**: `scripts/download-terminal-bench-corpus.mjs --yes`
  clones `https://github.com/laude-institute/terminal-bench` and writes
  `.wotann/benchmarks/terminal-bench/terminal-bench-tasks.jsonl`.
- **Runner**: `scripts/benchmark-terminal-bench.mjs --require-corpus
--require-real` calls the compiled `runTerminalBench` runner and fails
  if real `tb` dispatch degrades to simple mode.
- **Publication**: `scripts/update-benchmarks-md.mjs` appends the latest
  pass@1 and average score into the TerminalBench block below.
- **Manual smoke**: trigger the workflow with `terminal_bench_limit` to run
  a smaller real-harness subset before a full nightly run.

<!-- TERMINAL_BENCH:BEGIN -->

## TerminalBench

### TerminalBench History

| Date                     | Benchmark      | Mode | Tasks | Pass@1 | Avg score |
| ------------------------ | -------------- | ---- | ----: | -----: | --------: |
| _pending first real run_ | terminal-bench | real |     — |      — |         — |

<!-- TERMINAL_BENCH:END -->

## LongMemEval (Wu et al., ICLR 2025)

500-instance memory retrieval benchmark. WOTANN targets a score within
2-5% of Mastra's 94.87% (per V9 Tier 2 §T2.3) once T1.3 (sqlite-vec
activation) + T1.4 (ONNX cross-encoder) + a Claude Haiku judge are
active on the runner.

### Configuration

- **Retrieval stack**: TEMPR (4-channel: vector + BM25 + entity +
  temporal) with ONNX MiniLM cross-encoder rerank (when available)
  else heuristic fallback.
- **Vector backend**: `sqlite-vec` native KNN when the extension is
  available; FTS5 + cosine fallback otherwise.
- **Judge model**: configured via `LONGMEMEVAL_JUDGE_KEY` repo secret.
- **Variant**: `s` (115k-token history) by default; run manually with
  `workflow_dispatch` + `variant=m|oracle` to override.
- **Gates active on benchmark runs**:
  - `WOTANN_OMEGA_LAYERS=1`
  - `WOTANN_USE_TEMPR=1`
    (Both now default-ON as of V9 T2.3 shipped in commit `68d7063`.)

### Regression policy

The workflow fails if a run scores more than 5% below the rolling
median of the last 7 runs. See `scripts/benchmark-regression-gate.mjs`
(TODO: ship the gate script in a follow-up commit alongside the
benchmark CLI wrapper).

<!-- BENCHMARKS:BEGIN -->

## Latest run

_Pending first LongMemEval run._

## History

| Date                | Variant | Instances | Overall | Lenient | Strict | Judge |
| ------------------- | ------- | --------: | ------: | ------: | -----: | ----- |
| _pending first run_ | s       |         — |       — |       — |      — | —     |

<!-- BENCHMARKS:END -->

### Reproducing locally

```bash
# 1. Download the corpus (one-time, licensed).
node scripts/download-longmemeval.mjs --yes

# 2. Set a judge model API key.
export LONGMEMEVAL_JUDGE_KEY=sk-ant-...

# 3. Build + run.
npm run build
node scripts/benchmark-longmemeval.mjs --variant=s
```

### Known gaps

- **Corpus auto-download disabled in CI**: the downloader requires
  `--yes` license confirmation. The workflow passes `--yes`; forks
  without the `LONGMEMEVAL_JUDGE_KEY` secret short-circuit before
  touching the download step so the license flag never auto-fires on
  uninitialized forks.
- **TerminalBench is opt-in in CI**: set repo variable
  `TERMINAL_BENCH_ENABLED=1` and provider API key secrets before the real
  `tb` harness will run.

---

_Last generated: 2026-05-19 — Phase 17 TerminalBench + LongMemEval nightly publication_
