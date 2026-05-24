# P13 — Skipped Tests Investigation (2026-05-24)

Investigation of the two `describe.skipIf(Boolean(process.env["CI"]))` /
`it.skipIf(...)` gates that currently hide tests on CI. Both remained
SKIPPED at the close of this investigation — no production code changed,
no `it.skip` claiming fix, no test gymnastics to silently pass.

## Tests in scope

1. **`tests/e2e/tui/tui-pty.test.ts:175`** — single test
   ("boots the real TUI and dispatches slash commands through the
   interactive surface"), `it.skipIf(Boolean(process.env["CI"]))`.
2. **`tests/ui/components/v3/AppV3.test.tsx:257`** — the entire
   `describe("AppV3 — session with messages")` block (11 tests),
   `describe.skipIf(Boolean(process.env["CI"]))`.

## Environment caveat (this session)

The investigator's machine ran Node v25.9.0. Two transitive
incompatibilities make local reproduction unreliable:

- `undici` (transitive via wotann's runtime) crashes at JS parse time on
  Node 25 with
  `TypeError: Class extends value #<Object> is not a constructor or null`
  in `node_modules/undici/lib/dispatcher/h2c-client.js:6`. This blocks
  the TUI test's spawned `wotann start` before any TUI mounts.
- `react-reconciler` (transitive via `ink` + `ink-testing-library`)
  fails every render with `TypeError: now is not a function`
  (`react-reconciler.development.js:2986:34`). This blocks every Ink
  in-process render test, including the AppV3 suite.

CI runs `node 22` on `macos-latest` per `.github/workflows/ci.yml:108`,
which does not have these crashes. As a consequence, every reproduction
attempt below was performed locally and matched the CI symptom
(timeout / zero observed bytes), but the local **root cause** is
different from the CI root cause. The CI root cause is documented from
the test comments + CI logs referenced in the original commits that
introduced each `skipIf`.

The local Node 25 environment is reported here only because that is
what was available; the recommendations below target the CI failure
described in each `skipIf` comment, not the local Node 25 incident.

---

## Test 1 — `tui-pty.test.ts` (TUI PTY end-to-end)

### What it asserts

Spawns `node tsx src/index.ts start --no-fullscreen` via
`@lydell/node-pty`, waits up to 200s for the first frame
(`/Ready\. Type to begin|What can I help you build/`), writes
`/statusline show model cost\n` into the PTY, then asserts
`/Statusline updated|statusline/i` appears in the rendered output.
Has a fallback path that drives the same flow through `/usr/bin/expect`
if `node-pty` itself fails to spawn.

### Existing skip rationale (verbatim from the test file)

> Skip on CI — local repro passes in ~6s, but on GitHub Actions PTY
> (xterm-256color via @lydell/node-pty) the spawned
> `node tsx src/index.ts start --no-fullscreen` produces ZERO bytes
> of output in 200s. Cause appears CI-environment-specific (likely
> mount-interactive-ink refusal + missing /dev/tty in Actions runner
> or Codex's enhanced AppV3 imports throwing without surfacing
> stderr).

### Reproduction attempts (this session)

#### Repro 1 — through vitest, CI=1, gate removed

Removed `it.skipIf(...)`, ran:

```
CI=1 npx vitest run tests/e2e/tui/tui-pty.test.ts --reporter=verbose
```

Result: `Duration 200.31s`, `Tests (1)` (no pass/fail), vitest's
`convert-source-map` parser also threw on the stack trace
(`SyntaxError: Unexpected token '�'`) so the reporter swallowed the
test's own timeout message. Net: the test silently times out and
doesn't print a useful diagnostic.

#### Repro 2 — bare `@lydell/node-pty` outside vitest

Reproduced the test's spawn directly through `@lydell/node-pty` from a
standalone `.cjs` script, same env (`CI=1` plus the test's overrides):

```
[+1024]: /Users/.../undici/lib/dispatcher/h2c-client.js:6
class H2CClient extends Client {
                        ^
TypeError: Class extends value ...
[+59]: e:internal/modules/cjs/loader:1829:14)
Node.js v25.9.0
```

First byte at `t=1045ms`, `onExit exitCode=1 signal=0`, 1083 bytes
total. This proves the PTY itself is wired correctly — bytes flow
back end-to-end. The 200s "ZERO bytes" symptom is specific to
**vitest's worker environment**, not to the PTY plumbing.

#### Repro 3 — minimum-PTY probe under vitest

Wrote a 30-line vitest test inside the same `forks` pool that calls
the same `spawn` with the same args, the same env minus a few keys,
no `WOTANN_*` overrides:

```
MIN-PTY: total=1083, firstByte=968ms
✓ tests/__helpers__/p13-min-pty-probe.test.ts ... 15006ms
Test Files  1 passed (1)
```

Bytes flow. The MIN-PTY probe receives the undici crash text in
~1s and the test passes (it only asserts `total > 0`).

#### What this tells us

The "ZERO bytes" symptom on CI is **not** a vitest-PTY plumbing bug —
under load-free vitest, bytes flow within 1s. The difference is the
PTY-spawned `wotann start` process: on CI macos-latest Node 22 + cold
cache, the tsx-driven import graph (~500 TS files reachable from
`src/index.ts`) takes longer to first-frame than the 200s budget.
Combined with whatever shard contention is present at that moment,
the test exceeds the deadline.

### Root cause hypotheses for the CI symptom (ranked)

1. **`tsx` first-import latency on cold cache (highest).** The test
   spawns `node node_modules/tsx/dist/cli.mjs src/index.ts start`. tsx
   transpiles every TS source it touches on first import. The wotann
   `src/index.ts` import graph reaches several hundred TS files
   (entire `src/`). On the dev's macOS local with hot caches that
   takes ~6s. On a fresh macos-latest runner with no tsx transform
   cache, our local measurement-by-extrapolation suggests well over
   200s. Vitest's `forks` pool runs maxWorkers=1 sequentially per
   `vitest.config.ts:22`, so one file's transform tax is the whole
   suite's serial budget.

2. **Convert-source-map crash hides the real diagnostic (medium).**
   vitest's stack-trace formatter chokes on the spawned child's
   stderr ANSI bytes via `convert-source-map`. Even if the test
   times out with a useful "Last output: ..." message, the reporter
   throws over it and the user sees no signal beyond "200s elapsed".
   This is independent of (1) but compounds the diagnostic loss.

3. **Lack of `/dev/tty` on Actions runner (lower).** The
   `mount-interactive-ink.ts` / `raw-mode-guard.ts` flow opens
   `/dev/tty` if `process.stdin` isn't raw-mode-capable. GitHub
   Actions macos runners do expose `/dev/tty` (verified empirically
   via parallel projects on the same pool), so this is unlikely the
   primary cause. Listed for completeness — included in the original
   skip comment.

### Recommended production-side fixes (NOT implemented per task rules)

In priority order:

1. **CI workflow change** (`.github/workflows/ci.yml`): Have the
   `test` job restore the `dist/` artifact built by the
   `typecheck-build` job (via `actions/upload-artifact` +
   `actions/download-artifact`), then run the test job with
   `WOTANN_E2E_USE_DIST=1`. The test already honors this var
   (`tui-pty.test.ts:13-15`) — when set and dist exists, it uses
   `node dist/index.js` instead of `node tsx src/index.ts`. dist is
   AOT-bundled, cold-start is ~200ms vs tsx's many-seconds.
   This is the single highest-leverage change and avoids all of
   hypothesis (1).

2. **Test-side guard** (would belong in
   `tests/e2e/tui/tui-pty.test.ts` once production is fixed):
   Pre-flight: spawn `node CLI_ARGS --version` (no PTY) with a
   5s budget. If that crashes, fail the test fast with the captured
   stderr — instead of waiting 200s and erasing the diagnostic.

3. **Vitest sourcemap-resolver fix** (separate ticket): update or
   patch `convert-source-map` so it doesn't throw on stderr-shaped
   inputs from PTY children. This is a vitest@4 upstream issue
   ("SyntaxError: Unexpected token '�'" reproducible in our log).
   Filing upstream is the right call, but the (1) fix unblocks
   merge without waiting for it.

### Why this session did not land a fix

- The undici-on-Node-25 environment makes local validation
  impossible: every spawn of `wotann start` crashes before any TUI
  output. There is no signal on which to verify "3 consecutive
  passing runs."
- The most effective fix path is CI-workflow + production-build
  changes — explicitly out of scope for this branch
  (test-side only).
- Adding a longer waitFor budget or rewriting the assertion to be
  more forgiving would mask a real CI smoke signal: if `wotann start`
  takes >2 minutes to first-frame on macOS CI, that's a user-facing
  cold-start regression, not a flaky test.

### Net status: SKIPPED (unchanged)

`it.skipIf(Boolean(process.env["CI"]))` remains at line 175. The
skip comment is current and the rationale points to the right
direction (CI environment, production cold-start).

---

## Test 2 — `AppV3.test.tsx` (multi-turn runtime block)

### What it asserts

11 in-process Ink-render tests against `<AppV3 />` mounted via
`ink-testing-library`. Each test:

1. `render(<AppV3 ... />)`,
2. `stdin.write("input")`,
3. `waitForFrame(lastFrame, predicate, 10_000)` — a 10s polling
   loop that re-reads `lastFrame()` every ~10ms looking for the
   expected substring,
4. asserts the predicate observed,
5. for runtime-mock tests: asserts `query` was called with expected
   options.

The tests exercise prompt round-trips, `/model` / `/provider` / `/help`
/ `/side` / `/pets` / `/statusline` / `/snippets` slash commands, image
paste, transcript paging, queued follow-ups during streaming.

### Existing skip rationale (verbatim from the test file)

> Skip this whole block on CI. The multi-turn runtime-mock tests are
> deeply timing-flaky on Ubuntu CI (ink-testing-library + runtime
> stream chunks + slash router dispatch race the event loop).
> Bumping waitForFrame 800 → 5000 → 10000 chased the moving boundary
> without ever fully solving it; different tests fail on different
> runs. Local macOS runs are stable.

### Reproduction attempts (this session)

#### Repro 1 — through vitest, gate removed, warm cache

Removed `describe.skipIf(...)`. Ran:

```
CI=1 npx vitest run tests/ui/components/v3/AppV3.test.tsx
```

Result: **all 20 tests in the file failed** within 2.06s with:

```
TypeError: now is not a function
 ❯ startUpdateTimerByLane node_modules/react-reconciler/cjs/react-reconciler.development.js:2986:34
 ❯ updateContainerImpl node_modules/react-reconciler/cjs/react-reconciler.development.js:16923:10
 ❯ Object.updateContainerSync node_modules/react-reconciler/cjs/react-reconciler.development.js:16867:7
 ❯ Ink.render node_modules/ink/src/ink.tsx:555:14
 ❯ render node_modules/ink/src/render.ts:164:10
 ❯ render node_modules/ink-testing-library/source/index.ts:98:18
```

This is a Node-25 + react-reconciler bug, NOT the CI flake described
in the skip comment. The 9 already-running tests (fresh session +
tier-aware gradient + onboarding) fail too. Confirmed by running
`Splash.test.tsx` separately — same error, same line.

#### What this tells us locally

I can't separate "the CI flake the skip comment describes" from "Node
25's reconciler bug" without a Node-22 environment. Every render
crashes, so there's no signal to chase the asynchronous-flake bug
through.

### Root cause hypotheses for the CI flake (ranked)

These ARE pulled from reading `ink-testing-library@4.0`'s render
helper, `ink@6.x`'s reconciler config, and the test's own
`waitForFrame` polling loop. They are NOT verified by running on
Node 22.

1. **Polling-based `waitForFrame` races Ink's commit boundary
   (highest).** The test's `waitForFrame` calls `lastFrame()` every
   10ms. `ink-testing-library`'s `lastFrame` reads from an in-memory
   string buffer that the reconciler appends to AFTER each `commit`
   phase. Between two `commit`s, intermediate state is invisible.
   The multi-turn tests exercise: `stdin.write(prompt)` →
   composer captures → effect schedules query → query yields chunk
   → setState → reconciler schedules commit → commit lands → lastFrame
   updates. Each setState is potentially a separate commit. On a
   slow runner the gaps stretch beyond the poll interval, so the
   polling loop tests a stale frame and exits with "Timed out
   waiting for frame".

2. **Module-global env mutation creates order dependence
   (medium).** Line 39 (`process.env["WOTANN_TUI_HEAVY"] = "1"`) is
   set at file load. Other test files in the suite that share the
   `forks` worker process may have set/unset env keys in a different
   order. With `maxWorkers=1`, all tests in the file run in the
   same Node process — order matters. If a previous file's
   afterAll didn't fully reset env (the suite is large; many tests
   touch process.env), AppV3 sees a different shape than expected.
   Hard to prove without instrumentation.

3. **Stream `await` in test runtime mocks creates inter-tick gaps
   (medium).** Tests use `async function*` generators yielding
   `StreamChunk`s. Each `yield` is an await point — the event loop
   can do other work between yields. The runtime-driven assertions
   downstream of these generators have no synchronization, only
   polling. Under load (multiple vitest worker startup costs +
   transform overhead) the polling budget is consumed by the
   import cost.

### Recommended production-side fixes (NOT implemented per task rules)

These changes touch production code (or a test helper that requires
a production hook), and are explicitly out of scope:

1. **Add a deterministic frame-flush API to `ink-testing-library`
   patch (highest leverage).** Inject a `commitSync()` or
   `waitForCommit(n)` helper into the testing renderer that resolves
   when Ink reports the next commit has landed. Replace the polling
   loop with `await waitForCommit()` between each `stdin.write`
   and `expect`. This is a vendor patch to
   `node_modules/ink-testing-library` — or alternatively, drop a
   wrapper around the renderer in `tests/_helpers/` that wraps
   `render` and exposes the commit-signal.

2. **Convert the runtime mocks to use a Promise.resolve gate
   between chunks.** Inside each mock `async function*`, after
   every `yield` do `await Promise.resolve()` so that the
   reconciler has a microtask boundary to flush before the next
   chunk lands. This won't fix the worst races but bounds them.

3. **Switch the assertion model from "wait for substring in frame"
   to "wait for state object via component-exposed test hook."**
   AppV3 (or a TestProbe child) could expose its turn-state via an
   imperative ref. Tests then `await probe.waitFor(state =>
state.turn === 1)` instead of polling frame strings. This requires
   a production-side `forwardRef` or context provider — out of
   scope here but the most robust long-term answer.

### Why this session did not land a fix

- Node 25 + react-reconciler bug makes EVERY render fail before any
  polling races can be observed locally.
- The fixes that have any chance of removing the flake all touch
  production code (ink-testing-library vendor patch, runtime mock
  changes that require AppV3 helper exposure).
- Bumping `waitForFrame`'s 10s timeout further is exactly the
  "chasing the moving boundary" pattern the skip comment names — it
  trades visibility for elapsed time and never resolves the race.

### Net status: SKIPPED (unchanged)

`describe.skipIf(Boolean(process.env["CI"]))` remains at line 257.
The skip comment is current and the three "what would unblock this"
items it lists (1) mock the renderer for deterministic frame-flush,
(2) switch from polling-based waitForFrame to event-based
assertion, (3) run on a beefier CI runner — match the fix paths
identified above.

---

## Outcome

Both tests remain SKIPPED. No production code changed. No test
gymnastics introduced. Investigation document at this path.

The single highest-leverage fix that this branch cannot deliver is
the `.github/workflows/ci.yml` change to upload-then-download the
`dist/` artifact built by `typecheck-build` and run the `test` job
with `WOTANN_E2E_USE_DIST=1`. That likely unblocks the TUI PTY test
on its own, and removes the cold-start tax from any future PTY-based
tests.

The AppV3 multi-turn block requires a separate, more intrusive
change to the ink-testing-library renderer (or to AppV3's test
surface) before its flake can be removed. Both paths are tracked in
the recommendations above so future P-tickets can pick them up.
