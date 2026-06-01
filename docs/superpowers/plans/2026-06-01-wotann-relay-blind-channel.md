# WOTANN Relay-Blind Channel First-Slice Implementation Plan

> **For Codex:** Execute task-by-task with red-green-refactor discipline. This
> plan intentionally lands the schema and opaque transport contract before
> cryptographic library wiring. Never label a plaintext or test-only envelope
> as encrypted.

**Goal:** Establish the canonical immutable Session/Task projection and
transport-agnostic opaque relay envelope with deterministic replay semantics.

**Architecture:** Extend the existing RPC artifact generator and companion
transport boundaries. Keep the first slice pure: schemas, bounded projections,
envelope validation, replay state machine, and an honest local proof. Crypto
selection is a later gate requiring primary-source review.

**Design reference:**
`docs/specs/2026-06-01-wotann-relay-blind-channel-design.md`

## Execution Rules

- Follow RED -> verify failure -> GREEN -> verify pass -> audit for each task.
- Use `npm test`, never `vitest -u`.
- Use `npm run typecheck`.
- Use scoped ESLint on changed files.
- Run `git diff --check`.
- Run `npm run rpc:check` whenever generated protocol artifacts change.
- Do not stage `skills/scientific/geomaster/*`.
- Do not add local-model dependencies.
- Do not claim relay blindness until a real proof shows relay storage and logs
  contain no plaintext and endpoints alone can decrypt.

## Task 1: Add Canonical Session/Task Snapshot Types

**Files:**

- Create: `src/session/canonical-session-task.ts`
- Test: `tests/session/canonical-session-task.test.ts`

### RED

Write tests covering:

- schema version is pinned to `1`
- snapshot factory returns immutable nested values
- event ordering is stable
- revision is required and non-negative
- phone projection excludes raw file content
- previews are bounded and expose truncation metadata
- projection retains approval taint labels, reversibility tier, verification
  summaries, cost, progress, and surface presence

Run:

```bash
npx vitest run tests/session/canonical-session-task.test.ts
```

### GREEN

Implement the smallest pure type module and bounded projection builder. Keep
full daemon snapshot and companion projection as distinct types.

### Audit

```bash
npx vitest run tests/session/canonical-session-task.test.ts
npx eslint src/session/canonical-session-task.ts tests/session/canonical-session-task.test.ts
git diff --check -- src/session/canonical-session-task.ts tests/session/canonical-session-task.test.ts
```

Verify:

- no raw file body enters the companion projection
- all arrays and nested records are immutable snapshots
- truncation is explicit

## Task 2: Define and Validate Opaque Relay Envelopes

**Files:**

- Create: `src/session/relay-envelope.ts`
- Test: `tests/session/relay-envelope.test.ts`

### RED

Write tests covering:

- strict valid envelope round-trip
- rejects unknown fields
- rejects blank or oversized channel ids
- rejects negative, fractional, and unsafe sequence numbers
- rejects invalid direction
- rejects invalid or oversized base64url ciphertext
- serialized envelope does not contain known inner plaintext markers
- envelope exposes no inner payload discriminator

Run:

```bash
npx vitest run tests/session/relay-envelope.test.ts
```

### GREEN

Implement:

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

Add strict validator and serializer. This module validates opaque frames; it
does not perform encryption.

### Audit

```bash
npx vitest run tests/session/relay-envelope.test.ts
npx eslint src/session/relay-envelope.ts tests/session/relay-envelope.test.ts
git diff --check -- src/session/relay-envelope.ts tests/session/relay-envelope.test.ts
```

Verify:

- no misleading `encrypt` naming
- bounded decode before allocation where applicable
- no plaintext discriminator

## Task 3: Add the Directional Replay Ring

**Files:**

- Create: `src/session/relay-replay-ring.ts`
- Test: `tests/session/relay-replay-ring.test.ts`

### RED

Write tests covering:

- sequence starts at `1`
- append returns immutable frame snapshot
- retained frame order is monotonic
- duplicate and stale inbound frames reject
- next inbound frame accepts
- future sequence reports explicit gap
- replay returns frames above last-seen sequence
- replay outside retention reports explicit full-resync requirement
- ring cap evicts oldest frame deterministically
- ring cap defaults to at least `1024`

Run:

```bash
npx vitest run tests/session/relay-replay-ring.test.ts
```

### GREEN

Implement a pure directional ring and inbound cursor. Keep publication outside
the module so callers can append before transport send.

### Audit

```bash
npx vitest run tests/session/relay-replay-ring.test.ts
npx eslint src/session/relay-replay-ring.ts tests/session/relay-replay-ring.test.ts
git diff --check -- src/session/relay-replay-ring.ts tests/session/relay-replay-ring.test.ts
```

Verify:

- gap is typed, never silently ignored
- append order is observable
- state snapshots are immutable

## Task 4: Extend the Shared Protocol Manifest

**Files:**

- Modify: `src/daemon/rpc-protocol.json`
- Modify: `scripts/generate-rpc-protocol.mjs`
- Generated: `src/daemon/rpc-protocol.ts`
- Generated: `src/daemon/rpc-openapi.json`
- Generated Swift and Kotlin client artifacts discovered by the generator
- Test: `tests/daemon/rpc-protocol.test.ts`

### RED

Add protocol-generation tests for:

- canonical companion projection schema exists in generated OpenAPI
- relay envelope schema exists and is strict
- TypeScript, Swift, Kotlin, and OpenAPI outputs remain synchronized

Run:

```bash
npx vitest run tests/daemon/rpc-protocol.test.ts
```

### GREEN

Extend the existing generator. Do not introduce a parallel generator unless
the current generator cannot represent schema components after a small,
auditable extension.

Run:

```bash
npm run rpc:generate
npm run rpc:check
```

### Audit

```bash
npx vitest run tests/daemon/rpc-protocol.test.ts
npm run rpc:check
npx eslint scripts/generate-rpc-protocol.mjs src/daemon/rpc-protocol.ts tests/daemon/rpc-protocol.test.ts
git diff --check
```

## Task 5: Add an Honest Local Envelope Proof

**Files:**

- Create: `scripts/prove-relay-envelope.mjs`
- Modify: `package.json`
- Test: `tests/session/relay-envelope-live-proof.test.ts`

### RED

Write a test that runs the proof script and requires:

```text
projectionExcludesRawFileContents
serializedEnvelopeOmitsInnerPlaintext
replayReturnsMissedFrames
duplicateSequenceRejected
staleSequenceRejected
futureSequenceRequiresResync
```

### GREEN

Create a proof that uses real module instances and a marker string. It must
show the serialized envelope contains only metadata plus caller-supplied opaque
bytes. It must say explicitly that cryptographic endpoint-only decryption is
not yet proven.

### Audit

```bash
npm run prove:relay-envelope
npx vitest run tests/session/relay-envelope-live-proof.test.ts
npx eslint scripts/prove-relay-envelope.mjs tests/session/relay-envelope-live-proof.test.ts
git diff --check
```

## Task 6: First-Slice Regression Gate

Run:

```bash
npx vitest run \
  tests/session/canonical-session-task.test.ts \
  tests/session/relay-envelope.test.ts \
  tests/session/relay-replay-ring.test.ts \
  tests/session/relay-envelope-live-proof.test.ts \
  tests/daemon/rpc-protocol.test.ts
npm run rpc:check
npm run typecheck
npm run build
npm run prove:relay-envelope
npx eslint <changed files>
git diff --check
npm test
```

Audit against the design checklist. Commit the first slice only if the proof
output says what is and is not proven.

## Task 7: Crypto Library Selection Gate

Before production crypto wiring:

1. Browse primary sources for maintained Noise, PQXDH, revision-4 Double
   Ratchet, Sparse Post-Quantum Ratchet, Triple Ratchet, ML-KEM Braid, and
   Sesame session-management implementations usable from TypeScript, Swift,
   and Kotlin.
2. Record library versions, maintainers, audit history, platform bindings,
   persistence assumptions, and known limitations.
3. Treat official `signalapp/libsignal` as a reference candidate, not an
   automatic dependency: its live repository reports `AGPL-3.0`. Resolve
   licensing before import.
4. Decide whether endpoint crypto belongs in a shared Rust core with UniFFI,
   platform-native libraries, or a different reviewed boundary.
5. Add a separate design amendment and TDD plan.

Do not implement cryptography from scratch.
