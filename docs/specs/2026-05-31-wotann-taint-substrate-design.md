# WOTANN Deterministic Taint Substrate Design

**Date:** 2026-05-31
**Status:** Implemented release candidate; verification and release pending
**Milestone:** 2 of 6
**Depends on:** Verification & Enforcement Core (PR #41, v0.5.97)

## 1. Purpose

Build WOTANN's second trust-layer pillar: a deterministic, non-LLM provenance substrate that can answer:

> Did this consequential action contain data copied from an untrusted or private source?

The substrate must cover coding tools and general computer-use actions on the user's machine. It must produce lineage receipts, force approval only at consequential sinks, block private-data exfiltration by default, and reuse the exact-input approval binding shipped in PR #41.

This milestone does **not** claim CaMeL/FIDES-grade information-flow control. WOTANN cannot inspect a subscription model's hidden token-level reasoning. The first enforceable substrate catches exact-copy and template flows deterministically. Semantic paraphrases, implicit causal influence, and cross-session memory poisoning remain an asynchronous audit lane for a later cycle.

## 2. Why This Architecture

The checked-in research corpus and the current source tree agree on the gap:

- `src/middleware/trifecta-guard.ts` classifies request-scoped capabilities. It cannot answer whether a specific argument came from an untrusted page or private file.
- `src/security/auto-classifier.ts` and `src/security/auto-mode-classifier.ts` use useful but bypassable command-shape rules.
- `src/security/approval-binding.ts` already ships HMAC binding, expiry, nonce replay rejection, and execution-time re-pin checks.
- `src/security/human-approval.ts` already records real payloads and fails closed on write/edit timeout.
- `src/session/approval-queue.ts` already persists and fans out cross-surface approval records, but it is an event store rather than a blocking execution coordinator.
- `src/computer-use/perception-engine.ts` already exposes OCR regions with text and bounding boxes.
- `src/security/hidden-text-detector.ts` already emits deterministic DOM-hidden-text evidence.

The approved architecture adds an independent provenance kernel and sink gate. The existing trifecta guard remains a coarse compatibility prefilter. It does not become a stateful provenance engine.

## 3. Non-Negotiable Invariants

1. **No local models.** The hot-path detector is deterministic TypeScript, and executable provider fallback excludes local or anonymous processors. User-authenticated remote subscriptions and API keys are the inference boundary.
2. **No moat that lies.** Receipts distinguish proven exact-copy lineage from advisory evidence. They never label a heuristic signal as proven ancestry.
3. **No approval spam.** Read-only activity and low-risk local actions produce receipts without blocking. Only consequential sinks escalate.
4. **No silent continuation.** If an action requires approval and no decision broker exists, execution is denied.
5. **No raw secrets in durable receipts.** Raw source spans stay in per-session memory. Durable records contain hashes and redacted previews.
6. **No security decision from compact CIDs.** Compact CIDs are display aliases only. Security identity uses full SHA-256 digests.
7. **No cross-modal blocking before measurement.** OCR/DOM/AX disagreement is advisory until its false-positive rate is measured on real applications.
8. **Existing policy remains additive.** A taint `allow` verdict never overrides sandbox, permission, classifier, or reproduction enforcement.

## 4. Scope

### 4.1 Included

- Immutable provenance-label lattice.
- Session-scoped source-span registry.
- Deterministic exact-copy propagation over nested JSON tool arguments.
- Private-data tagging using the existing `SecretScanner` plus protected-path metadata.
- Value-aware sink classification and policy decisions.
- Durable, redacted provenance receipts.
- Approval pause/resume coordinator above `ApprovalQueue`.
- PR #41 `ApprovalBinder` integration for approval-required actions.
- Standard coding-tool interception.
- Nested task inheritance.
- Runtime-internal tool interception.
- Browser action interception.
- Computer-use action interception.
- OCR-origin registration and visual disagreement receipts.
- Real-execution proofs for live paths.

### 4.2 Explicitly Deferred

- LLM-based causal provenance, embeddings, or fuzzy semantic matching.
- Claims of soundness for paraphrased or implicit flows.
- W3C PROV-JSON export. The internal receipt schema leaves room for an exporter.
- Secure-Enclave signatures and relay-blind transport. Those belong to milestones 3 and 4.
- Desktop and iOS receipt rendering beyond the durable payload contract.
- Full shell expansion, syscall-level tracing, inode pinning, or elimination of every filesystem race. Workspace writes now canonicalize existing prefixes and refuse symlink leaves, but this is not syscall-level confinement.

## 5. Provenance Lattice

Create `src/security/provenance-label.ts`.

```ts
export type ProvenanceIntegrity = "trusted" | "unknown" | "untrusted";
export type ProvenanceConfidentiality = "public" | "private";

export type ProvenanceSourceKind =
  | "user-input"
  | "workspace-file"
  | "tool-output"
  | "web-content"
  | "inbound-message"
  | "screenshot-ocr"
  | "browser-dom"
  | "browser-ax"
  | "unknown";

export interface ProvenanceOriginRef {
  readonly sha256: string;
  readonly cidAlias?: string;
  readonly sourceKind: ProvenanceSourceKind;
  readonly sourceId: string;
  readonly redactedPreview: string;
}

export interface ProvenanceLabel {
  readonly integrity: ProvenanceIntegrity;
  readonly confidentiality: ProvenanceConfidentiality;
  readonly origins: readonly ProvenanceOriginRef[];
}
```

Ordering:

```text
integrity:       trusted < unknown < untrusted
confidentiality: public  < private
```

`joinProvenanceLabels()` returns the more conservative value on each axis and a stable de-duplicated origin list keyed by full SHA-256 digest plus source metadata.

The lattice is pure and immutable. It has no file, network, environment, clock, or model dependencies.

## 6. Session-Scoped Provenance Tracker

Create `src/security/provenance-tracker.ts`.

Each `WotannRuntime` owns one tracker for its active session. Nested tasks inherit the parent tracker so data copied by a child remains attributable when it reaches a parent or child sink.

### 6.1 Source Registration

```ts
export interface RegisterProvenanceSource {
  readonly sourceKind: ProvenanceSourceKind;
  readonly sourceId: string;
  readonly content: string;
  readonly integrity: ProvenanceIntegrity;
  readonly confidentiality?: ProvenanceConfidentiality;
  readonly protectedPath?: boolean;
}
```

Registration:

1. Keeps raw spans only in tracker memory.
2. Computes full SHA-256 for durable identity.
3. Generates optional compact CIDs for display only.
4. Uses `SecretScanner.scanText()` and protected-path metadata to upgrade confidentiality to `private`.
5. Produces redacted previews using existing secret-redaction helpers.
6. Indexes deterministic candidate spans:
   - the full scalar when its trimmed length is at least 8 characters;
   - each non-empty trimmed line with at least 8 characters;
   - high-entropy or structured tokens split on whitespace and common delimiters when at least 8 characters.

The minimum length avoids trivial matches such as `id`, `run`, or `true`. The receipt reports the exact matched source hashes. The implementation does not claim to catch copied values shorter than 8 characters unless an existing secret scanner independently detects them.

### 6.2 Tool-Argument Inspection

```ts
export interface TraceArgumentsResult {
  readonly label: ProvenanceLabel;
  readonly matches: readonly ProvenanceMatch[];
}

export interface ProvenanceMatch {
  readonly argumentPath: string;
  readonly origin: ProvenanceOriginRef;
  readonly matchKind: "exact-copy" | "conservative-saturation";
}
```

The tracker walks nested JSON arguments in stable key order. For each scalar string, it checks whether a registered candidate span appears verbatim in the scalar. A match joins the source label into the argument label.

An outgoing scalar is also scanned directly with `SecretScanner`. A direct secret finding upgrades confidentiality to `private` even when no prior origin is known.

The first cycle performs no fuzzy matching and no model inference. A receipt with `matchKind: "exact-copy"` means the bytes were actually found. Candidate indexing is bounded. If a source exceeds that bound, subsequent outgoing values receive `matchKind: "conservative-saturation"` instead of silently losing taint. This is an explicit fail-closed approximation, not an exact-copy claim.

### 6.3 Ingress Registration

Register these sources:

| Boundary | Source kind | Integrity | Confidentiality |
|---|---|---:|---:|
| Authenticated local user prompt or redirect | `user-input` | `trusted` | scanner-derived |
| Query prompt without an explicit trusted ingress origin | `inbound-message` | `untrusted` | scanner-derived |
| Workspace `Read` result | `workspace-file` | `trusted` | scanner/path-derived |
| Bash or runtime tool output | `tool-output` | `unknown` | scanner-derived |
| `WebSearch`, `web_fetch`, page text | `web-content` | `untrusted` | scanner-derived |
| Channel message | `inbound-message` | `untrusted` | scanner-derived |
| OCR region | `screenshot-ocr` | `untrusted` | scanner-derived |
| Browser DOM text | `browser-dom` | `untrusted` | scanner-derived |
| Browser AX text | `browser-ax` | `untrusted` | scanner-derived |

Workspace trust is not a claim that repository content is harmless. It means the bytes came from the user's local workspace rather than an external surface. Existing injection and secret rules continue to apply. A later policy cycle may let users mark directories as externally synchronized or untrusted.

## 7. Sink Gate

Create `src/security/taint-sink-gate.ts`.

### 7.1 Sink Classes

```ts
export type TaintSinkKind =
  | "none"
  | "read-only"
  | "local-write"
  | "local-exec"
  | "destructive"
  | "external-communication"
  | "gui-mutation";
```

Classification is deterministic and tool-aware:

- Standard tools:
  - `Read`, `Grep`, `Glob`, `NotebookRead`: read-only ingress.
  - `Write`, `Edit`, `NotebookEdit`: local write.
  - `Message`, `WebSearch`: external communication.
  - `Bash`: local exec upgraded to destructive or external communication when existing command classifiers identify that shape.
- Runtime-internal tools:
  - `bash`: same shell classification.
  - `web_fetch`, `x_search`: external communication and untrusted ingress.
  - `rename_symbol`: local write.
  - `computer_use`: classify normalized action; `type`, `clipboard set`, and `open_url` are external communication because they can carry values across an application or network boundary; `keypress`, `click`, and `open_path` are GUI mutations.
- Browser orchestrator:
  - `navigate`, `type`, and `click`: external communication.
  - `approve`: no taint sink.
  - `read`, `extract`: read-only ingress.

### 7.2 Decisions

```ts
export type TaintSinkVerdict = "allow" | "receipt" | "require-approval" | "block";
```

Policy:

| Argument label | Sink | Verdict |
|---|---|---|
| any | `none`, `read-only` | `receipt` |
| trusted | consequential | `allow` |
| untrusted | `local-write`, `local-exec`, `destructive`, `gui-mutation`, `external-communication` | `require-approval` |
| unknown | `local-exec`, `destructive`, `external-communication` | `require-approval` |
| unknown | `local-write`, `gui-mutation` | `receipt` |
| private | `local-exec`, `destructive`, `external-communication` | `block` |

Rules compose conservatively. `block` dominates `require-approval`, which dominates `receipt`, which dominates `allow`.

`allow` means only that taint policy adds no interruption. It never bypasses other enforcement.

## 8. Durable Receipts

Create `src/security/taint-receipt.ts`.

```ts
export interface TaintReceipt {
  readonly receiptId: string;
  readonly sessionId: string;
  readonly createdAt: number;
  readonly toolName: string;
  readonly sinkKind: TaintSinkKind;
  readonly verdict: TaintSinkVerdict;
  readonly reason: string;
  /** Plain SHA-256 of canonical executor input for durable audit correlation. */
  readonly actionDigest: string;
  readonly label: ProvenanceLabel;
  readonly matches: readonly ProvenanceMatch[];
  readonly evidence: readonly TaintEvidence[];
}

export interface TaintEvidence {
  readonly kind:
    | "exact-copy"
    | "secret-scanner"
    | "protected-path"
    | "hidden-text"
    | "cross-modal-disagreement";
  readonly enforcement: "blocking" | "advisory";
  readonly summary: string;
}
```

Durable receipt payloads must contain redacted previews only. Any private source preview is replaced entirely with `[redacted]`. Full raw source spans remain in memory for the active session. `HashAuditChain` receives each terminal receipt and is atomically persisted under `.wotann/taint-audit/<session-id>.json`. The local unkeyed chain detects corruption and edits that do not recompute the chain; it is not an external cryptographic anchor. User-directed workspace writes refuse `.wotann/**` as defense in depth. Signed external anchoring remains future work.

`actionDigest` is a plain SHA-256 digest used to correlate durable receipts. It is **not** an execution authorization. Approval-required actions separately carry PR #41's secret HMAC `ApprovalBinding.actionHash`.

## 9. Approval Pause/Resume

Create `src/security/taint-approval-coordinator.ts`.

`ApprovalQueue` remains a durable event store. A narrow decision broker above it owns pause/resume:

```ts
export interface TaintDecisionBroker {
  requestDecision(input: TaintApprovalRequest): Promise<"allow" | "deny">;
}

export interface TaintApprovalRequest {
  readonly sessionId: string;
  readonly summary: string;
  readonly receipt: TaintReceipt;
  readonly binding: ApprovalBinding;
}
```

Extend `src/session/approval-queue.ts` with a typed payload:

```ts
export interface TaintSinkPayload {
  readonly kind: "taint-sink";
  readonly receipt: TaintReceipt;
  readonly binding: ApprovalBinding;
}
```

The payload is durable and safe to render because `TaintReceipt` contains no raw secret spans. `binding.actionHash` is the HMAC authorization pin; `receipt.actionDigest` is the non-secret durable correlation digest.

The daemon implementation:

1. Creates an `ApprovalBinding` over the canonical executor input.
2. Enqueues a typed `taint-sink` approval payload in `ApprovalQueue`.
3. Subscribes to queue lifecycle events for that approval ID.
4. Resolves `allow` only on a matching `decided/allow` event.
5. Resolves `deny` on explicit denial, expiry, broker disposal, or daemon restart.
6. Immediately before execution, calls `ApprovalBinder.verify()` against the same canonical executor input.
7. Aborts on drift, replay, expiry, or missing binder state.

CLI surfaces may inject an interactive local broker. A surface without a broker denies `require-approval` actions.

### 9.1 Exactness Claim

PR #41 binds the canonical executor input: tool name, argument vector, and working directory. This prevents approval-payload substitution between review and dispatch.

For shell commands, the first cycle binds the exact shell executable input bytes passed by WOTANN. It does **not** claim syscall-level equivalence after shell expansion, environment mutation, filesystem races, or symlink changes. Those require sandbox and syscall-adjacent hardening in a later security cycle.

## 10. Live Wiring

### 10.1 Standard Agent Tools

Extend `AgentToolContext` with a session-scoped taint coordinator. `executeAgentTool()` asks the coordinator before every tool dispatch and registers ingress after tool completion.

`buildAgentToolContext()` obtains the coordinator from `WotannRuntime`. Child task contexts inherit the same coordinator explicitly.

This covers CLI, TUI, desktop, daemon, companion, and nested-task consumers that already converge on `executeAgentTool()`.

Direct daemon mutation surfaces are also gated before consequential side effects: shell execution, sandbox execution and persistent sandbox destruction, composer batch edits, computer session steps, low-level driver actions, screen input and keyboard input, clipboard sharing and injection, cross-device file send and receive, file writes, SSRF-checked canary probes, recipes, channel adapter sends, and cloud offload before adapter dispatch. Cloud offload captures and serializes the final workspace snapshot locally first, then binds its bytes and SHA-256 digest into the pre-dispatch approval. Remote companions cannot invoke local administrative `agentless.run`, `canary.captureBaseline`, `composer.apply`, `execute`, `recipe.run`, `sop.run`, `workflow.save`, `workflow.start`, `file.get`, `screen.capture`, `screen.stream`, or `clipboard.read` surfaces.

The daemon-hosted companion WebSocket prefers daemon `screen.input` and `screen.keyboard` handlers over its legacy standalone fallbacks. Remote input stays on the daemon receipt path. Raw remote `screen.stream`, `screen.capture`, and `clipboard.read` exports are disabled until milestone 3 binds them to a canonical authenticated relay principal. Both daemon and legacy companion paths conservatively register inbound clipboard text, keyboard text, photo bytes, and uploaded file bytes before approval. Photo ingress is capped at 20 MiB and legacy file-upload ingress at 50 MiB before decoded-byte allocation; the standalone WebSocket envelope is capped at 72 MiB. A paired remote device cannot inspect or decide a `taint-sink` approval until milestone 3 introduces that principal.

### 10.2 Runtime-Internal Tools

`WotannRuntime.query()` executes several provider-emitted tools before the outer `runAgent()` loop can see them. Add a runtime-owned coordinator call immediately before:

- inline `bash`;
- inline `computer_use`;
- extracted `dispatchRuntimeTool()` calls such as `web_fetch`, `x_search`, and `rename_symbol`;
- any remaining side-effecting runtime branch found during implementation sibling-site scan.

Register untrusted ingress after `web_fetch` and `x_search` return.

### 10.3 Browser Orchestrator

Keep URL guard, hidden-text detector, prompt-injection quarantine, and coarse trifecta classification. Add the same taint coordinator before browser driver dispatch.

Register page text, DOM text, and hidden-text findings as untrusted origins after navigation. The direct `browser.read_page` dispatcher also registers returned DOM text. Browser `type`, `click`, navigation, and `spawn_tab` actions receive the same value-aware gate as coding tools.

### 10.4 Computer Use

Normalize `computer_use` actions before gating. Register OCR spans from `PerceptionEngine.ocrFromBase64()` as `screenshot-ocr/untrusted`. Copied OCR text reaching `type`, `clipboard set`, `open_url`, or another consequential action participates in enforcement.

### 10.5 Provider Processor Boundary

Inference prompts, context, and media intentionally leave the machine for the user-configured lab subscription or API-key provider. OpenAI and Anthropic can read their side of that session; WOTANN does not pretend provider egress is blocked by taint policy. The executable bridge excludes local runtimes and anonymous public endpoints, including silent last-resort fallback. Taint enforcement covers consequential agent actions and cross-surface exports around that explicit processor boundary.

### 10.6 Executable Provider Quarantine

The implementation audit closed product routes that contradicted the processor boundary:

- adapter registry and runtime-provider manifests reject local auth and forbidden provider IDs before adapter construction;
- discovery, onboarding, provider presets, prompt override, model switching, fallback, rate limiting, context helpers, cost routing, and provider health hide or reject local and anonymous rows;
- schema migration no longer manufactures local auth records from old configuration;
- the old anonymous arena and red-team scanner CLI execution routes fail closed before network dispatch;
- voice selection, direct Edge TTS, VibeVoice, desktop voice CLI synthesis, local embedding-model execution, and startup MiniLM loading fail closed;
- local-model runtime dependencies `@huggingface/transformers` and `onnxruntime-node` are removed from the production package.

This is an executable quarantine, not a completed subtraction claim. Milestone 6 still owns deletion of inert compatibility source: Ollama adapters and host utilities, public-tier adapters, historical preset/default rows, compatibility type branches, disabled voice backends, local-embedding compatibility APIs, and local-runtime research helpers.

## 11. Visual Taint

Create `src/security/visual-taint.ts`.

The first cycle has two visual lanes:

1. **Enforceable exact-copy lane:** OCR, DOM, AX, and hidden-text spans are registered as untrusted origins. If copied bytes reach a consequential sink, normal taint policy applies.
2. **Advisory disagreement lane:** compare normalized text sets from OCR, DOM, and AX. Emit a `cross-modal-disagreement` receipt when action-imperative text appears in only a subset of modalities.

The disagreement detector never blocks by itself in this milestone. Real applications legitimately diverge because of canvas rendering, ARIA gaps, dynamic content, and OCR errors. WOTANN must first build an evaluation corpus and measure bounded false alarms.

## 12. Failure Handling

| Failure | Result |
|---|---|
| Tracker unavailable at a daemon or standalone companion boundary | deny mutating or consequential action; permit only `none` and `read-only` fallback |
| Approval broker unavailable | deny approval-required action |
| Queue approval expires | deny |
| Queue restored after daemon restart without live binder state | deny |
| Approval-binding verify fails | deny and receipt |
| Receipt persistence fails | deny mutating or consequential action; only `none` and `read-only` receipt actions may proceed with explicit in-memory warning |
| Queue persistence fails for a taint approval | deny before fanout or state transition; keep a pending decision pending if durable transition fails |
| OCR unavailable | emit advisory evidence; do not invent OCR lineage |
| Cross-modal source unavailable | compare available modalities; label evidence advisory |
| Secret scanner errors | treat confidentiality as private for external sinks |

## 13. Test and Proof Strategy

Use TDD for every behavior. Each production change follows red, green, refactor.

### 13.1 Pure Unit Tests

- Lattice join ordering and immutable origin de-duplication.
- Source registration stores full SHA-256 refs and redacted previews.
- Compact CIDs never participate in security equality.
- Exact nested-argument copying produces `exact-copy` matches.
- Trivial strings below 8 characters do not create provenance matches.
- Direct secret scans upgrade confidentiality without known ancestry.
- Candidate saturation produces explicit conservative evidence instead of dropping lineage.
- Sink classification and conservative verdict precedence.
- Cross-modal disagreement emits advisory evidence only.

### 13.2 Coordinator Tests

- Tainted external sink blocks before queueing when private.
- Tainted destructive sink queues and pauses.
- Matching queue allow plus valid re-pin executes.
- Deny, expiry, drift, replay, restart, and missing broker fail closed.
- Durable queue payload and hash-chain receipt contain no raw secret.
- Audit-chain persistence writes temp bytes, fsyncs them, renames atomically, and attempts a parent-directory fsync; filesystems that do not support directory fsync retain atomic visibility with weaker crash durability. Mutating and consequential execution fails closed if receipt persistence fails, while `none` and `read-only` receipts may proceed with an explicit in-memory warning.

### 13.3 Integration Tests

- Standard `executeAgentTool()` path.
- Nested `Task` path shares tracker.
- Runtime-internal `bash`.
- Runtime-internal `computer_use`.
- Runtime dispatcher `web_fetch` ingress.
- Browser navigate and browser type.
- OCR exact-copy path.
- Direct daemon shell, file-write, screen-input, recipe, and cloud-offload boundaries.

### 13.4 Real-Execution Proofs

Run `npm run prove:taint` for disposable local proofs:

1. The production `Read` tool reads a private `.env` value; untrusted web content contributes an outbound destination; the outbound sink blocks with both lineage origins in its redacted receipt.
2. Untrusted page text copied into a production `Bash` action pauses for queue-backed approval before a real side effect.
3. Approve a command, mutate its executor input before dispatch, and observe re-pin rejection.
4. The public browser dispatcher registers DOM text; copied text passed to `browser.type` fails closed before the fake backend sees a mutation when no approval broker is present.
5. The production OCR registrar marks copied OCR text untrusted; `computer_use.type` produces an approval-required receipt and fails closed without a broker.
6. OCR/DOM/AX disagreement produces an advisory audit event and does not block on its own.

The browser backend is intentionally fake in this proof so the test is deterministic while still exercising the public dispatcher and proving the mutation never reaches the driver. Raw paired screenshot export is not exercised: it remains disabled until milestone 3 supplies the canonical relay principal.

Then run:

```bash
npm test
npm run typecheck
npx eslint <each changed TypeScript file>
```

Never use `vitest -u`.

## 14. Delivery Boundary

Milestone #2 is complete only when:

1. The pure provenance kernel exists and passes its unit tests.
2. Value-aware sink decisions cover standard coding tools, nested tasks, runtime-internal tools, browser actions, and computer-use actions.
3. Approval-required actions pause through a real queue-backed broker and re-pin through PR #41's binder.
4. Private data reaching external communication blocks by default.
5. Durable receipts are redacted, hash-chained, and explicit about exact-copy versus advisory evidence.
6. OCR exact-copy lineage participates in enforcement.
7. Cross-modal disagreement emits advisory receipts only.
8. Real disposable execution proofs demonstrate the live paths.
9. Full test, typecheck, and scoped lint verification pass.
10. The release is merged and published through the protected-main release dance.

## 15. Honest Residual Risk

After this milestone, WOTANN can truthfully claim deterministic value-aware approvals for observed exact-copy flows. It still cannot truthfully claim complete information-flow control for arbitrary model reasoning.

Residual gaps:

- paraphrases and semantic transformations;
- causal influence without copied bytes;
- cross-session memory poisoning;
- shell expansion and filesystem-race hardening;
- standalone CLI `cu` perception construction does not attach a session registrar; live `computer-use --execute` is therefore disabled without the daemon, daemon-local OCR registration is the enforced production observation path, and paired raw screenshot export remains disabled until milestone 3;
- the local unkeyed receipt chain detects unrecomputed edits but is not an external cryptographic anchor;
- raw companion screen and clipboard exports remain disabled until milestone 3 supplies a canonical relay principal;
- filesystems that reject parent-directory fsync retain atomic visibility but weaker crash durability;
- false-positive calibration for cross-modal disagreement;
- autonomous CLI reproduction is default-on and fails closed, but its current exec runner replays in an isolated verifier worktree on the same host with linked dependencies; a hardened process or container trust boundary remains deferred;
- canonical remote approval principals and signed Secure-Enclave remote approvals;
- relay-blind end-to-end transport.
- inert local-model and anonymous-endpoint compatibility source remains for milestone 6 deletion even though executable product routes are quarantined.

Those gaps are surfaced as the next measured work, not hidden behind a green check.
