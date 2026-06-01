# WOTANN Relay-Blind Channel and Canonical Session/Task Design

**Date:** 2026-06-01
**Status:** Design approved for first-slice TDD planning; crypto library selection pending primary-source review
**Milestone:** 3 of 6
**Depends on:** Verification & Enforcement Core (PR #41, npm `0.5.97`) and deterministic taint substrate (PR #42 + PR #44, npm `0.5.98`)

## 1. Purpose

Build WOTANN's relay-blind cross-surface backbone:

> A user can supervise and approve agent work from another surface while a
> WOTANN-operated relay forwards only opaque frames and cannot decrypt the
> session.

The same milestone defines the canonical immutable-update Session/Task
contract shared by the daemon, desktop cockpit, iOS app, Android companion,
and TUI. The phone receives a filtered low-bandwidth projection rather than
raw workspace contents.

This milestone upgrades existing cross-surface transport. It does not claim
that the current companion WebSocket server is already relay-blind.

## 2. Verified In-Tree Starting Point

The repository already contains useful wires:

| Path | Existing capability | Honest boundary |
|---|---|---|
| `src/session/dispatch/companion-bridge.ts` | translates in-process unified dispatch events into JSON-RPC notifications | closes a real dead-letter gap, but broadcasts plaintext JSON-RPC to connected companion sockets |
| `src/desktop/companion-server.ts` | local TLS WebSocket server, QR/PIN pairing, P-256 ECDH, AES-256 derived device keys, auth tokens, tunnel URL configuration | useful local companion implementation, not a PQXDH + Double-Ratchet relay-blind channel |
| `src/session/computer-session-store.ts` | ordered session events, state transitions, handoff records, optional SQLite persistence | existing source of session truth, but not the complete cross-surface canonical projection |
| `src/api/sse-computer-session.ts` | SSE replay using last event id | reusable resumability precedent |
| `src/daemon/rpc-protocol.json` | shared RPC manifest | generator input already exists |
| `scripts/generate-rpc-protocol.mjs` | generates TypeScript, Swift, Kotlin, and OpenAPI artifacts | extend rather than replace |

The existing companion server file header says communication is
end-to-end-encrypted. Treat that narrowly: it describes the current local
companion exchange. It is not evidence that a WOTANN-operated remote relay is
blind to session plaintext.

## 3. Research Constraints

Primary in-tree research:

```text
.research-cmdcenter/TECHNOLOGY.md       # G5-G7
.research-cmdcenter/COMPETITORS.md      # relay and competitor intake
.research-cmdcenter/STRATEGY_AND_WOTANN.md
```

Required protocol shape from the checked-in corpus:

- TLS-to-relay remains the routing layer.
- Per-frame AEAD is a second layer. The relay never receives decryption keys.
- Pairing uses a QR pre-shared secret, Noise `IKpsk2`, two-sided SAS
  confirmation, and TOFU pinning.
- Per-device-pair messaging uses an asynchronously safe, reviewed ratcheting
  construction. The corpus names PQXDH plus Double Ratchet as the baseline.
- Each paired relationship gets its own static identity. Do not silently share
  one device static key across relationships.
- Default remote transport is outbound-only WSS to a thin relay. Transport
  adapters may later carry the same opaque frames over `tsnet`.
- Resume uses monotonic sequence numbers, a bounded append-only replay ring,
  and last-seen sequence. Gaps trigger a full projection resync.
- APNs is wake-only. Plaintext session payloads do not ride push.

Do not invent cryptography. Crypto implementation begins only after a
primary-source review of maintained libraries, platform bindings, and their
security assumptions.

### 3.1 Primary-Source Refresh (2026-06-01)

The live primary sources refine the corpus:

- Signal's [Double Ratchet specification](https://signal.org/docs/specifications/doubleratchet/)
  is revision 4 dated 2025-11-04. It now includes Sparse Post-Quantum Ratchet
  and Triple Ratchet sections and recommends evaluating the ML-KEM Braid for
  hybrid post-quantum security.
- Signal's [PQXDH specification](https://signal.org/docs/specifications/pqxdh/)
  remains relevant for asynchronous bootstrap, but it is not the whole modern
  ratcheting story.
- Signal's [Sesame specification](https://signal.org/docs/specifications/sesame/)
  is the relevant asynchronous session-management reference. It explicitly
  calls for bounded loops, bounded storage, and transactional error handling.
- Mozilla's [pairing architecture](https://mozilla.github.io/ecosystem-platform/explanation/pairing-flow-architecture)
  confirms the direct-scan QR-PSK precedent: the channel server proxies
  messages but lacks the PSK, enforces two channel connections, and cannot
  decrypt the paired exchange. WOTANN's Noise `IKpsk2` design is a WOTANN
  design choice inspired by that precedent, not Mozilla's protocol.
- Cloudflare's [WebSocket Hibernation documentation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
  confirms that hibernation resets in-memory state and requires
  `serializeAttachment` / `deserializeAttachment` for connection-associated
  restoration.
- Cloudflare's [Durable Objects pricing example](https://developers.cloudflare.com/durable-objects/platform/pricing/)
  confirms the modeled `$10.00` monthly hibernation example for 10,000
  connected sockets under its documented traffic assumptions.
- Official [`signalapp/libsignal`](https://github.com/signalapp/libsignal) is a
  Rust implementation surfaced to Java, Swift, and TypeScript, but its live
  repository reports `AGPL-3.0`. Treat it as a reference candidate only until
  licensing and product-distribution implications are resolved.

Crypto selection must compare the modern Signal constructions and maintained
libraries. Do not hard-code the older corpus shorthand as the final protocol.

## 4. Threat Model

### 4.1 Assets

- session metadata, prompts, diffs, terminal output, and approval payloads
- taint labels and provenance receipts
- device-pair identity keys and ratchet state
- approval signatures and exact-action binding material
- replay buffers and sequence cursors

### 4.2 Adversaries

- honest-but-curious or subpoenaed relay operator
- malicious relay that drops, delays, duplicates, or reorders frames
- network observer
- remote attacker guessing channel ids or flooding pairing attempts
- compromised endpoint

### 4.3 Claims This Milestone Must Earn

- Relay frame storage and logs contain no session plaintext.
- A relay cannot forge, alter, or replay an accepted frame without endpoint
  detection.
- Reconnect replays ordered missing frames or forces a full resync on a gap.
- A phone projection excludes raw file contents unless a separate,
  action-bound capability explicitly allows a bounded payload.
- Approval decisions remain bound to the exact command, cwd, taint set,
  host/device principal, and nonce.

### 4.4 Explicit Residuals

- E2E encryption does not hide metadata such as timing and message volume.
- A malicious relay can deny service.
- Active endpoint compromise breaks confidentiality and can impersonate that
  endpoint until revocation or re-pair.
- Secure-Enclave approval signatures belong to milestone 4, although M3 must
  reserve the signed payload contract.

## 5. Architecture

```text
daemon state
  -> canonical immutable SessionTaskSnapshot
  -> low-bandwidth CompanionSessionProjection
  -> typed inner payload
  -> reviewed device-pair cryptographic session
  -> opaque RelayEnvelope
  -> outbound-only WSS relay adapter
  -> opaque relay buffer
  -> outbound-only WSS relay adapter
  -> device-pair cryptographic session
  -> iOS / desktop / TUI projection consumer
```

The relay envelope is intentionally smaller than the inner payload. A relay
should not know whether ciphertext contains a diff, approval, receipt, or host
power-state update.

## 6. Canonical Immutable Session/Task Contract

Create a schema-owned module and generator input. The exact file placement is
part of implementation task 1, but generated clients must remain derived
artifacts.

```ts
export interface SessionTaskSnapshot {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly revision: number;
  readonly cwd: string;
  readonly provider: SessionProviderRef;
  readonly mcpServers: readonly SessionMcpServerRef[];
  readonly events: readonly SessionTaskEvent[];
  readonly pendingApprovals: readonly SessionApprovalProjection[];
  readonly verifications: readonly SessionVerificationProjection[];
  readonly progress: SessionProgressProjection;
  readonly cost: SessionCostProjection;
  readonly surfacePresence: readonly SessionSurfacePresence[];
  readonly createdAt: string;
  readonly updatedAt: string;
}
```

Rules:

- snapshots are immutable values
- updates increment `revision`
- ordered events remain append-only
- generated schemas use strict object validation where feasible
- full daemon snapshots and phone projections are distinct types
- projection code is pure and deterministic

### 6.1 Phone Projection

```ts
export interface CompanionSessionProjection {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly revision: number;
  readonly displayCwd: string;
  readonly provider: SessionProviderRef;
  readonly recentEvents: readonly CompanionEventProjection[];
  readonly pendingApprovals: readonly SessionApprovalProjection[];
  readonly verifications: readonly SessionVerificationProjection[];
  readonly progress: SessionProgressProjection;
  readonly cost: SessionCostProjection;
  readonly surfacePresence: readonly SessionSurfacePresence[];
  readonly updatedAt: string;
}
```

Projection invariants:

- no raw full-file contents
- bounded diff previews
- bounded terminal previews
- redacted taint receipts only
- stable ordering
- explicit truncation metadata when a preview is bounded

## 7. Opaque Relay Envelope

The transport-agnostic outer contract:

```ts
export interface RelayEnvelope {
  readonly protocolVersion: 1;
  readonly channelId: string;
  readonly direction: "desktop-to-companion" | "companion-to-desktop";
  readonly sequence: number;
  readonly keyEpoch: number;
  readonly ciphertext: string;
}
```

Rules:

- `ciphertext` is base64url encoded bounded bytes
- no plaintext payload discriminator appears outside ciphertext
- sequence is strictly monotonic per channel direction
- replay buffer writes payload before publishing the corresponding sequence
- duplicate or stale sequences are rejected by the endpoint
- a gap outside the replay window forces full projection resync
- frame padding is applied before encryption
- channel ids rotate on re-pair and on explicit rotation policy

The first implementation slice defines and tests envelope semantics without
pretending encryption has landed.

## 8. Relay Responsibilities

The WOTANN-operated relay may:

- authenticate a scoped relay connection token
- route by opaque channel id
- enforce at most two active connections per channel
- buffer bounded opaque envelopes by monotonic sequence
- enforce TTL, rate limits, and abuse controls
- forward opaque frames

The relay must not:

- receive device-pair decryption keys
- parse inner JSON-RPC or session payloads
- store plaintext
- log ciphertext payloads by default
- authorize agent actions

## 9. Pairing and Device Identity

Pairing design:

```text
desktop QR fragment
  = channel_id || pairing_secret || daemon_static_pubkey || relay_url

phone scan
  -> direct-scan PSK possession
  -> Noise IKpsk2
  -> two-sided six-digit SAS confirmation
  -> TOFU pin one static identity per device relationship
  -> bootstrap reviewed asynchronous ratchet state
```

The URL fragment must never be sent to the relay. Re-pair on static-key
change. Never silently accept a new static identity.

## 10. Approval Binding Across Surfaces

Reserve a canonical signed payload now so M4 can add Secure-Enclave signing:

```ts
export interface CrossSurfaceApprovalBinding {
  readonly actionDigest: string;
  readonly cwd: string;
  readonly taintSetDigest: string;
  readonly hostId: string;
  readonly approvingDeviceId: string;
  readonly nonce: string;
  readonly expiresAt: string;
}
```

M3 transports and validates this payload. M4 signs it with a biometric-gated
Secure-Enclave key and renders the ceremony.

## 11. Replay and Resync

Each direction maintains:

- next sequence
- highest accepted sequence
- append-only opaque ring of at least 1024 frames
- configurable TTL
- explicit full-resync request and response inner messages

Protocol:

1. sender serializes and encrypts an inner payload
2. sender appends the opaque frame to its durable ring
3. sender publishes the sequence
4. receiver accepts exactly the next sequence
5. reconnect supplies last accepted sequence
6. sender replays retained frames above that sequence
7. if retention cannot satisfy the request, receiver requests a full
   `CompanionSessionProjection`

## 12. Real-Execution Proof Requirements

M3 is not complete until a proof script demonstrates:

1. a local daemon emits a companion projection
2. the relay persists and logs only opaque envelope metadata
3. ciphertext round-trips through the relay and decrypts only at the paired
   endpoint
4. plaintext markers do not appear in relay storage or logs
5. duplicate, stale, and reordered sequences are rejected or trigger resync
6. reconnect replays retained missed frames
7. a replay-window gap forces a full projection resync
8. approval payload drift fails exact-action validation
9. phone projection omits raw full-file contents

## 13. First Slice

The first TDD slice is deliberately narrow:

1. schema-owned canonical snapshot and companion projection types
2. pure bounded projection builder
3. strict opaque relay-envelope validator and serializer
4. replay-ring state machine with monotonic sequence and gap semantics
5. generator extension so TypeScript, Swift, Kotlin, and OpenAPI artifacts
   remain lockstep
6. real local proof that envelope serialization does not contain plaintext

Crypto and Cloudflare deployment follow only after this contract boundary is
tested and the library review is recorded.

## 14. Deferred

- Cloudflare Durable Object deployment
- WSS relay authentication token minting
- reviewed Noise and asynchronous ratchet library wiring
- Keychain and Secure-Enclave storage
- APNs Notification Service Extension
- ActivityKit Live Activity surface
- `tsnet` transport adapter
- multi-device fan-out beyond one desktop/phone relationship

## 15. Audit Checklist

- no plaintext discriminator in `RelayEnvelope`
- no session raw content in phone projection
- every list has explicit bounds or a bounded projection
- schemas reject unknown envelope fields
- integer sequences reject negatives, fractions, duplicates, and stale values
- replay append occurs before sequence publication
- gap handling is explicit, never silent
- generated artifacts are checked with `npm run rpc:check`
- no local model dependency enters the implementation
- no cryptographic claim is made before reviewed library wiring and proof
