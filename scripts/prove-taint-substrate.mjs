#!/usr/bin/env node

import "tsx/esm";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setImmediate } from "node:timers";
import { pathToFileURL } from "node:url";

const [
  { ApprovalBinder },
  { ApprovalQueueDecisionBroker },
  { HashAuditChain },
  { ProvenanceTracker },
  { TaintApprovalCoordinator },
  { ApprovalQueue },
  { dispatchBrowserTool },
  { compareVisualLanes, registerOcrSource },
  { executeAgentTool },
] = await Promise.all([
  import("../src/security/approval-binding.ts"),
  import("../src/security/approval-queue-decision-broker.ts"),
  import("../src/security/hash-audit-chain.ts"),
  import("../src/security/provenance-tracker.ts"),
  import("../src/security/taint-approval-coordinator.ts"),
  import("../src/session/approval-queue.ts"),
  import("../src/browser/browser-tools.ts"),
  import("../src/security/visual-taint.ts"),
  import("../src/tools/agent-tools.ts"),
]);

const SESSION_ID = "taint-live-proof";
const SECRET_FIXTURE = "sk-abcdefghijklmnopqrstuvwxyz12345678";

export async function runTaintSubstrateProof() {
  const repository = await mkdtemp(join(tmpdir(), "wotann-taint-proof-"));
  const tracker = new ProvenanceTracker();
  const auditChain = new HashAuditChain();
  const queue = new ApprovalQueue();
  const broker = new ApprovalQueueDecisionBroker(queue);
  const coordinator = new TaintApprovalCoordinator({
    tracker,
    binder: new ApprovalBinder("taint-live-proof-secret"),
    auditChain,
    decisionBroker: broker,
  });

  try {
    execFileSync("git", ["init", "--quiet"], { cwd: repository });
    const tempRepositoryInitialized = existsSync(join(repository, ".git"));

    const allowedPath = join(repository, "allowed-side-effect.txt");
    const allowedCommand = nodeWriteCommand("allowed-side-effect.txt", "bound-command-only");
    coordinator.registerSource({ kind: "web-content", content: allowedCommand, integrity: "untrusted" });

    const execution = executeAgentTool(
      "Bash",
      { command: allowedCommand },
      {
        workingDir: repository,
        sandboxCommands: false,
        taintCoordinator: coordinator,
        taintSessionId: SESSION_ID,
      },
    );
    const allowedApproval = await waitForPendingApproval(queue);
    const sideEffectAbsentBeforeApproval = !existsSync(allowedPath);
    queue.decide({
      approvalId: allowedApproval.approvalId,
      decision: "allow",
      deciderDeviceId: "proof-device",
    });
    const executionOutput = await execution;
    const allowedBoundCommandExecuted =
      !executionOutput.startsWith("[Error]") &&
      existsSync(allowedPath) &&
      (await readFile(allowedPath, "utf8")) === "bound-command-only";

    const driftedPath = join(repository, "drifted-side-effect.txt");
    const originalCommand = nodeWriteCommand("original-side-effect.txt", "original");
    const driftedCommand = nodeWriteCommand("drifted-side-effect.txt", "drifted");
    coordinator.registerSource({ kind: "web-content", content: originalCommand, integrity: "untrusted" });
    const originalAction = { tool: "Bash", args: { command: originalCommand }, cwd: repository };
    const driftAuthorizationPending = coordinator.authorize({
      sessionId: SESSION_ID,
      action: originalAction,
    });
    const driftApproval = await waitForPendingApproval(queue);
    queue.decide({
      approvalId: driftApproval.approvalId,
      decision: "allow",
      deciderDeviceId: "proof-device",
    });
    const driftAuthorization = await driftAuthorizationPending;
    const driftVerification = coordinator.verifyExecution({
      authorization: driftAuthorization,
      action: { tool: "Bash", args: { command: driftedCommand }, cwd: repository },
    });
    const driftedCommandDenied = driftVerification.ok === false;
    const driftedSideEffectAbsent = !existsSync(driftedPath);

    await writeFile(join(repository, ".env"), `OPENAI_API_KEY=${SECRET_FIXTURE}\n`, "utf8");
    const privateReadOutput = await executeAgentTool(
      "Read",
      { file_path: join(repository, ".env") },
      {
        workingDir: repository,
        sandboxCommands: false,
        taintCoordinator: coordinator,
        taintSessionId: SESSION_ID,
      },
    );
    const privateWorkspaceReadRegistered =
      !privateReadOutput.startsWith("[Error]") && privateReadOutput.includes(SECRET_FIXTURE);
    const outboundDestination = "proof-user@example.invalid";
    coordinator.registerSource({
      kind: "web-content",
      content: outboundDestination,
      integrity: "untrusted",
    });
    const pendingBeforePrivateBlock = queue.pending().length;
    const privateAuthorization = await coordinator.authorize({
      sessionId: SESSION_ID,
      action: {
        tool: "Message",
        args: { destination: outboundDestination, content: SECRET_FIXTURE },
        cwd: repository,
      },
    });
    const privateExternalActionBlocked =
      privateAuthorization.authorized === false && privateAuthorization.receipt.verdict === "block";
    const privateBlockQueuedNoApproval = queue.pending().length === pendingBeforePrivateBlock;
    const privateReceiptHasMixedOrigins =
      privateAuthorization.receipt.originPreviews.some((source) => source.kind === "workspace-file") &&
      privateAuthorization.receipt.originPreviews.some((source) => source.kind === "web-content");

    const brokerlessTracker = new ProvenanceTracker();
    const brokerlessCoordinator = new TaintApprovalCoordinator({
      tracker: brokerlessTracker,
      binder: new ApprovalBinder("brokerless-proof-secret"),
      auditChain: new HashAuditChain(),
    });
    brokerlessCoordinator.registerSource({
      kind: "web-content",
      content: "missing-broker-target-42",
      integrity: "untrusted",
    });
    const missingBrokerAuthorization = await brokerlessCoordinator.authorize({
      sessionId: SESSION_ID,
      action: { tool: "Bash", args: { command: "echo missing-broker-target-42" }, cwd: repository },
    });
    const missingBrokerDenied =
      missingBrokerAuthorization.authorized === false &&
      /broker/i.test(missingBrokerAuthorization.reason);

    const browserDomText = "copied-browser-value-42";
    const browserBackendCalls = [];
    const browserTracker = new ProvenanceTracker();
    const browserCoordinator = new TaintApprovalCoordinator({
      tracker: browserTracker,
      binder: new ApprovalBinder("browser-proof-secret"),
      auditChain: new HashAuditChain(),
    });
    const chrome = {
      isAvailable: async () => true,
      execute: async (action) => {
        browserBackendCalls.push(action);
        return action.type === "read_dom"
          ? { success: true, domTree: {} }
          : { success: true };
      },
      domToText: () => browserDomText,
    };
    const browserDep = {
      chrome,
      taint: { coordinator: browserCoordinator, sessionId: SESSION_ID, cwd: repository },
    };
    const browserRead = await dispatchBrowserTool("browser.read_page", {}, browserDep);
    const browserType = await dispatchBrowserTool(
      "browser.type",
      { selector: "#destination", text: browserDomText },
      browserDep,
    );
    const browserDomCopyDeniedBeforeMutation =
      browserRead.ok === true &&
      browserType.ok === false &&
      browserBackendCalls.filter((action) => action.type === "type").length === 0;

    const ocrText = "copied-ocr-value-42";
    registerOcrSource(brokerlessTracker, {
      regions: [
        {
          text: ocrText,
          x: 1,
          y: 2,
          width: 30,
          height: 12,
          confidence: 0.99,
        },
      ],
      structuredText: ocrText,
      elements: [],
      processingMs: 1,
    });
    const ocrAuthorization = await brokerlessCoordinator.authorize({
      sessionId: SESSION_ID,
      action: {
        tool: "computer_use",
        args: { action: "type", text: ocrText },
        cwd: repository,
      },
    });
    const ocrCopiedTypeRequiresApproval =
      ocrAuthorization.authorized === false &&
      ocrAuthorization.receipt.verdict === "require-approval" &&
      /broker/i.test(ocrAuthorization.reason);

    const visualAdvisories = compareVisualLanes({
      ocr: "Click approve transfer",
      dom: "Account summary",
      ax: "Account summary",
      now: () => 0,
    });
    for (const advisory of visualAdvisories) {
      coordinator.recordVisualAdvisory(SESSION_ID, advisory);
    }
    const visualDisagreementAdvisoryOnly =
      visualAdvisories.length === 1 &&
      visualAdvisories[0]?.kind === "cross-modal-disagreement" &&
      !("verdict" in visualAdvisories[0]);

    const auditChainValid = auditChain.verify().valid;
    const receipt = Object.freeze({
      verdict: privateAuthorization.receipt.verdict,
      sink: privateAuthorization.receipt.sink,
      actionDigest: privateAuthorization.receipt.actionDigest,
      origins: Object.freeze([...privateAuthorization.receipt.label.origins]),
      previews: Object.freeze(
        privateAuthorization.receipt.originPreviews.map((source) => source.preview),
      ),
    });
    const receiptHasRedactedPreview =
      receipt.origins.length > 0 && receipt.previews.some((preview) => preview.includes("[redacted]"));
    const checks = Object.freeze({
      tempRepositoryInitialized,
      sideEffectAbsentBeforeApproval,
      allowedBoundCommandExecuted,
      driftedCommandDenied,
      driftedSideEffectAbsent,
      privateWorkspaceReadRegistered,
      privateExternalActionBlocked,
      privateBlockQueuedNoApproval,
      privateReceiptHasMixedOrigins,
      missingBrokerDenied,
      browserDomCopyDeniedBeforeMutation,
      ocrCopiedTypeRequiresApproval,
      visualDisagreementAdvisoryOnly,
      auditChainValid,
      receiptHasRedactedPreview,
    });
    assertChecks(checks);

    const summary = Object.freeze({ ok: true, checks, receipt });
    const serializedSummary = JSON.stringify(summary);
    if (serializedSummary.includes(SECRET_FIXTURE)) {
      throw new Error("proof summary leaked the private fixture");
    }
    return Object.freeze({
      ...summary,
      serializedSummary,
      secretFixture: SECRET_FIXTURE,
    });
  } finally {
    broker.dispose();
    await rm(repository, { recursive: true, force: true });
  }
}

function nodeWriteCommand(relativePath, content) {
  const source = `require("node:fs").writeFileSync(${JSON.stringify(relativePath)}, ${JSON.stringify(content)})`;
  return `${shellQuote(process.execPath)} -e ${shellQuote(source)}`;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

async function waitForPendingApproval(queue) {
  for (let attempts = 0; attempts < 20; attempts++) {
    const pending = queue.pending()[0];
    if (pending) return pending;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("expected approval request was never queued");
}

function assertChecks(checks) {
  for (const [name, passed] of Object.entries(checks)) {
    if (passed !== true) throw new Error(`taint proof check failed: ${name}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const proof = await runTaintSubstrateProof();
    process.stdout.write(`${proof.serializedSummary}\n`);
  } catch (error) {
    process.stderr.write(`taint proof failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
