# WOTANN Deterministic Taint Substrate Implementation Plan

> **For Codex:** Execute this plan task-by-task with strict red-green-refactor discipline. Audit each completed slice before moving to the next one. Do not weaken existing approval, reproduction, or sandbox enforcement to make a taint test pass.

**Goal:** Add WOTANN's second trust pillar: deterministic, lattice-based provenance tracking with value-axis sink enforcement, queue-backed taint approvals, honest receipts, and real coverage across standard tools, runtime-internal tools, browser actions, and computer-use actions.

**Architecture:** Keep the security kernel small and pure. Sources enter a session-scoped `ProvenanceTracker`; exact outgoing values are traced against in-memory candidate spans; a `TaintSinkGate` joins labels and applies an additive policy; a `TaintApprovalCoordinator` emits receipts and uses the existing `ApprovalQueue`, `ApprovalBinder`, and `HashAuditChain` when approval is required. Runtime wiring is explicit at each real dispatch boundary. Cross-modal disagreement remains advisory until its false-positive rate is measured.

**Tech Stack:** TypeScript, Vitest, Node `crypto`, existing WOTANN `ApprovalQueue`, `ApprovalBinder`, `HashAuditChain`, `SecretScanner`, runtime tool dispatch, agentic browser, and computer-use perception APIs.

**Design reference:** `docs/specs/2026-05-31-wotann-taint-substrate-design.md`

---

## Execution Rules

- Follow RED -> verify failure -> GREEN -> verify pass -> refactor for every behavior slice.
- Use `npm test`, never `vitest -u`.
- Use `npm run typecheck`.
- Use scoped ESLint only: `npx eslint <changed files>`.
- Use scoped `git diff --check -- <changed files>` because the worktree contains unrelated user-owned changes.
- Never stage `skills/scientific/geomaster/*` or `.research-cmdcenter/_raw-workflow-output.json`.
- Preserve additive enforcement: taint may add approval or block requirements, but may never relax existing sandbox, secret, or approval controls.
- Keep authoritative provenance identity as full SHA-256 digests. Any short CID is display-only.
- Store raw source spans in memory only. Durable receipts must contain redacted previews.
- Do not claim syscall-level identity. Bind the exact executor input bytes and cwd.

## Task 1: Build the Pure Provenance Lattice

**Files:**
- Create: `src/security/provenance-label.ts`
- Test: `tests/security/provenance-label.test.ts`

### Step 1: Write the failing lattice tests

Cover:

```ts
expect(joinIntegrity("trusted", "unknown")).toBe("unknown");
expect(joinIntegrity("unknown", "untrusted")).toBe("untrusted");
expect(joinConfidentiality("public", "private")).toBe("private");
expect(joinLabels(trustedPublic, untrustedPrivate)).toEqual({
  integrity: "untrusted",
  confidentiality: "private",
  origins: ["sha256:a", "sha256:b"],
});
```

Also prove origin deduplication and deterministic lexical ordering.

### Step 2: Run RED

Run:

```bash
npx vitest run tests/security/provenance-label.test.ts
```

Expected: fail because the module does not exist.

### Step 3: Implement the smallest immutable lattice

Create:

```ts
export type IntegrityLabel = "trusted" | "unknown" | "untrusted";
export type ConfidentialityLabel = "public" | "private";

export interface ProvenanceLabel {
  readonly integrity: IntegrityLabel;
  readonly confidentiality: ConfidentialityLabel;
  readonly origins: readonly string[];
}

export function joinIntegrity(
  left: IntegrityLabel,
  right: IntegrityLabel,
): IntegrityLabel;

export function joinConfidentiality(
  left: ConfidentialityLabel,
  right: ConfidentialityLabel,
): ConfidentialityLabel;

export function joinLabels(
  left: ProvenanceLabel,
  right: ProvenanceLabel,
): ProvenanceLabel;
```

Use explicit rank tables. Return new frozen-compatible values. Do not mutate caller arrays.

### Step 4: Run GREEN and audit

Run:

```bash
npx vitest run tests/security/provenance-label.test.ts
npx eslint src/security/provenance-label.ts tests/security/provenance-label.test.ts
git diff --check -- src/security/provenance-label.ts tests/security/provenance-label.test.ts
```

Audit:
- join is commutative, associative, and idempotent
- origin ordering is deterministic
- no security decision depends on a shortened digest

## Task 2: Track Sources and Trace Exact Outgoing Values

**Files:**
- Create: `src/security/provenance-tracker.ts`
- Test: `tests/security/provenance-tracker.test.ts`
- Reuse: `src/security/secret-scanner.ts`
- Reuse: `src/security/secret-redactor.ts`

### Step 1: Write the failing tracker tests

Cover:
- registration emits a full SHA-256 origin reference
- source raw text remains available only through in-memory tracing
- durable source summary exposes a redacted preview, not raw secret text
- exact scalar copy inherits source label
- exact nested object and array values are traced deterministically
- exact line copy inherits source label
- candidates shorter than 8 characters do not taint outgoing values
- bounded candidate saturation conservatively taints outgoing values instead of dropping lineage
- unrelated outgoing values stay `unknown/public`
- secret scanner upgrades outgoing confidentiality to `private`
- multiple origins join to the strictest label

Use a source containing a fake API key and a second source containing an untrusted browser value.

### Step 2: Run RED

Run:

```bash
npx vitest run tests/security/provenance-tracker.test.ts
```

Expected: fail because the tracker module does not exist.

### Step 3: Implement deterministic source registration and tracing

Create:

```ts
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

export interface RegisterSourceInput {
  readonly kind: ProvenanceSourceKind;
  readonly content: string;
  readonly integrity: IntegrityLabel;
  readonly confidentiality?: ConfidentialityLabel;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface SourceSummary {
  readonly origin: string;
  readonly kind: ProvenanceSourceKind;
  readonly label: ProvenanceLabel;
  readonly preview: string;
}

export class ProvenanceTracker {
  registerSource(input: RegisterSourceInput): SourceSummary;
  traceArguments(args: unknown): ProvenanceTrace;
}
```

Implementation constraints:
- origin is `sha256:<64 lowercase hex chars>`
- raw text and candidate values are held in private in-memory records only
- preview is redacted and bounded
- candidate extraction handles full text, non-empty lines, scalars, and structured leaf values
- candidate minimum length is 8 characters
- comparison is exact string equality or exact string containment only
- no fuzzy matching, model call, or semantic inference
- recursive traversal sorts object keys before tracing
- scanner findings upgrade confidentiality even if no prior source matches

### Step 4: Run GREEN and audit

Run:

```bash
npx vitest run tests/security/provenance-tracker.test.ts
npx eslint src/security/provenance-tracker.ts tests/security/provenance-tracker.test.ts
git diff --check -- src/security/provenance-tracker.ts tests/security/provenance-tracker.test.ts
```

Audit:
- raw spans cannot escape through `SourceSummary` or `ProvenanceTrace`
- metadata cannot inject raw content into receipts
- nested traversal is stable across object insertion order
- no compact CID is treated as an authority

## Task 3: Define Sink Classes, Policy, and Durable Receipts

**Files:**
- Create: `src/security/taint-receipt.ts`
- Create: `src/security/taint-sink-gate.ts`
- Test: `tests/security/taint-sink-gate.test.ts`

### Step 1: Write the failing policy matrix tests

Cover every required cell:
- `none` and `read-only` always emit receipt-only
- trusted consequential value allows
- untrusted `local-write`, `local-exec`, `destructive`, `external-communication`, and `gui-mutation` require approval
- unknown `local-exec`, `destructive`, and `external-communication` require approval
- unknown `local-write` and `gui-mutation` emit receipt-only
- private `local-exec`, `destructive`, and `external-communication` block
- private local operations do not become externally exfiltrating by classification error
- action digests are stable across object key order and change when executor bytes or cwd change

### Step 2: Run RED

Run:

```bash
npx vitest run tests/security/taint-sink-gate.test.ts
```

Expected: fail because the gate modules do not exist.

### Step 3: Implement canonical actions, receipts, and policy

Create:

```ts
export type TaintSinkKind =
  | "none"
  | "read-only"
  | "local-write"
  | "local-exec"
  | "destructive"
  | "external-communication"
  | "gui-mutation";

export type TaintVerdict = "receipt" | "allow" | "require-approval" | "block";

export interface TaintReceipt {
  readonly id: string;
  readonly sessionId: string;
  readonly createdAt: string;
  readonly sink: TaintSinkKind;
  readonly verdict: TaintVerdict;
  readonly actionDigest: string;
  readonly tool: string;
  readonly cwd: string;
  readonly label: ProvenanceLabel;
  readonly originPreviews: readonly SourceSummary[];
  readonly reason: string;
}

export interface TaintSinkEvaluation {
  readonly receipt: TaintReceipt;
  readonly verdict: TaintVerdict;
}
```

Use a stable recursive JSON serializer for digest input. Keep the plain receipt digest distinct from `ApprovalBinding.actionHash`, which is a secret-key HMAC.

Add classifier helpers for standard agent tools, runtime tools, browser actions, and computer-use actions. Unknown tools default conservatively:
- read-shaped tools can be classified explicitly
- unknown mutation-shaped tools require approval

### Step 4: Run GREEN and audit

Run:

```bash
npx vitest run tests/security/taint-sink-gate.test.ts
npx eslint src/security/taint-receipt.ts src/security/taint-sink-gate.ts tests/security/taint-sink-gate.test.ts
git diff --check -- src/security/taint-receipt.ts src/security/taint-sink-gate.ts tests/security/taint-sink-gate.test.ts
```

Audit:
- private-to-external is fail-closed
- private-to-opaque-shell and private-to-destructive paths are fail-closed
- classifier defaults cannot silently downgrade an unfamiliar consequential tool
- digest covers exact tool, serialized args, and cwd
- receipt previews are already redacted

## Task 4: Add Queue-Backed Approval Decisions With Binding Re-Pin

**Files:**
- Modify: `src/session/approval-queue.ts`
- Create: `src/security/taint-approval-coordinator.ts`
- Create: `src/security/approval-queue-decision-broker.ts`
- Test: `tests/session/approval-queue.test.ts`
- Create: `tests/security/taint-approval-coordinator.test.ts`
- Reuse: `src/security/approval-binding.ts`
- Reuse: `src/security/hash-audit-chain.ts`

### Step 1: Extend the queue payload union under test

Add failing tests that enqueue a typed payload:

```ts
{
  kind: "taint-sink",
  receipt,
  binding,
}
```

Prove malformed receipt or binding payloads are rejected.

Run RED:

```bash
npx vitest run tests/session/approval-queue.test.ts
```

### Step 2: Add the typed payload and validate it

Extend `ApprovalPayload` with:

```ts
export interface TaintSinkPayload {
  readonly kind: "taint-sink";
  readonly receipt: TaintReceipt;
  readonly binding: ApprovalBinding;
}
```

Validate required fields without weakening validation for any existing payload type.

Run GREEN:

```bash
npx vitest run tests/session/approval-queue.test.ts
```

### Step 3: Write the failing broker and coordinator tests

Cover:
- receipt-only decisions append to audit chain and return without queueing
- allow decisions append to audit chain and return without queueing
- blocked decisions append receipt and deny without queueing
- approval-required decision enqueues a typed payload and waits
- matching allow decision succeeds only after `ApprovalBinder.verify`
- deny decision rejects execution
- expiration rejects execution
- missing broker rejects execution
- action drift between queue decision and executor re-pin rejects execution
- missing or invalid binding rejects execution
- broker disposal rejects unresolved requests

### Step 4: Run RED

Run:

```bash
npx vitest run tests/security/taint-approval-coordinator.test.ts
```

Expected: fail because coordinator and broker do not exist.

### Step 5: Implement the broker and coordinator

Create:

```ts
export interface TaintDecisionBroker {
  requestDecision(input: TaintDecisionRequest): Promise<"allow" | "deny">;
}

export class ApprovalQueueDecisionBroker implements TaintDecisionBroker {
  constructor(queue: ApprovalQueue);
  requestDecision(input: TaintDecisionRequest): Promise<"allow" | "deny">;
  dispose(): void;
}

export class TaintApprovalCoordinator {
  constructor(options: {
    readonly tracker: ProvenanceTracker;
    readonly binder: ApprovalBinder;
    readonly auditChain: HashAuditChain;
    readonly decisionBroker?: TaintDecisionBroker;
  });

  registerSource(input: RegisterSourceInput): SourceSummary;
  authorize(input: TaintAuthorizationInput): Promise<TaintAuthorizationResult>;
  verifyExecution(input: TaintExecutionVerificationInput): TaintExecutionVerificationResult;
}
```

Coordinator order:
1. trace outgoing args
2. classify sink
3. create and append durable receipt
4. block immediately when policy says block
5. proceed immediately for receipt-only or allow
6. fail closed when approval is required but broker is missing
7. bind exact action and cwd with existing `ApprovalBinder`
8. enqueue typed request and await matching terminal queue event
9. deny on rejection, expiration, disposal, or missing binding
10. re-pin with `ApprovalBinder.verify` immediately before execution

The broker must subscribe safely around enqueue, resolve only its matching approval ID, and remove timers/subscriptions on every terminal path.

### Step 6: Run GREEN and audit

Run:

```bash
npx vitest run tests/session/approval-queue.test.ts tests/security/taint-approval-coordinator.test.ts
npx eslint src/session/approval-queue.ts src/security/taint-approval-coordinator.ts src/security/approval-queue-decision-broker.ts tests/session/approval-queue.test.ts tests/security/taint-approval-coordinator.test.ts
git diff --check -- src/session/approval-queue.ts src/security/taint-approval-coordinator.ts src/security/approval-queue-decision-broker.ts tests/session/approval-queue.test.ts tests/security/taint-approval-coordinator.test.ts
```

Audit:
- waiting promises always terminate
- no queue record can approve a different action
- broker absence fails closed
- approval does not bypass pre-existing enforcement
- queue payloads carry receipts, not raw source spans
- taint queue transitions fail closed before fanout when durable persistence fails
- audit-chain writes use atomic fsync-and-rename persistence
- failed audit persistence permits degraded execution only for `none` and `read-only` receipts

## Task 5: Wire Standard Tools and Nested Tasks

**Files:**
- Modify: `src/core/agent-tool-context.ts`
- Modify: `src/tools/agent-tools.ts`
- Test: `tests/ui/agent-tools.test.ts`
- Create: `tests/core/agent-tool-context-taint.test.ts`

### Step 1: Write failing dispatch tests

Cover:
- standard `bash` authorization runs before command execution
- standard write/edit authorization runs before mutation
- blocked private-to-external action never calls executor
- read result registers a `tool-output` source
- nested child context inherits the same session-scoped coordinator
- missing coordinator preserves current behavior only for isolated legacy callers; production runtime wiring is enforced separately

Use injected fakes to assert call order.

### Step 2: Run RED

Run:

```bash
npx vitest run tests/ui/agent-tools.test.ts tests/core/agent-tool-context-taint.test.ts
```

### Step 3: Add the optional context dependency and explicit dispatch hooks

Extend:

```ts
export interface AgentToolContext {
  // existing fields
  readonly taintCoordinator?: TaintApprovalCoordinator;
}
```

At each consequential standard dispatch:
1. normalize the actual executor arguments
2. call `authorize`
3. stop if denied
4. call `verifyExecution` immediately before the executor
5. execute existing path unchanged
6. register returned text as `tool-output`

Do not route through generic middleware that lacks the normalized tool arguments.

### Step 4: Run GREEN and audit

Run:

```bash
npx vitest run tests/ui/agent-tools.test.ts tests/core/agent-tool-context-taint.test.ts
npx eslint src/core/agent-tool-context.ts src/tools/agent-tools.ts tests/ui/agent-tools.test.ts tests/core/agent-tool-context-taint.test.ts
git diff --check -- src/core/agent-tool-context.ts src/tools/agent-tools.ts tests/ui/agent-tools.test.ts tests/core/agent-tool-context-taint.test.ts
```

Audit:
- taint gate is before executor side effects
- child task wiring cannot lose the coordinator
- existing standard approval and sandbox checks still execute

## Task 6: Create Session Ownership and Wire Runtime-Internal Tools

**Files:**
- Modify: `src/core/runtime.ts`
- Modify: `src/daemon/kairos-rpc.ts`
- Test: `tests/core/runtime-agent-loop.test.ts`
- Create: `tests/core/runtime-taint.test.ts`
- Create: `tests/daemon/kairos-rpc-taint.test.ts`

### Step 1: Write failing ownership tests

Cover:
- runtime constructs one tracker/coordinator per session
- daemon installs an `ApprovalQueueDecisionBroker` backed by the canonical daemon queue
- standard tool context receives that coordinator
- nested context receives that same coordinator
- session restart creates a fresh tracker and invalidates prior approval state
- runtime without a daemon broker denies approval-required action

### Step 2: Run RED

Run:

```bash
npx vitest run tests/core/runtime-taint.test.ts tests/daemon/kairos-rpc-taint.test.ts
```

### Step 3: Implement session-scoped ownership

In runtime:
- construct tracker, binder, audit chain, and coordinator at session creation
- expose narrow setter/getter methods for broker installation and coordinator access
- register user prompts, inbound messages, and tool results as sources
- pass the coordinator through `buildAgentToolContext`

In daemon:
- construct one `ApprovalQueueDecisionBroker` over the durable queue
- install it on the runtime
- dispose it on shutdown/replacement

### Step 4: Write failing runtime-internal tool tests

Cover:
- inline runtime `bash` gates normalized command before `executeSafeBashDesktopCommand`
- inline runtime `computer_use` gates normalized action before `executeComputerUseAction`
- dispatched runtime tools gate normalized action before dispatch
- returned web or inbound text registers the correct untrusted source kind
- unknown mutation-shaped dispatched tool cannot silently skip enforcement

### Step 5: Run RED, implement, run GREEN

Run:

```bash
npx vitest run tests/core/runtime-agent-loop.test.ts tests/core/runtime-taint.test.ts
```

Wire the actual runtime dispatch branches, not just shared helpers that some branches bypass.

Then run:

```bash
npx vitest run tests/core/runtime-agent-loop.test.ts tests/core/runtime-taint.test.ts tests/daemon/kairos-rpc-taint.test.ts
npx eslint src/core/runtime.ts src/daemon/kairos-rpc.ts tests/core/runtime-agent-loop.test.ts tests/core/runtime-taint.test.ts tests/daemon/kairos-rpc-taint.test.ts
git diff --check -- src/core/runtime.ts src/daemon/kairos-rpc.ts tests/core/runtime-agent-loop.test.ts tests/core/runtime-taint.test.ts tests/daemon/kairos-rpc-taint.test.ts
```

Audit:
- coordinator lifetime is session-scoped
- queue broker is the daemon's canonical approval surface
- daemon replacement disposes pending waiters
- no internal runtime dispatch bypasses the gate

## Task 7: Wire Browser Provenance and Browser Mutations

**Files:**
- Modify: `src/browser/agentic-browser.ts`
- Test: `tests/browser/agentic-browser.test.ts`
- Create: `tests/browser/agentic-browser-taint.test.ts`

### Step 1: Write failing browser tests

Cover:
- navigation registers extracted DOM text as `browser-dom`
- extracted accessibility text registers as `browser-ax` when available
- hidden text remains quarantined by existing policy
- browser click/type actions gate before driver mutation
- copied untrusted browser text flowing into a browser mutation requires approval
- copied private value flowing into an external browser action blocks
- read-only browser action emits a receipt but does not queue approval

### Step 2: Run RED

Run:

```bash
npx vitest run tests/browser/agentic-browser.test.ts tests/browser/agentic-browser-taint.test.ts
```

### Step 3: Inject the coordinator and wire real orchestration boundaries

Add an optional coordinator dependency to the agentic browser options. Preserve existing quarantine and trifecta checks. Register extracted browser content after navigation/read extraction and gate normalized click/type/open actions immediately before driver dispatch.

### Step 4: Run GREEN and audit

Run:

```bash
npx vitest run tests/browser/agentic-browser.test.ts tests/browser/agentic-browser-taint.test.ts
npx eslint src/browser/agentic-browser.ts tests/browser/agentic-browser.test.ts tests/browser/agentic-browser-taint.test.ts
git diff --check -- src/browser/agentic-browser.ts tests/browser/agentic-browser.test.ts tests/browser/agentic-browser-taint.test.ts
```

Audit:
- existing hidden-text quarantine remains intact
- browser read and mutate paths are intentionally distinct
- no raw DOM/AX content enters durable receipts

## Task 8: Add Cross-Modal Visual Taint Without Overclaiming

**Files:**
- Create: `src/security/visual-taint.ts`
- Modify: `src/computer-use/perception-engine.ts`
- Test: `tests/security/visual-taint.test.ts`
- Test: `tests/computer-use/perception-cluster-wire.test.ts`
- Test: `tests/computer-use/driver-contract.test.ts`

### Step 1: Write failing visual-taint tests

Cover:
- OCR text registers as `screenshot-ocr`
- exact copied OCR text is enforceable through normal tracker tracing
- disagreement between OCR, DOM, and AX lanes emits an advisory finding only
- advisory finding never silently blocks by itself
- copied private OCR value sent externally still blocks through ordinary confidentiality policy
- GUI mutation actions classify as `gui-mutation`

### Step 2: Run RED

Run:

```bash
npx vitest run tests/security/visual-taint.test.ts tests/computer-use/perception-cluster-wire.test.ts tests/computer-use/driver-contract.test.ts
```

### Step 3: Implement two honest visual lanes

Create:

```ts
export interface VisualTaintAdvisory {
  readonly kind: "cross-modal-disagreement";
  readonly createdAt: string;
  readonly lanes: readonly ("ocr" | "dom" | "ax")[];
  readonly summary: string;
}

export function registerOcrSource(
  tracker: ProvenanceTracker,
  ocr: OCRResult,
): SourceSummary[];

export function compareVisualLanes(input: {
  readonly ocr?: string;
  readonly dom?: string;
  readonly ax?: string;
}): readonly VisualTaintAdvisory[];
```

Keep disagreement advisory-only. Do not add fuzzy semantic enforcement.

### Step 4: Run GREEN and audit

Run:

```bash
npx vitest run tests/security/visual-taint.test.ts tests/computer-use/perception-cluster-wire.test.ts tests/computer-use/driver-contract.test.ts
npx eslint src/security/visual-taint.ts src/computer-use/perception-engine.ts tests/security/visual-taint.test.ts tests/computer-use/perception-cluster-wire.test.ts tests/computer-use/driver-contract.test.ts
git diff --check -- src/security/visual-taint.ts src/computer-use/perception-engine.ts tests/security/visual-taint.test.ts tests/computer-use/perception-cluster-wire.test.ts tests/computer-use/driver-contract.test.ts
```

Audit:
- copied OCR text is enforced deterministically
- disagreement is surfaced honestly as advisory
- no claim implies measured visual false-positive rates

## Task 9: Prove the Taint Layer With Real Attack Scenarios

**Files:**
- Create: `tests/security/taint-live-proof.test.ts`
- Create: `scripts/prove-taint-substrate.mjs`
- Modify: `package.json`

### Step 1: Write a failing end-to-end proof test

Use a disposable temp repository and real queue/binder/audit-chain components. Prove:
- untrusted web value copied into local command queues approval before execution
- allowed approval executes only the bound command
- command mutation after approval is denied
- private `.env` value copied into an external action blocks without queueing
- missing broker denies approval-required mutation
- durable receipt contains redacted preview and full action digest, not secret text

### Step 2: Run RED

Run:

```bash
npx vitest run tests/security/taint-live-proof.test.ts
```

### Step 3: Implement the disposable proof script

Add:

```json
{
  "scripts": {
    "prove:taint": "node scripts/prove-taint-substrate.mjs"
  }
}
```

The script must execute the proof through public production APIs and print a compact receipt summary. It must fail non-zero if any expected denial, approval, redaction, or execution observation is missing.

### Step 4: Run GREEN and inspect output

Run:

```bash
npx vitest run tests/security/taint-live-proof.test.ts
npm run prove:taint
```

Audit:
- proof invokes production code, not a parallel reimplementation
- side effect occurs only after allow
- drift and exfiltration attempts leave no side effect
- printed receipt never exposes secret material

## Task 10: Milestone-Wide Verification and Security Audit

### Step 1: Run focused security suite

Run:

```bash
npx vitest run \
  tests/security/provenance-label.test.ts \
  tests/security/provenance-tracker.test.ts \
  tests/security/taint-sink-gate.test.ts \
  tests/security/taint-approval-coordinator.test.ts \
  tests/security/visual-taint.test.ts \
  tests/security/taint-live-proof.test.ts \
  tests/security/approval-binding.test.ts \
  tests/security/hash-audit-chain.test.ts \
  tests/security/human-approval.test.ts \
  tests/security/secret-redactor.test.ts
```

### Step 2: Run integration suites

Run:

```bash
npx vitest run \
  tests/session/approval-queue.test.ts \
  tests/session/approval-queue-browser-action.test.ts \
  tests/ui/agent-tools.test.ts \
  tests/core/agent-tool-context-taint.test.ts \
  tests/core/runtime-agent-loop.test.ts \
  tests/core/runtime-taint.test.ts \
  tests/daemon/kairos-rpc-taint.test.ts \
  tests/daemon/kairos-rpc.test.ts \
  tests/daemon/sandbox-rpc.test.ts \
  tests/browser/agentic-browser.test.ts \
  tests/browser/agentic-browser-taint.test.ts \
  tests/browser/browser-tools-taint.test.ts \
  tests/desktop/companion-server.test.ts \
  tests/computer-use/computer-agent-browse-taint.test.ts \
  tests/computer-use/perception-cluster-wire.test.ts \
  tests/computer-use/driver-contract.test.ts \
  tests/unit/path-realpath.test.ts \
  tests/utils/atomic-write.test.ts \
  tests/utils/atomic-write-integration.test.ts
```

### Step 3: Run typecheck, scoped lint, and full test suite

Run:

```bash
npm run typecheck
npx eslint \
  src/security/provenance-label.ts \
  src/security/provenance-tracker.ts \
  src/security/taint-receipt.ts \
  src/security/taint-sink-gate.ts \
  src/security/taint-approval-coordinator.ts \
  src/security/approval-queue-decision-broker.ts \
  src/security/visual-taint.ts \
  src/session/approval-queue.ts \
  src/core/agent-tool-context.ts \
  src/tools/agent-tools.ts \
  src/core/runtime.ts \
  src/daemon/kairos-rpc.ts \
  src/daemon/rpc-handlers/sandbox-rpc.ts \
  src/desktop/companion-server.ts \
  src/browser/agentic-browser.ts \
  src/browser/browser-tools.ts \
  src/computer-use/computer-agent.ts \
  src/computer-use/perception-engine.ts \
  src/mobile/ios-app.ts \
  src/utils/atomic-io.ts \
  src/utils/atomic-write.ts \
  src/utils/path-realpath.ts \
  tests/security/provenance-label.test.ts \
  tests/security/provenance-tracker.test.ts \
  tests/security/taint-sink-gate.test.ts \
  tests/security/taint-approval-coordinator.test.ts \
  tests/security/visual-taint.test.ts \
  tests/security/taint-live-proof.test.ts \
  tests/core/agent-tool-context-taint.test.ts \
  tests/core/runtime-taint.test.ts \
  tests/daemon/kairos-rpc-taint.test.ts \
  tests/daemon/sandbox-rpc.test.ts \
  tests/desktop/companion-server.test.ts \
  tests/browser/agentic-browser-taint.test.ts \
  tests/browser/browser-tools-taint.test.ts \
  tests/computer-use/computer-agent-browse-taint.test.ts \
  tests/unit/path-realpath.test.ts
npm test
npm run prove:taint
```

### Step 4: Audit the diff

Inspect:

```bash
git status --short
git diff --stat origin/main...HEAD
git diff --stat
git diff --check -- \
  src/security \
  src/session/approval-queue.ts \
  src/core/agent-tool-context.ts \
  src/tools/agent-tools.ts \
  src/core/runtime.ts \
  src/daemon/kairos-rpc.ts \
  src/browser/agentic-browser.ts \
  src/computer-use/perception-engine.ts \
  tests/security \
  tests/core \
  tests/daemon \
  tests/browser \
  tests/ui/agent-tools.test.ts \
  tests/session \
  scripts/prove-taint-substrate.mjs \
  package.json
```

Security review checklist:
- no raw secret or source span survives into durable receipts
- full SHA-256 origins are authoritative everywhere
- private-to-external blocks fail closed
- approval-required actions fail closed without a broker
- queue decision is scoped to exact approval ID
- binder re-pin occurs immediately before side effect
- child tasks inherit the session coordinator
- internal runtime dispatches cannot bypass the standard-tool hook
- browser mutations gate immediately before driver call
- direct browser DOM reads register enforceable untrusted provenance
- daemon and standalone companion byte ingress bind content SHA-256 before persistence
- companion photo/file ingress is bounded before decoded-byte allocation
- sandbox execution, persistent sandbox destruction, and standalone computer-use execution cannot bypass runtime taint enforcement
- workspace writes refuse lexical, parent-symlink, and leaf-symlink escapes
- atomic writes attempt parent-directory fsync after rename
- OCR exact-copy enforcement is real; cross-modal disagreement remains advisory
- existing verification reproduction behavior still passes
- unrelated dirty geomaster and raw research files remain untouched and unstaged

## Task 11: Commit, Integrate, and Release Milestone #2

**Files:**
- Re-read: `docs/specs/2026-05-31-codex-handoff.md`
- Modify only release metadata required by the existing release process

### Step 1: Commit the implementation intentionally

Stage only taint-substrate files. Verify staged scope:

```bash
git status --short
git diff --cached --stat
git diff --cached --name-only
```

Commit without AI-attribution trailers:

```bash
git commit -m "feat: add deterministic taint substrate"
```

### Step 2: Re-read the branch-protection and release dance

Open handoff section 10 and follow it exactly. Do not restore protection before the release bump commit lands.

### Step 3: Push, open PR, run CI, and merge

Use the repository's normal GitHub flow:
- push `feat/taint-substrate`
- open a PR with proof commands and honest limitations
- inspect CI checks and logs
- fix any failures with the same TDD and audit discipline
- squash-merge only after required checks pass

### Step 4: Release and verify the published artifact

Follow the established release-bot process. Verify:

```bash
npm view wotann version
```

Confirm the published version advanced beyond `0.5.97`.

### Step 5: Start the next roadmap cycle

After milestone #2 is merged and published:
- re-read the north-star roadmap
- open a fresh branch for milestone #3
- begin relay-blind cross-surface channel and canonical session/task object with a new spec -> plan -> TDD cycle
