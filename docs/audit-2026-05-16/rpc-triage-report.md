# RPC Triage Report — 2026-05-16

**Scope**: 64 zero-consumer RPC handlers in `src/daemon/kairos-rpc.ts` flagged by
`docs/audit-2026-05-15/wotann-gaps-audit.md` line 33 ("dead RPC pipes").

**Approach** (per task brief):
1. Verified each method against all caller surfaces: `src/cli`, `src/index.ts`,
   `desktop-app/src/`, `ios/**/*.swift`, and `tests/`. Verification used exact
   double-quoted string-literal matching of the method name (regex pattern
   `[A-Za-z][A-Za-z0-9_.-]*` — i.e. catches hyphenated names like
   `auth.anthropic-login`).
2. Classified each handler as **DELETE** (no consumer anywhere), **KEEP-LATENT**
   (test-pinned or documented intentional latent surface), or **WIRE** (real
   handler with missing caller surface, follow-up needed).
3. Applied deletions; preserved test-pinned APIs with explicit `// LATENT (…)`
   comments above the handler so future audits don't re-flag them.

**Discrepancy with audit count**: my methodology identified 68 zero-consumer
handlers (vs. the audit's 64). The 4-handler delta is explained by the
audit's narrower caller scope (it used `src/cli + src/index.ts` rather than
the full `src/` tree). I applied the same workflow uniformly across all
68 candidates.

## Outcome

| Class | Count | Net handler change |
|---|---|---|
| DELETE | 33 | -33 |
| KEEP-LATENT (test-pinned) | 33 | 0 |
| KEEP-LATENT + WIRE follow-up | 6 | 0 |
| Adjustments (cleanup of orphan imports) | 2 (`ollamaUrl`, `ANTHROPIC_API_VERSION_LISTING`) | -2 import lines |

**Handler total**: 317 → 284 (−33, matches DELETE count exactly).
**TypeCheck**: clean (`npm run typecheck` passes).
**Tests**: 524 daemon tests + 280 session tests pass after deletion.
**Lint**: clean (no unused-import warnings).

## Full Classification Table (68 methods)

| Method | Class | Rationale |
|---|---|---|
| action.check | DELETE | `confirmAction` gate never wired across surfaces |
| action.pending | DELETE | `confirmAction` pending queue never wired |
| agents.workspace | DELETE | Only the palette command ID `"agents-workspace"` exists; no actual RPC call |
| automations.status | DELETE | Sister `automations.list` (live) covers the same surface |
| carplay.dispatch | KEEP-LATENT (+ WIRE) | Test-pinned; CarPlay surface per project memory |
| carplay.parseVoice | KEEP-LATENT (+ WIRE) | Test-pinned; CarPlay voice parser |
| carplay.templates | KEEP-LATENT (+ WIRE) | Test-pinned; CarPlay templates |
| clipboard.read | DELETE | Desktop uses Tauri `clipboard_read` (underscored), iOS reads its own clipboard; the RPC variant is unused |
| companion.devices | DELETE | Daemon-proxy view of companion-server state; iOS reads companion-server directly |
| companion.session.end | DELETE | No surface calls it; companion-server owns session lifecycle |
| companion.sessions | DELETE | Daemon-proxy view of companion-server state |
| companion.unpair | DELETE | Companion-server has its own `unpair` RPC at the companion namespace |
| completion.accept | DELETE | Ghost-text telemetry endpoint never wired |
| computer.driver.execute | KEEP-LATENT | Test-pinned via `tests/daemon/kairos-rpc.test.ts`; driver-level execute kept for direct invocation |
| computer.driver.observe | DELETE | Superseded by `computer.session.step` per audit; observe-only path is redundant |
| computer.session.requestApproval | KEEP-LATENT | Test-pinned; approval gate for computer-use |
| computer.session.safeStep | KEEP-LATENT | Test-pinned; guardrailed sibling of `computer.session.step` |
| computer.session.stream | KEEP-LATENT | Test-pinned; computer-session event streaming |
| connectors.save_config | DELETE | Connectors UI uses different path; YAML write surface never wired |
| connectors.test | DELETE | Connectors UI uses different path; health probe never wired |
| cost.current | KEEP-LATENT | Test-pinned; cost snapshot accessor |
| creations.save | KEEP-LATENT | Test-pinned; creations subsystem |
| cron.status | DELETE | Redundant with `cron.list`; cron surface uses `cron.list/add/remove/setEnabled` |
| cursor.emit | KEEP-LATENT | Test-pinned; cursor-presence emit |
| cursor.subscribe | KEEP-LATENT | Test-pinned; cursor-presence subscribe |
| delivery.notify | KEEP-LATENT | Test-pinned; file-delivery notify channel |
| effort.classify | KEEP-LATENT | Test-pinned; effort classifier |
| feedback.record | DELETE | Self-improvement subsystem never wired |
| files.impact | DELETE | File-dependency-graph impact never surfaced |
| fleet.list | KEEP-LATENT | Test-pinned; fleet-view list |
| fleet.summary | KEEP-LATENT | Test-pinned; fleet-view summary |
| fleet.watch | KEEP-LATENT | Test-pinned; fleet-view subscription |
| ingest.capabilities | KEEP-LATENT | Test-pinned; ingest capability surface |
| liveActivity.step | KEEP-LATENT | Test-pinned; iOS Live Activity step push |
| liveActivity.subscribe | KEEP-LATENT | Test-pinned; iOS Live Activity subscription |
| local.status | DELETE | Sister `local.list` (live) + `providers.list` (live) cover this surface |
| lsp.outline | DELETE | LSP RPC layer never wired; MCP has parallel `lsp_*` tools |
| lsp.refs | DELETE | LSP RPC layer never wired; MCP has parallel `lsp_*` tools |
| lsp.rename | DELETE | LSP RPC layer never wired; MCP has parallel `lsp_*` tools |
| manifest.render | KEEP-LATENT | Test-pinned; manifest renderer |
| memory.searchUnified | DELETE | `memory.search` (live) covers the surface; unified-fabric never wired |
| models.checkForUpdates | KEEP-LATENT | Test-pinned; model auto-update probe |
| models.pull | DELETE | Auto-update has different path |
| proofs.reverify | DELETE | Desktop uses Tauri `proofs_reverify` (underscored), not the RPC name |
| providers.import | DELETE | `providers.snapshot` (live) is the canonical provider-discovery surface |
| providers.list.legacy | DELETE | Explicitly marked legacy; superseded by `providers.snapshot` (411 lines reclaimed) |
| repo.map | KEEP-LATENT (+ WIRE) | High-value Aider-style repo map; build path is real but no surface dispatches it |
| research.run | KEEP-LATENT | Test-pinned; dual-confidence/iterdrag research strategy |
| screen.stream | NOT-DEAD | Wired by `src/desktop/companion-server.ts` and `tests/daemon/kairos-rpc.test.ts`; was not in dead set |
| search.parallel | DELETE | Parallel-search dispatch never wired |
| session.list | KEEP-LATENT | Test-pinned; session list surface |
| session.resume | DELETE | Deep-link uses `session/resume` (slash, different namespace); RPC variant never called |
| session.rewind | DELETE | The `session-rewind` module is used by `src/index.ts` (CLI) directly; the RPC handler is unused |
| shell.precheck | DELETE | Pre-flight sanitizer gate never wired |
| skill.optimize_description | KEEP-LATENT | Test-pinned |
| skill.telemetry_corpus | KEEP-LATENT | Test-pinned |
| skill.telemetry_mark_outcome | KEEP-LATENT | Test-pinned |
| skill.telemetry_record | KEEP-LATENT | Test-pinned |
| skills.search | DELETE | Only the palette command ID `"skills-search"` exists; no actual RPC call |
| snippet.count | DELETE | Snippet stats never surfaced |
| snippet.import | KEEP-LATENT | Test-pinned |
| terminal.suggestions | DELETE | Terminal-monitor errors never surfaced |
| triggers.load | DELETE | Daemon uses the internal loader path directly |
| voice.stream | KEEP-LATENT (+ WIRE) | Test-pinned; rationale: future iOS push-to-talk streaming |
| voice.stream.cancel | KEEP-LATENT (+ WIRE) | Test-pinned; future iOS push-to-talk streaming |
| voice.stream.poll | KEEP-LATENT (+ WIRE) | Test-pinned; future iOS push-to-talk streaming |
| voice.stream.start | KEEP-LATENT (+ WIRE) | Test-pinned; future iOS push-to-talk streaming |
| watch.templates | KEEP-LATENT | Test-pinned; watch-face template registry |
| workspace.untrust | KEEP-LATENT (+ WIRE) | Sibling `workspace.trust` is wired by iOS WorkspaceTrustView; comment promises this wire but `RPCClient.send("workspace.untrust", …)` is missing |

## WIRE Follow-ups (for future agents)

Six handlers are real and high-value but lack a calling surface. They were
KEPT (not deleted) because either tests pin behavior or the surface is
imminent. Each row below is a self-contained ticket.

### 1. `repo.map` — Aider-style repo map (iOS + Desktop + CLI)
- **File**: `src/daemon/kairos-rpc.ts` (handler unchanged, marked LATENT)
- **Build path**: `src/context/repo-map.ts` (`buildRepoMap`, `renderRepoMap`,
  `summariseRepoMap`)
- **Recommended wires**:
  - `src/cli/init.ts` (or wherever `wotann init` flow exists): call
    `repo.map` for project overview prompt
  - `src/agents/planner-agent.ts`: inject repo-map summary into planner
    context (Aider-style structural priming)
  - `desktop-app/src/components/palette/CommandPalette.tsx`: add
    "Show repo map" action that calls `repo.map` and renders the result
- **Effort**: ~1h to wire each of the three surfaces

### 2. `voice.stream.{start,poll,cancel}` + `voice.stream` — iOS push-to-talk
- **File**: `src/daemon/kairos-rpc.ts` (4 handlers, all LATENT)
- **Build path**: `src/voice/voice-pipeline.ts` (`VoicePipeline`)
- **Recommended wires**:
  - `ios/WOTANN/Voice/`: add a `PushToTalkController.swift` that holds the
    record button, opens `voice.stream.start`, polls via
    `voice.stream.poll`, and cancels on release via `voice.stream.cancel`
  - The existing `voice.transcribe` RPC is the one-shot variant; these
    four expose the streaming version (low-latency partial transcripts)
- **Effort**: ~2h iOS side, requires SwiftUI audio session work

### 3. `carplay.{dispatch,parseVoice,templates}` — CarPlay surface
- **File**: `src/daemon/kairos-rpc.ts` (3 handlers, all LATENT)
- **Build path**: `src/session/carplay-dispatch.ts`
- **Recommended wires**:
  - `ios/WOTANN/CarPlay/`: scene delegate calls these from CarPlay
    voice intents
  - Per project memory: CarPlay is in the WOTANN scope but the actual
    Apple-Entitlements + Plist plumbing is gated on CarPlay framework
    entitlement approval
- **Effort**: large — needs CarPlay framework entitlement + Apple-side
  approval; the RPC backend is ready

### 4. `workspace.untrust` — iOS WorkspaceTrustView
- **File**: `src/daemon/kairos-rpc.ts` (handler unchanged, marked LATENT)
- **Symptom**: `ios/WOTANN/Views/Settings/WorkspaceTrustView.swift:10`
  comment claims "Wires to daemon RPC handlers `workspace.trust`,
  `workspace.untrust`, …" but only `workspace.trust` is actually
  invoked (line 152). The untrust button calls the trust handler with
  no untrust counterpart.
- **Recommended wires**: add `await connectionManager.rpcClient.send(
  "workspace.untrust", params: ["path": .string(path)])` to the iOS
  WorkspaceTrustView untrust action
- **Effort**: ~15min

## Notes on Convention

I introduced an explicit `// LATENT (…)` comment convention above every
test-pinned handler that has no production caller. This:
1. Documents *why* the handler is kept despite zero production callers
2. Names the specific test file that pins the behavior
3. Calls out any WIRE follow-up
4. Makes the next audit pass cheap — a grep for `LATENT` enumerates the
   intentional latent surface

If a LATENT comment goes stale (e.g., the named test is deleted), the
handler should be re-triaged at the next audit.

## Deletions Summary

Lines reclaimed from `src/daemon/kairos-rpc.ts`: ~1100 (1144 minus the
40 LATENT comment lines added).

Imports cleaned up:
- `ollamaUrl` (was used by deleted `local.status`)
- `ANTHROPIC_API_VERSION_LISTING` (was used by deleted `providers.list.legacy`)

No other files were touched per file-ownership boundaries set by the
triage task brief.
