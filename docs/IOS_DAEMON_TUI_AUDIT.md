# iOS, Daemon, and TUI Audit Worklog

Last updated: 2026-05-05

## Scope

- Focus only on the iOS app, daemon, and TUI.
- Ignore desktop app UI for now, except shared daemon contracts needed by iOS.
- No runtime mock/demo data in the iOS app. Preview-only SwiftUI sample data is acceptable; anything visible in the running app must come from real local state or daemon RPC.

## Verified Runtime Findings

- Local LAN pairing can detect the daemon and reach the first-run success flow without scanning QR.
- Bonjour can surface hosts as `10.0.0.112%en0`; the iOS WebSocket URL path failed until host scope suffixes were normalized.
- The old iOS pairing flow paired successfully but discarded the daemon `authToken`, causing most post-pairing RPCs to fail as unauthorized.
- The Home Ask composer created a local conversation with a user message and switched to Chat, but it did not dispatch the prompt to the daemon. This made the UX look like a sent prompt while no response could arrive.
- The daily briefing card was rendering a "Good Morning" report from zero/default values. That is misleading and has been changed to hide unless real briefing content exists.
- Daemon paired-device records persisted across restart, but session auth tokens did not. After a daemon restart the iOS app could open the WebSocket, then `status`/`chat.send` failed as `unauthorized`, making the app flash between connected and not connected.
- Provider discovery itself works: local discovery sees the same peer-CLI/local providers the TUI can use. The iOS "No providers configured" response came from the daemon-hosted `WotannRuntime` being constructed but not initialized before companion/RPC callers used it, leaving `infra` null.

## Changes In Flight

- Daemon exposes `pair.offer` as an auth-exempt RPC for detected local clients.
- Daemon Bonjour TXT now includes a fresh one-time `requestId`, `pin`, and `expiresAt` when metadata is available.
- iOS direct Connect now:
  - uses Bonjour TXT offer if available,
  - otherwise connects to the detected daemon and requests `pair.offer`,
  - then runs normal pairing and stores the returned `authToken`.
- iOS `RPCClient` bootstrapping methods bypass the offline guard and skip auth injection.
- iOS host normalization strips `%interface` suffixes before WebSocket URL construction.
- iOS composer paths are being converted to `PendingDispatch` so `ChatViewModel.sendMessage()` performs the real daemon RPC.
- Daemon auth tokens are now persisted in `~/.wotann/companion-auth-tokens.db` as token hashes plus session metadata, so paired iOS clients survive daemon restarts.
- iOS now treats `unauthorized` from an already-paired daemon as a stale local session and refreshes the one-tap pairing offer before retrying chat sends.
- Daemon startup now creates one runtime initialization promise, starts provider discovery once, and passes that promise into the IPC and iOS companion handlers so `query`, `chat.send`, and `config.sync` share the same initialized runtime instead of racing empty provider state.
- Provider switching now updates both `ProviderService` and the active `WotannRuntime` session so TUI/RPC/iOS provider state does not diverge after a switch.
- Daemon provider fallback now treats quota/rate-limit text such as "You've hit your limit" as a provider failure, even when the user explicitly selected that provider. The selected provider remains sticky for ordinary errors, but quota exhaustion unlocks the configured fallback chain and the runtime adopts the provider that actually answered so TUI and iOS sync the same active provider.
- Daemon provider fallback now also treats provider timeouts, aborted requests, refused sockets, reset sockets, fetch failures, network errors, and missing response bodies as fallback-eligible. This covers the live iOS case where Ollama accepted the selected model but produced no chunks.
- Ollama chat requests now have a bounded first-response timeout (`WOTANN_OLLAMA_CHAT_TIMEOUT_MS`, default 30s) so a stuck local model does not leave iOS streams running forever.
- Runtime semantic routing now receives discovered model ids instead of provider ids, and runtime/model arbitration validates provider/model pairs before sending a request. This fixes the bad `model: "anthropic"` request being sent to Ollama.
- Ask composer provider/model chips are real daemon-backed picker menus. They read `AppState.availableProviders`, show configured providers/models dynamically, update `providers.switch`, and pass the selected provider/model through `chat.send`.
- iOS stream handling now captures the provider/model that actually answered and updates assistant metadata plus conversation/app state. If fallback answers via `codex/codexspark`, Chat shows that rather than pretending the answer came from the original provider.
- Runtime no longer prepends daemon-lifetime wall-clock budget warnings to ordinary user prompts. A long-lived daemon was eventually injecting `TIME BUDGET CRITICAL ... Remaining: 0 seconds` into normal iOS/TUI requests.
- ECDH key-exchange responses now use a canonical `publicKey` field with `serverPublicKey` kept as an alias. iOS accepts both fields and records concrete key-exchange failures instead of logging `unknown`.
- Encrypted RPC framing is intentionally disabled on iOS until the daemon can decrypt binary AES-GCM WebSocket frames and encrypt replies. The app remains functional over plaintext local RPC instead of entering a half-encrypted state that breaks every request.

## Latest Verification

- `npm run typecheck` passed after the runtime/provider changes.
- `npx vitest run tests/unit/agent-bridge.test.ts tests/unit/runtime.test.ts tests/daemon/kairos-rpc-provider-switch.test.ts tests/daemon/kairos-rpc-security.test.ts tests/daemon/kairos-rpc.test.ts tests/desktop/companion-server.test.ts tests/ui/agent-tools.test.ts tests/hooks/archive-preflight-guard.test.ts` passed: 8 files, 88 tests.
- iOS simulator build/run passed for project `ios/WOTANN.xcodeproj`, scheme `WOTANN`, bundle `com.wotann.ios2`.
- Simulator accessibility verification showed Ask provider/model controls as `AXPopUpButton` with `Provider: Ollama (Local)` and `Model: gemma4:latest`.
- Provider menu was populated from daemon state with `Ollama (Local)`, `ChatGPT (Codex)`, and `Anthropic`.
- Live iOS send after daemon restart created `.wotann/streams/stream-1777948822279.json` with clean options: `prompt: "Reply with exactly: clean dynamic send"`, `provider: "ollama"`, `model: "gemma4:latest"`.
- That live stream completed through fallback with `provider: "codex"`, `model: "codexspark"`, and `partialContent: "clean dynamic send"`. The Chat UI rendered the response and displayed the actual fallback model metadata.
- The failing live trial `Open the downloads folder in a new finder window` did not execute because Codex emitted a textual XML `<tool_call>` block for `Bash` instead of a native provider tool event. The bridge only parsed text tool calls for providers without native tool support, so the daemon stored the XML as assistant text and reported `toolCalls: 0`.
- The text-tool bridge now parses tool-shaped text even for native-tool providers whenever runtime tools are registered. It accepts the observed `<args><command>...</command></args>` shape and emits structured `tool_use` chunks instead of leaking raw XML into iOS/TUI chat.
- The bridge now also holds split tool-call prefixes across tiny text deltas. A live Codex stream split the first `<tool_call>` marker enough that the previous buffer leaked the raw XML before parsing; a char-by-char regression test now covers that case.
- Explicit textual tool XML is now parsed even if the provider turn did not receive a native tool schema list. Live daemon evidence showed `tools` could be absent at the bridge boundary while Codex still emitted `<tool_call>` blocks; those blocks now become runtime tool attempts and then pass through the runtime safety policy.
- Runtime now executes safe desktop `Bash` open commands through the daemon desktop route table. `open ~/Downloads` maps to `executeDesktopAction({ action: "open-path", params: { path: "~/Downloads" } })`; arbitrary Bash remains blocked from remote execution.
- `computer_use` is no longer only advertised. Runtime dispatches screenshot, click, type, read_screen, open_path, open_url, and open_app actions through shared desktop routes.
- Desktop route table now includes `open-path`, `click`, and `type`, with validation that rejects empty paths/text and invalid coordinates before invoking OS controls.
- Daemon stream events now preserve `toolName`, `toolInput`, and `toolCallId` on `stream.tool_use` for both `query` and iOS `chat.send`, so iOS can render/understand tool events instead of receiving only generic content text.
- Thin TUI stream handling now accepts the daemon's real `stream.text` / `stream.done` / `stream.tool_use` method names instead of only the stale legacy `stream` method.
- Thin TUI RPC auth now sends the session token as `params.authToken`, matching the daemon IPC gate. The previous `_meta.token` placement was rejected as `unauthorized`.
- Thin TUI now reads `~/.wotann/session-token.json` by default, so `wotann --thin` can authenticate without callers manually injecting a token.
- Thin TUI streaming calls now resolve on `stream.done`; daemon IPC streams events but does not send a separate JSON-RPC terminal response, which previously left thin callers hanging after the visible answer finished.
- Thin client `disconnect()` now destroys the IPC socket after ending it so short-lived daemon commands do not keep the Node process alive.
- Live daemon verification after restart created `.wotann/streams/stream-1777979913935.json` for the same failing prompt. It contains `[Bash] Opened /Users/gabrielvuksani/Downloads`, no raw tool XML in the persisted partial content, and the turn event recorded `toolCalls: 1`.
- Live thin-client verification with `Reply with exactly: thin done check` received `stream.text` chunks followed by `stream.done` and returned instead of hanging.
- Focused verification passed: `npm run typecheck` and `npx vitest run tests/unit/agent-bridge.test.ts tests/unit/runtime.test.ts tests/unit/runtime-bash-desktop.test.ts tests/unit/platform-bindings.test.ts tests/unit/thin-client.test.ts tests/providers/tool-parsers-session4.test.ts tests/daemon/kairos-rpc-provider-switch.test.ts tests/daemon/kairos-rpc-security.test.ts tests/daemon/kairos-rpc.test.ts tests/desktop/companion-server.test.ts tests/ui/agent-tools.test.ts tests/hooks/archive-preflight-guard.test.ts` (12 files, 130 tests).
- iOS simulator build passed again with `xcodebuild -project ios/WOTANN.xcodeproj -scheme WOTANN -configuration Debug -destination 'platform=iOS Simulator,id=84082EAA-0111-433B-9D86-79586A0195E5' build`.

## Remote Access Research

Requirement: iOS must work when the phone and daemon are not on the same WiFi, without paid infrastructure.

Options reviewed:

1. Supabase Realtime Broadcast
   - Official docs describe Realtime as globally distributed channels for sending/receiving messages between clients.
   - Free plan limits from Supabase docs: 200 concurrent connections, 100 messages/sec, 100 channel joins/sec, 100 channels/connection, 256 KB broadcast payload size.
   - Supabase free plan has two free projects; Realtime messages have a free quota.
   - Fit: best for this repo because daemon and iOS already contain Supabase relay skeletons.
   - Caveat: payload size means large screen frames/files must not go through this path; use it for RPC/control/stream text and small metadata only.

2. Tailscale
   - Official pricing says Personal is free forever with unlimited user devices and up to 6 users.
   - Fit: excellent user-managed private network fallback.
   - Caveat: requires user to install/sign into Tailscale on the Mac and iPhone; not a built-in app experience.

3. Cloudflare Tunnel
   - Official docs say Tunnel creates outbound-only encrypted connections and is available on all plans.
   - Cloudflare docs say proxied WebSockets are supported without additional configuration.
   - Fit: good for a user-owned stable hostname.
   - Caveat: requires Cloudflare account/domain or Zero Trust setup; publishing a private daemon as a public hostname needs extra auth hardening.

4. WebRTC direct peer-to-peer
   - Official WebRTC docs note TURN is required in many cases because direct sockets are often impossible outside the same LAN.
   - Fit: attractive for direct connections.
   - Caveat: a reliable TURN relay is not truly free unless self-hosted, and self-hosting needs a public server. Not the fastest free path here.

Recommended remote path: Supabase Realtime Broadcast as the built-in free Remote Bridge, with optional Tailscale/Cloudflare as advanced user-managed alternatives.

Sources:

- Supabase Realtime overview: https://supabase.com/docs/guides/realtime
- Supabase Broadcast docs: https://supabase.com/docs/guides/realtime/broadcast
- Supabase Realtime limits: https://supabase.com/docs/guides/realtime/rate-limits
- Supabase billing/free plan: https://supabase.com/docs/guides/platform/billing-on-supabase
- Tailscale pricing: https://tailscale.com/pricing
- Cloudflare Tunnel docs: https://developers.cloudflare.com/tunnel/
- Cloudflare WebSockets docs: https://developers.cloudflare.com/network/websockets/
- WebRTC TURN docs: https://webrtc.org/getting-started/turn-server

## Remote Bridge Design Direction

Transport:

- Add a relay transport beside the local WebSocket transport, not inside SwiftUI views.
- Local WebSocket remains preferred whenever available.
- If local reconnect fails, iOS connects to Supabase Realtime and marks connection mode as `Remote`.
- Daemon maintains an outbound Supabase Realtime channel while relay is configured.

Channel and credentials:

- TUI owns setup: `wotann relay configure`, `wotann relay status`, `wotann relay test`, `wotann relay disable`.
- Store relay config in `~/.wotann/relay.json`.
- `config.sync` passes relay config to paired iOS clients.
- Do not hardcode Supabase credentials.

Wire envelope:

- `rpc-request`: iOS to daemon, includes request id, method, params, auth token, timestamp, nonce.
- `rpc-response`: daemon to iOS, includes matching request id, result/error.
- `rpc-event`: daemon to iOS, forwards existing stream events such as `stream.text`, `stream.done`, and `stream.error`.
- All payloads should be encrypted before leaving the device. Supabase should only see opaque blobs plus channel metadata.

Daemon bridge:

- Subscribe to `rpc-request` relay messages.
- Validate session auth token exactly like WebSocket RPC.
- Dispatch into the existing companion/KAIROS RPC handler.
- Publish `rpc-response` and stream events back over the relay.

iOS bridge:

- `RPCClient` should route through a transport abstraction:
  - local WebSocket transport when connected,
  - relay transport when local is unavailable and relay is configured.
- Pending request continuations must work the same over both transports.
- UI should show "Remote Bridge" honestly, including last relay error if setup is missing or failed.

Security:

- Relay is not a pairing bypass. Device must already be paired and have a valid session token.
- Relay channel id must be unguessable or paired-device scoped, not just a short prefix.
- Add replay protection with timestamp and nonce cache.
- Keep payload size limits explicit and fail loudly for unsupported large transfers.

## Immediate Work Queue

1. Continue removing or hiding misleading mock-like iOS runtime surfaces.
2. Expand provider/state parity tests across TUI, daemon RPC, and iOS `config.sync` snapshots.
3. Implement Remote Bridge in a separate approved pass using the Supabase design above.
4. Decide whether full TUI should default to daemon-backed mode when a daemon is running. Current full TUI still creates its own in-process runtime; thin TUI uses daemon IPC.
