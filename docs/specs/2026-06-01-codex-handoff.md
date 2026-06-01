# WOTANN - Fresh-Agent Handoff (2026-06-01)

This is the current operational map for a new AI coding tool with no prior memory.
Read it before editing product code. The durable north star is
`docs/specs/2026-05-31-wotann-goal.md`.

## 0. The One-Paragraph Truth

WOTANN is becoming the trust layer for autonomous coding and general
computer-use agents running on the user's own machine with the user's own
ChatGPT/Codex and Claude subscriptions or API keys. No local models. The moat
is the uncontested triple: taint-aware approvals, verify-by-reproduction in a
separate trust boundary, and multi-model judging. Milestone 1 shipped in PR
#41 as npm `0.5.97`. Milestone 2 shipped in PR #42 plus the Windows SQLite
lifecycle hotfix in PR #44 as npm `0.5.98`. Milestone 3's first substrate slice
shipped in PR #46 as npm `0.5.99`: canonical immutable session/task snapshots,
a filtered companion projection, an opaque relay-envelope wire contract, and a
bounded replay ring. Relay-blind E2E cryptography is not shipped or proven yet.
Never claim a trust property merely because a wire exists or a test is green.
Earn the claim with a real execution proof.

## 1. Non-Negotiables

- Never ship a moat that lies. A reproduction verdict must be earned by a real
  replay in a separate boundary, not asserted.
- The user pays the lab. Use BYO subscription/key paths. Do not add local model
  execution.
- Verification is async, default-on, receipt-producing, and never globally
  disableable.
- Build by subtracting. The repository is over-built.
- Prove the trust layer on the user's own private or post-cutoff repository.
- Do not use subagents. The user explicitly requested incremental autonomous
  work by the primary agent only.
- Do not revert unrelated user worktrees or dirty changes.

## 2. Milestone Ledger

| # | Milestone | State | Evidence |
|---|---|---|---|
| 1 | Verification & Enforcement Core | shipped | PR #41, npm `0.5.97`, reproduction loop + asymmetric enforcement + approval binding |
| 2 | Deterministic taint substrate | shipped | PR #42 + PR #44, npm `0.5.98` |
| 3 | Relay-blind cross-surface channel + canonical session/task object | first slice shipped | PR #46, npm `0.5.99`: canonical snapshot/projection + opaque envelope + replay ring; endpoint cryptography deferred |
| 4 | iOS trust surface | pending | Secure-Enclave biometric approval ceremony, Live Activity, verdict viewer |
| 5 | Desktop cockpit | pending | focused diffs, per-hunk control, permissions console, kill switch, provably-local indicator |
| 6 | The subtraction | pending | remove research-port sprawl and dormant local-model compatibility paths |

Every milestone follows `spec -> plan -> TDD build -> real-execution proof ->
audit -> merge -> release`.

## 3. Repository Reality

Primary repository:

```text
/Users/gabrielvuksani/Desktop/agent-harness/wotann
```

The M2 implementation and release work was performed in:

```text
/Users/gabrielvuksani/Desktop/agent-harness/wotann/.worktrees/feat-taint-substrate-impl
```

Verified after the PR #46 release bump:

```text
PR #46 merge = 8bf5a3329afe431d6ed83b6e97e2b7d74f257d9c
release bump = d54550033922f998b692614f35b6ae824c7d86be
tag v0.5.99 -> d54550033922f998b692614f35b6ae824c7d86be
npm view wotann version = 0.5.99
```

`origin/main` advances when this handoff and verifier-hardening follow-up merges.
Re-read it rather than treating an embedded main SHA as durable truth.

The root worktree is intentionally preserved on `feat/taint-substrate` at
`0c7b35cfd22b481d95e7124fc0dc137b6e3f57c5`. Other unrelated worktrees exist:

```text
/Users/gabrielvuksani/Desktop/agent-harness/wotann-wt-p10
/Users/gabrielvuksani/Desktop/agent-harness/wotann-wt-p13
/Users/gabrielvuksani/Desktop/agent-harness/wotann-wt-p4
/Users/gabrielvuksani/Desktop/agent-harness/wotann-wt-p6
```

Do not delete, reset, or rewrite those worktrees.

## 4. Commands That Matter

```bash
npm test
npm run typecheck
npm run build
npm run prove:taint
npm run prove:relay-envelope
node scripts/release/postpublish-verify.mjs --dry-run
npx eslint <changed-file.ts> ...
git diff --check
npm audit --omit=dev
npm audit
```

Rules:

- Never run `vitest -u`; it hangs in this repository.
- Repository-wide `npm run lint` is broken. Use scoped ESLint on changed files.
- Stage explicit paths only. Never stage `skills/scientific/geomaster/*`.
- Do not add AI-attribution trailers to commits.
- Main is branch-protected and squash-merge only.

## 5. Milestone 1: Verification & Enforcement Core

Shipped in PR #41 and npm `0.5.97`.

Built:

- verify-by-reproduction loop under `src/verification/reproduction/*`
- asymmetric enforcement around autonomous execution
- approval binding so a decision cannot silently authorize payload drift
- verifier model selection and verdict plumbing
- security suite and real git/exec proof coverage

Honest residuals:

- The `WOTANN_REPRODUCE=1` gated production trigger still needs an explicit
  end-to-end smoke test if it has not been run since this document was written.
- The current reproduction boundary is useful but not the final hardened
  process/container boundary.
- Multi-model judging exists as a pillar but still needs productized receipts
  and longitudinal measurement against the credibility metric.

Design:

```text
docs/specs/2026-05-31-wotann-verification-enforcement-core-design.md
```

## 6. Milestone 2: Deterministic Taint Substrate

Shipped in PR #42, then corrected by PR #44 after hosted Windows CI caught
runtime-owned SQLite handles that remained open during shutdown.

Primary design and plan:

```text
docs/specs/2026-05-31-wotann-taint-substrate-design.md
docs/superpowers/plans/2026-05-31-wotann-taint-substrate.md
```

Core modules:

```text
src/security/provenance-label.ts
src/security/provenance-tracker.ts
src/security/taint-sink-gate.ts
src/security/taint-approval-coordinator.ts
src/security/approval-queue-decision-broker.ts
src/security/taint-receipt.ts
src/security/visual-taint.ts
scripts/prove-taint-substrate.mjs
```

Built:

- deterministic lattice-based provenance labels
- exact-copy value tracking across registered origins
- value-axis sink gates for consequential actions
- typed approval coordinator and queue decision broker
- HMAC-bound decisions and receipt generation
- chained receipt audit records with redacted previews
- enforcement for standard tools, browser DOM actions, OCR-derived values,
  computer-use, daemon RPC, and outbound channels
- bounded base64 ingress and path containment hardening
- local-model quarantine and dependency reduction
- a real proof script that exercises live side effects and denials

PR #44 lifecycle correction:

- `src/core/runtime.ts`: one-shot `close()` now closes runtime-owned plan and
  snippet SQLite stores before memory storage.
- `src/session/approval-queue.ts`: idempotent `dispose()` closes durable SQLite
  persistence and listeners.
- `src/daemon/kairos-rpc.ts`: daemon disposal now disposes its approval queue.
- Windows-safe assertions were corrected structurally instead of matching
  platform-specific slash escaping.
- A direct retained snippet-store regression test now proves runtime shutdown
  releases the database handle.

## 7. M2 Verification Evidence

Final local verification after the Windows lifecycle correction:

```text
npx vitest run tests/daemon/kairos-rpc-taint.test.ts tests/daemon/kairos-rpc.test.ts tests/session/approval-queue.test.ts tests/core/runtime-wire-invocation.test.ts
  4 files, 119 passed

npm run typecheck
  passed

npx eslint <changed TypeScript files>
  passed

git diff --check
  passed

npm run build
  passed

npm run prove:taint
  15/15 proof assertions passed

npm test
  1215 files passed
  17092 tests passed
  17 tests skipped
```

The real proof assertions:

```text
tempRepositoryInitialized
sideEffectAbsentBeforeApproval
allowedBoundCommandExecuted
driftedCommandDenied
driftedSideEffectAbsent
privateWorkspaceReadRegistered
privateExternalActionBlocked
privateBlockQueuedNoApproval
privateReceiptHasMixedOrigins
missingBrokerDenied
browserDomCopyDeniedBeforeMutation
ocrCopiedTypeRequiresApproval
visualDisagreementAdvisoryOnly
auditChainValid
receiptHasRedactedPreview
```

Frozen dependency and package audit before release:

```text
npm audit --omit=dev -> 0 vulnerabilities
npm audit            -> 0 vulnerabilities
qs                   -> 6.15.2
```

Hosted evidence:

- PR #42 merged as `07fe4dda616bf6fa6a70f88ef6fe83018ebbc8ed`.
- PR #42 main CI Windows exposed `EBUSY` on leaked SQLite handles. Do not erase
  this from the history; hosted execution found a real lifecycle defect that
  local macOS did not.
- PR #44 merged as `480a4519888da4ed6503c6f3af8c44675095021a`.
- PR #44 replacement workflows all passed: PR checks, Android, E2E, CI matrix,
  hosted Windows curated subset, full hosted suite, and coverage gate.
- The release bot landed `872d3617e368a3474cf6f78512387ef01abb4e7f`
  as `chore(release): v0.5.98 [skip release]` and tagged `v0.5.98`.
- The direct `npm publish` job passed, `npm view wotann version` returned
  `0.5.98`, and `node scripts/release/postpublish-verify.mjs 0.5.98` passed.

Security scan artifacts:

```text
/tmp/codex-security-scans/wotann/9323ba6a7300_20260531T234032
/tmp/codex-security-scans/wotann/threat_model.md
```

The pre-merge static audit covered 128/128 changed source rows and closed eight
candidates. It predates the hosted Windows lifecycle defect, so do not claim it
found the database-handle leak.

## 8. M2 Honest Residuals

Do not market these away:

- Exact-copy tracking is deterministic provenance, not semantic whole-program
  propagation.
- Reproduction remains same-host and is not yet a hardened process/container
  trust boundary.
- Visual OCR disagreement is advisory only.
- Raw companion exports remain disabled pending M3's canonical principal and
  relay-blind transport.
- Some dormant packaged compatibility files still exist for Ollama, local
  embeddings, ONNX cross-encoder, and VibeVoice. They are quarantine/subtraction
  debt for milestone 6, not an invitation to revive local models.
- Filesystem containment still has a bounded parent-TOCTOU residual.
- The receipt chain is hash-linked; evaluate keyed or signed receipts as the
  cross-device principal lands.

## 9. Security Findings Closed During M2

The M2 audit fixed:

1. verifier judge/reproduction non-zero exits that could fail open
2. no-runtime daemon channels that could allow outbound send
3. OCR screenshot allocation before cap enforcement
4. daemon ECDH bootstrap allocation before cap enforcement
5. companion ECDH bootstrap allocation before cap enforcement
6. base64 image allocation before cap enforcement
7. mobile voice allocation-before-cap and extension sanitization
8. creation-save allocation before store cap enforcement
9. runtime-owned and handler-owned SQLite lifecycle leaks caught by Windows CI

## 10. Release Dance

Main protection normally requires one approving review. During a self-merge
release cycle, remove only the required-review block, keep all other
protections active, merge, wait for the release bump and npm publication, then
restore the review requirement.

Snapshot from the M2 release:

```text
/tmp/wotann-main-protection-before-pr42.json
```

Restore command:

```bash
gh api -X PATCH repos/gabrielvuksani/wotann/branches/main/protection/required_pull_request_reviews \
  -F dismiss_stale_reviews=true \
  -F required_approving_review_count=1
```

Do not restore the required review until the release bot's
`chore(release): vX.Y.Z [skip release]` commit lands. The bot pushes directly
to protected main.

The auto-release workflow always performs a patch bump:

```text
.github/workflows/auto-release.yml
```

The npm publish job is decoupled from downloadable SEA artifacts but still
depends on the release precheck. Inspect the `npm publish` job directly; a
release run may fail elsewhere because DMG/notarization infrastructure is
missing while npm succeeds.

The live post-publish verifier must invoke `npx` from a scratch package outside
the WOTANN source tree. When the local project name and version match the
published package, repo-local `npx wotann@<version> --version` can incorrectly
treat the source tree as satisfying the request without linking its binary.
That is a verifier false negative, not a broken registry artifact. The follow-up
containing this handoff fixes `scripts/release/postpublish-verify.mjs` by
isolating both live and dry-run checks in seeded scratch packages.

## 11. Research Context

Read these first:

```text
.research-cmdcenter/COMPETITORS.md
.research-cmdcenter/TECHNOLOGY.md
.research-cmdcenter/UX.md
.research-cmdcenter/STRATEGY_AND_WOTANN.md
```

The root research library also matters:

```text
/Users/gabrielvuksani/Desktop/agent-harness/research
```

Live inventory on 2026-06-01: 231 top-level reference directories. Its
`README.md` and `REPOS.md` are useful but stale relative to the live directory.
Treat every child repository as read-only reference material. Start with its
`AGENTS.md`, then use targeted source reads.

Deep-research workflow artifacts:

```text
/Users/gabrielvuksani/Desktop/agent-harness/wotann/.superpowers/wotann-deep-research-batched.js
/Users/gabrielvuksani/.claude/projects/-Users-gabrielvuksani-Desktop-agent-harness/99de3392-f5bc-4a76-aba7-b6cf66d78d0d/workflows/wf_09eba534-0de.json
```

Verified:

- the authored script exists in the root checkout and is about 20 KB
- the raw journal exists and is about 146 KB
- the previously reported sibling `workflows/scripts/` directory does not
  exist under that persisted journal directory

Raw journal facts:

```text
workflowName   = wotann-deep-research
runId          = wf_09eba534-0de
status         = completed
defaultModel   = claude-opus-4-8[1m]
agentCount     = 31
durationMs     = 11433724 (~3.18 hours)
totalTokens    = 5965096
totalToolCalls = 942
```

Workflow shape:

- 16 deep-dive dimensions, run two at a time with retry; journal says 16/16
  returned
- one critic pass that selected 10 gaps
- 10 gap-fill runs, two at a time
- four serial syntheses: Competitors, Technology, UX, and StrategyAndWotann

The checked-in `.research-cmdcenter/*.md` files are the usable synthesized
corpus. The journal is the provenance trail for how that corpus was produced.

## 12. Competitor Intake Added During M2

Hermes WebUI:

```text
nesquena/hermes-webui@d4d87a901bb03482cae96d1a53ea3421dc1bc920
```

Useful mechanics:

- canonical visible-session resolution across URL, query, localStorage,
  sidebar, and PWA restore
- append-only turn journals plus deterministic recovery repair
- stable per-entry `approval_id`
- approval SSE with atomic subscribe+snapshot, in-lock ordering,
  head-of-queue semantics, and trailing-event re-emission

Gap:

- VPN-oriented PWA
- WebAuthn login but no action-bound ceremony
- no taint substrate, reproduction boundary, or multi-model jury

Odysseus:

```text
pewdiepie-archdaemon/odysseus@051751adcda2f5177e11ba18b32965f67933c712
```

Useful lesson:

- broad self-hosted local-model workspace is the opposite of WOTANN's focused
  trust-layer strategy
- conventional high-risk blocking and prompt-level external-data wrappers are
  not data-flow provenance
- optional default-off same-model truncated-context checking that fails open is
  not verify-by-reproduction

Live-head freshness markers recorded on 2026-06-01:

```text
nesquena/hermes-webui@4591f53b0e584f37fef452143ec8b2db72f9a9eb
pewdiepie-archdaemon/odysseus@82184217335cbe659be8468cc735675ea9d2aac2
```

These are freshness markers, not source-audited replacement pins. Hermes moved
54 commits after the inspected pin, including configured-runner hardening,
gateway reconnect deduplication, workspace-preview lifecycle fixes,
artifact-path canonicalization, remote-access docs, and secret-preview
filtering. Odysseus moved 45 commits after its inspected pin, mainly across
provider, Windows, integration, and local-model workspace paths. Re-audit the
changed paths before borrowing an implementation detail.

## 13. M3: Relay-Blind Channel + Canonical Session/Task Contract

Start with:

```text
.research-cmdcenter/TECHNOLOGY.md                  # G5-G7
src/session/dispatch/companion-bridge.ts
src/desktop/companion-server.ts
src/session/computer-session-store.ts
src/daemon/rpc-protocol.json
scripts/generate-rpc-protocol.mjs
```

Pre-M3 wires that still exist:

- `src/session/dispatch/companion-bridge.ts` translates in-process dispatch
  events into remote JSON-RPC notifications and closes an actual dead-letter
  gap.
- `src/desktop/companion-server.ts` provides a local TLS WebSocket server,
  P-256 ECDH, AES-256 derived device keys, pairing, tokens, and tunnel URL
  configuration.
- `src/session/computer-session-store.ts` is an existing mutable-in-memory plus
  optional SQLite session store with ordered events and handoff records.
- `src/daemon/rpc-protocol.json` already generates TypeScript, Swift, Kotlin,
  and OpenAPI protocol artifacts.

PR #46 added the first M3 substrate slice:

```text
src/session/canonical-session-task.ts
src/session/relay-envelope.ts
src/session/relay-replay-ring.ts
scripts/prove-relay-envelope.mjs
```

The shared manifest and generated TypeScript, Swift, Kotlin, and OpenAPI
artifacts now carry the canonical session/task snapshot, filtered companion
projection, and opaque relay-envelope contract. The projection excludes raw
file contents and bounds previews, collection sizes, metadata strings, costs,
and numeric ranges. The envelope parser caps serialized JSON before parsing,
enforces strict unpadded base64url ciphertext, and caps decoded bytes. The
directional replay ring rejects duplicate, stale, future-gap, and replay-window
gap sequences with typed resync behavior.

Do not confuse those contracts with the M3 trust claim. The current companion
path is not yet a relay-blind Double-Ratchet channel. PR #46 proves projection
filtering, opaque serialization, and replay semantics only; it does not prove
cryptographic endpoint-only decryption or a deployed relay that sees only
opaque frames.

M3 design constraints from `TECHNOLOGY.md` G5-G7:

- layered TLS-to-relay plus per-frame AEAD
- QR pre-shared secret, Noise `IKpsk2`, two-sided SAS, and TOFU pinning
- PQXDH plus Double Ratchet per device pair
- one static identity per paired device relationship
- outbound-only WSS default transport with transport-agnostic frame format
- relay sees only `channel_id`, direction, monotonic sequence, and ciphertext
- two-connection-per-channel limit, zero plaintext storage, TTL, rate limits,
  channel rotation, and padded frames
- append-only replay ring of at least 1024 entries
- reconnect via last-seen sequence with gap-triggered full resync
- APNs is wake-only; preview decrypts on-device
- action approvals remain idempotent and exact-action bound
- canonical immutable-update Session/Task OpenAPI or JSON-Schema contract
- phone receives a filtered low-bandwidth projection, not full file contents

M3 design and first-slice TDD plan:

```text
docs/specs/2026-06-01-wotann-relay-blind-channel-design.md
docs/superpowers/plans/2026-06-01-wotann-relay-blind-channel.md
```

Primary-source refresh recorded in the M3 design:

- Signal Double Ratchet revision 4 (2025-11-04) adds Sparse Post-Quantum
  Ratchet and Triple Ratchet material; evaluate the modern path instead of
  freezing the older corpus shorthand.
- Signal Sesame is the asynchronous session-management reference and requires
  bounded loops, bounded storage, and careful transactional error handling.
- Mozilla's QR-PSK pairing design proves the relay-blind direct-scan precedent;
  WOTANN's Noise `IKpsk2` layer remains a WOTANN design choice.
- Cloudflare Durable Object hibernation resets memory, so connection state
  restoration must use attachment persistence.
- Official `signalapp/libsignal` is a Rust implementation surfaced to Java,
  Swift, and TypeScript, but the live repository reports `AGPL-3.0`. Treat it
  as a reference candidate only until licensing is resolved.

The frame format is now built. Build a local cryptographic proof before
deploying a relay. Do not invent cryptography. Select reviewed libraries and
document their trust boundaries.

## 14. M3 First Slice: Shipped Evidence And Next Boundary

The first narrow slice shipped in PR #46:

1. Immutable canonical Session/Task snapshots and a low-bandwidth filtered
   phone projection.
2. Lockstep TypeScript, Swift, Kotlin, and OpenAPI protocol artifacts.
3. A transport-agnostic opaque `RelayEnvelope` with monotonic sequences.
4. A bounded directional replay ring with explicit full-resync failures.
5. A local proof covering projection filtering, opaque serialization, and
   replay semantics.

Run:

```bash
npm run prove:relay-envelope
```

Expected proof limitations remain explicit:

```json
{
  "cryptographicEndpointOnlyDecryptionProven": false,
  "note": "Cryptographic endpoint-only decryption is not yet proven. This local proof covers projection filtering, opaque serialization, and replay semantics only."
}
```

Final PR #46 verification:

```text
npm run rpc:check
  passed
npx vitest run <focused relay and RPC suites>
  5 files, 37 passed
npm run prove:relay-envelope
  passed with the explicit crypto limitation above
npm run prove:taint
  passed
npm run typecheck
  passed
npm run build
  passed
npx eslint <changed files>
  passed
git diff --check
  passed
npm audit --omit=dev
  0 vulnerabilities
npm audit
  0 vulnerabilities
npm test
  1219 files passed
  17120 tests passed
  17 tests skipped
```

Hosted PR checks passed on final head
`4136d96c87699d5976fd504660534becb8e91b9f`. The release bot landed
`d54550033922f998b692614f35b6ae824c7d86be` as
`chore(release): v0.5.99 [skip release]`, tagged `v0.5.99`, published npm
`0.5.99`, and completed the full release workflow successfully.

The local M3 diff security scan ended with zero surviving reportable findings:

```text
/tmp/codex-security-scans/wotann/709b91b4becf_20260601T052415Z_m3-local-patch/report.html
```

It closed four pre-merge hardening candidates:

1. serialized envelope JSON cap before `JSON.parse`
2. companion collection and preview bounds
3. companion metadata string bounds
4. numeric safe-number bounds and projected-cost cap

Next M3 slice:

1. Select reviewed endpoint-crypto libraries after licensing and platform
   evaluation.
2. Wire endpoint encryption, pairing lifecycle, and relay transport behind the
   existing opaque envelope.
3. Enforce raw WebSocket frame caps before allocation and define relay TTL,
   channel rotation, and summary/redaction policy.
4. Make Swift and Kotlin mobile validators executable, not merely generated
   artifacts.
5. Add a real execution proof that cryptographic endpoint-only decryption is
   earned before claiming relay blindness.

## 15. CI Debt

Track separately from milestone work:

- GitHub reports that JavaScript actions running on Node 20 will be forced to
  Node 24 by 2026-06-16 and Node 20 support removed on 2026-09-16. Audit pinned
  action SHAs and update where needed.
- Existing lint warnings remain in unrelated baseline files including
  `src/sandbox/manifest.ts`, `src/hooks/engine.ts`,
  `src/daemon/kairos-app-server-bridge.ts`, and
  `src/computer-use/cua-driver-backend.ts`.
- Serena onboarding currently errors because
  `.serena/memories/memory_maintenance.md` is absent. Serena symbol reads still
  work; do not commit generated `.serena/` cache files.
- Hosted Windows PR #46 exposed a cold-start timeout in the existing CLI
  affordance test. `tests/cli/affordances-command.test.ts` now uses a
  Windows-only 60-second timeout; the hosted replacement run passed.

## 16. Exact Resume Procedure

1. Read `docs/specs/2026-05-31-wotann-goal.md`.
2. Read this handoff.
3. Run `git status --short --branch`, `git worktree list --porcelain`,
   `git fetch origin main`, `git log --oneline -8 origin/main`, and
   `npm view wotann version`.
4. Verify main protection includes one required approving review.
5. Run `npm run prove:relay-envelope` and preserve its explicit crypto
   limitation.
6. Re-read `.research-cmdcenter/TECHNOLOGY.md` G5-G7 and the M3 design and plan.
7. Re-verify the M3 in-tree paths listed above.
8. Continue the M3 endpoint-crypto library evaluation and second-slice
   `spec -> plan -> TDD` work. Do not deploy a relay or claim relay blindness
   before a real endpoint-only decryption proof exists.

Reality wins over this handoff if the repository has moved. Re-verify cheap,
drift-prone facts before acting.
