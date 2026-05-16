# RPC Deletion Audit — Final Report (2026-05-16)

## Verdict

**10 of 33 deletions were WRONG** and have been restored to `src/daemon/kairos-rpc.ts` with explicit `// RESTORED-FROM-360272d (rationale + concrete caller)` annotations.

The other 23 deletions remain confirmed correct.

## Methodology error caught

Commit `360272d`'s triage searched for direct JSON-RPC call strings (e.g. `client.send("companion.devices")`) but missed the desktop architecture indirection:

```
React UI → Tauri command (camelCase: getCompanionDevices)
        → Rust ipc_client (desktop-app/src-tauri/src/commands.rs)
        → JSON-RPC method (dotted: companion.devices)
```

The audit replicated by batch-grepping `desktop-app/src-tauri/src/commands.rs` for `"<method>"` string literals. Every Tauri command that wraps a JSON-RPC call appears there.

## RESTORED (10 — bugs that would have broken desktop UI)

| Method | Caller chain | Severity |
|---|---|---|
| `clipboard.read` | Tauri `clipboard_read` → useTauriCommand hook | HIGH — clipboard surface |
| `companion.devices` | Tauri `get_companion_devices` → SettingsView + PairingView | HIGH — paired-device list |
| `companion.sessions` | Tauri `get_companion_sessions` → RemoteControlView | HIGH — live session list |
| `companion.session.end` | Tauri `end_companion_session` → RemoteControlView | HIGH — terminate button |
| `companion.unpair` | Tauri `unpair_companion_device` → PairingView | HIGH — unpair button |
| `connectors.save_config` | Tauri `connector_save_config` → ConnectorConfigForm | HIGH — channel config persist |
| `connectors.test` | Tauri `connector_test_connection` → ConnectorConfigForm | HIGH — connector health probe |
| `skills.search` | Tauri `search_skills` → SkillsTab + CommandPalette + engine | HIGH — skill search (silent fail) |
| `proofs.reverify` | Tauri `proofs_reverify` (commands.rs) | MED — re-verification flow |
| `shell.precheck` | Documented defence-in-depth surface (Rust commentary) | MED — security contract |

All restored verbatim from `git show 360272d^:src/daemon/kairos-rpc.ts`.

## CONFIRMED DELETIONS (23 — truly dead, no callers anywhere)

These have NO callers in `src/`, `tests/`, `desktop-app/`, `ios/`, `companion-server/`, or `scripts/`:

`action.check`, `action.pending`, `agents.workspace`*, `automations.status`, `completion.accept`, `computer.driver.observe`, `cron.status`, `feedback.record`, `files.impact`, `local.status`, `lsp.outline`, `lsp.refs`, `lsp.rename`*, `memory.searchUnified`, `models.pull`, `providers.import`, `providers.list.legacy`, `search.parallel`, `session.resume`*, `session.rewind`, `snippet.count`, `terminal.suggestions`, `triggers.load`

\* `agents.workspace` and `session.resume` appear as **subtitle labels** in `desktop-app/src/components/palette/CommandPalette.tsx`, but the actual `action: () => setView(...)` doesn't make an RPC call — the labels are documentation-style strings. The palette items are misleading-but-functional; the deletion is technically correct. The palette should be updated to either wire the action or remove the misleading subtitle (defer to follow-up).

\* `lsp.{outline,refs,rename}` appear in `src/ui/App.tsx` and `src/core/runtime-tool-dispatch.ts` but those are JavaScript method calls on an `LSPManagerDep` typed object (not RPC strings). True negatives.

## Net effect

- Handler count: 317 (pre-triage) → 284 (after wrong deletes) → 294 (after restores)
- Truly removed: 23 dead handlers (a real cleanup)
- Code complexity: src/daemon/kairos-rpc.ts went from 11,850 to ~10,930 LOC

## Lessons

1. **Search the Rust proxy layer** when triaging RPC handlers in WOTANN. The Tauri command surface is not just camelCase variants of the RPC names — it's an explicit proxy that calls them.
2. **The dotted-name string in `commands.rs`** is the only reliable indicator that a method is wired to the desktop.
3. **Comment references count for documented-defence handlers** (e.g. `shell.precheck`) even when there's no direct caller. The security contract IS the call site.
