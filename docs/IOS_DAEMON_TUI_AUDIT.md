# iOS, Daemon, and TUI Audit Worklog

Last updated: 2026-05-06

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

## Implemented Wiring Changes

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
- Supabase relay code has been removed from the daemon, iOS networking, Xcode target, and keychain relay storage. Remote access is now a direct daemon WebSocket contract advertised through `pair.offer` and `config.sync`.
- The free off-WiFi implementation is Tailscale-first: the daemon advertises detected 100.64.0.0/10 tailnet IPv4 addresses and also accepts persisted `~/.wotann/remote-access.json`, `~/.wotann/wotann.yaml`, or `WOTANN_COMPANION_REMOTE_URL` configured `wss` endpoints.
- iOS onboarding and pairing now explain remote access before pairing. Settings shows Remote Access as `Off-WiFi Ready` or `Remote Setup Required`, lists daemon-advertised endpoints, and provides the Tailscale/configured-URL setup path when no endpoint exists.
- The iOS Home screen now exposes Desktop Control as a first-class computer-use entry point instead of hiding those capabilities behind chat-only affordances.
- Shared computer-use routes now cover screenshot, open path, click, cursor move, mouse down/up, drag, scroll, typing, key combos, clipboard, and screen-size. iOS `screen.capture`, `screen.input`, and `screen.keyboard` use the same route table as daemon/TUI desktop actions.
- The TUI has a Computer panel and `/computer` command that show detected desktop-control tools and the daemon action surface.
- The TUI model picker now refreshes provider model catalogs through live runtime adapters instead of tokenless static discovery, keeping provider/model state dynamic.
- NVIDIA API is a first-class provider using the OpenAI-compatible NIM endpoint and `NVIDIA_API_KEY` / `NGC_API_KEY` discovery.
- Hugging Face router uses the OpenAI-compatible router base URL, and the iOS on-device AI screen now has a Hugging Face local model picker with persisted selection.
- Voice input now avoids starting two audio engines for one-shot capture, uses a play-and-record session, and fails with a clear microphone-unavailable error when the simulator/device has no usable audio input instead of surfacing CoreAudio `-10851`.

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
- Supabase relay code was removed from daemon startup, companion config sync, iOS networking, the iOS Xcode target, and keychain relay storage. The remaining `supabase` strings are unrelated generic DB/auth provider options.
- Remote access is now daemon-owned through `remoteEndpoints` returned by `pair.offer` and `config.sync`; iOS persists those endpoints on the paired device and TUI/link output prints them when present.
- The implemented free off-WiFi path is direct remote WebSocket over Tailscale when a 100.64.0.0/10 tailnet address is present, plus an explicit configured URL via `~/.wotann/remote-access.json`, `~/.wotann/wotann.yaml`, or `WOTANN_COMPANION_REMOTE_URL` for user-managed `wss` bridges such as Cloudflare Tunnel.
- Focused remote/fallback verification passed: `npm test -- tests/unit/agent-bridge.test.ts tests/desktop/companion-server.test.ts`, `npm run typecheck`, and `npm run build`.
- iOS simulator build passed after the remote-endpoint migration. The simulator connected to the repaired daemon and Settings showed Remote Access as `Local only`, which is expected when no Tailscale address or configured remote URL is available.
- Full focused verification for this pass passed: `npm test -- tests/desktop/companion-server.test.ts tests/unit/platform-bindings.test.ts tests/daemon/kairos-rpc.test.ts tests/unit/discovery.test.ts tests/providers/long-tail-providers.test.ts tests/providers/preset-library.test.ts tests/unit/fallback-chain.test.ts tests/unit/agent-bridge.test.ts` (8 files, 139 tests).
- TypeScript verification passed with `npm run typecheck`.
- Production bundle verification passed with `npm run build`.
- iOS simulator build and run passed for scheme `WOTANN` from `ios/WOTANN.xcodeproj`; bundle `com.wotann.ios2` launched on simulator `84082EAA-0111-433B-9D86-79586A0195E5`.
- Diff hygiene passed with `git diff --check`.

## Remote Access Research

Requirement: iOS must work when the phone and daemon are not on the same WiFi, without paid infrastructure.

Options reviewed:

1. Tailscale
   - Official pricing lists the Personal plan as free forever, with unlimited user devices and up to 6 users.
   - Fit: best zero-cost off-WiFi path for this app because it keeps the daemon private, avoids public inbound ports, and lets iOS talk to the same WebSocket RPC server over a tailnet IP.
   - Caveat: the Mac and iPhone must both have Tailscale installed and signed into the same tailnet. The current implementation auto-detects 100.64.0.0/10 tailnet IPv4 addresses; MagicDNS hostname publishing can be added later if the local Tailscale CLI/API is available.

2. Cloudflare Tunnel or another user-managed secure URL
   - Official Cloudflare docs describe Tunnel as outbound-only from the origin to Cloudflare, and Cloudflare Network docs say proxied WebSockets are supported without extra configuration.
   - Fit: good optional bridge for a user-owned stable `wss` hostname, especially when the user wants a URL rather than requiring Tailscale on every client.
   - Caveat: it can expose the daemon behind a public hostname, so it should stay opt-in through persisted remote-access config or `WOTANN_COMPANION_REMOTE_URL` and should use `wss` plus the existing pairing/session token gate.

3. WebRTC direct peer-to-peer
   - Official WebRTC docs say most WebRTC apps need a relay server because a direct socket is often impossible outside the same local network.
   - Fit: attractive in theory for direct connections.
   - Caveat: reliable NAT traversal means TURN, and a reliable TURN relay is not truly free unless self-hosted on a public server. That makes it a worse first implementation than Tailscale/direct WebSocket.

4. Supabase Realtime relay
   - Removed. The old repo skeleton did not actually dispatch incoming relay RPC to the daemon, the TUI had no real relay configuration path, and making a third-party broker safe would require separate end-to-end envelope encryption, replay protection, and payload sizing.
   - Fit after review: worse than direct private-network WebSocket for this product because it adds an external broker without fixing the core RPC path.

Recommended remote path: direct daemon WebSocket over Tailscale first, with optional configured `wss` endpoint through `~/.wotann/remote-access.json`, `~/.wotann/wotann.yaml`, or `WOTANN_COMPANION_REMOTE_URL`. No Supabase relay.

Sources:

- Tailscale pricing: https://tailscale.com/pricing
- Tailscale MagicDNS: https://tailscale.com/kb/1081/magicdns
- Cloudflare Tunnel docs: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/
- Cloudflare WebSockets docs: https://developers.cloudflare.com/network/websockets/
- WebRTC TURN docs: https://webrtc.org/getting-started/turn-server

## Remote Bridge Design Direction

Transport:

- Local WebSocket remains preferred whenever available.
- Daemon publishes remote endpoint candidates in `pair.offer` and `config.sync`.
- Endpoint candidates come from detected Tailscale 100.64.0.0/10 addresses, persisted remote-access config, and optional `WOTANN_COMPANION_REMOTE_URL`.
- iOS connection order is local stored host, Bonjour rediscovery, then remote endpoints. Remote success marks connection mode as `Remote Bridge`.
- The same `RPCClient` request path is used for local and remote WebSocket transports, so chat, config sync, streams, and provider switching do not fork into separate feature paths.

TUI and daemon surface:

- `wotann link` prints remote endpoints when the daemon can advertise them.
- `/link` in the TUI prints the same remote endpoint list.
- There is no `~/.wotann/relay.json` path and no Supabase credential setup.

iOS bridge:

- Pairing stores `remoteEndpoints` with the paired device.
- Settings shows Remote Access as `Remote Setup Required` until the daemon advertises at least one remote endpoint.
- The offline screen no longer replaces the whole app while paired; connection state is surfaced as a non-blocking health banner and actions call `ensureConnectedForRequest()` before failing.

Security:

- Remote access is not a pairing bypass. Device must already be paired and have a valid daemon session token.
- Tailscale handles network privacy for `ws` tailnet connections.
- Configured public endpoints should use `wss`; if a user chooses a public bridge, the daemon still enforces the same auth token checks as local WebSocket RPC.

## Current Operational Notes

1. Same-WiFi pairing remains automatic through Bonjour plus `pair.offer`; QR scanning is no longer the only path.
2. Off-WiFi access is ready when the daemon can advertise either a Tailscale 100.x address or a configured remote URL; otherwise iOS reports `Remote Setup Required` and shows the setup path.
3. Remote access is not a pairing bypass. Every local or remote endpoint still uses the paired-device session token gate.
4. Provider/model state is daemon-owned and shared through `config.sync`, provider switching, runtime fallback, and the TUI model picker.
5. Computer-use controls are daemon-owned and shared by iOS RPC, runtime tool dispatch, and TUI visibility.
