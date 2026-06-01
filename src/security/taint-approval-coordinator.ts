import {
  ApprovalBinder,
  type ApprovalBinding,
  type CanonicalAction,
  type VerifyResult,
} from "./approval-binding.js";
import type { TaintDecisionBroker } from "./approval-queue-decision-broker.js";
import { HashAuditChain } from "./hash-audit-chain.js";
import {
  ProvenanceTracker,
  type RegisterSourceInput,
  type SourceSummary,
} from "./provenance-tracker.js";
import { evaluateTaintSink } from "./taint-sink-gate.js";
import {
  digestTaintAction,
  stableSerialize,
  type TaintAction,
  type TaintReceipt,
  type TaintSinkKind,
} from "./taint-receipt.js";
import type { VisualTaintAdvisory } from "./visual-taint.js";

export type TaintAuthorizationResult =
  | {
      readonly authorized: true;
      readonly receipt: TaintReceipt;
      readonly binding?: ApprovalBinding;
      readonly warning?: string;
    }
  | {
      readonly authorized: false;
      readonly receipt: TaintReceipt;
      readonly reason: string;
    };

export interface TaintAuthorizationInput {
  readonly sessionId: string;
  readonly action: TaintAction;
  readonly sink?: TaintSinkKind;
}

export interface TaintExecutionVerificationInput {
  readonly authorization: TaintAuthorizationResult;
  readonly action: TaintAction;
}

export interface TaintApprovalCoordinatorOptions {
  readonly tracker: ProvenanceTracker;
  readonly binder: ApprovalBinder;
  readonly auditChain: HashAuditChain;
  readonly decisionBroker?: TaintDecisionBroker;
  readonly persistAuditChain?: () => void;
}

export class TaintApprovalCoordinator {
  private readonly tracker: ProvenanceTracker;
  private readonly binder: ApprovalBinder;
  private readonly auditChain: HashAuditChain;
  private readonly persistAuditChain: (() => void) | undefined;
  private decisionBroker: TaintDecisionBroker | undefined;

  constructor(options: TaintApprovalCoordinatorOptions) {
    this.tracker = options.tracker;
    this.binder = options.binder;
    this.auditChain = options.auditChain;
    this.decisionBroker = options.decisionBroker;
    this.persistAuditChain = options.persistAuditChain;
  }

  setDecisionBroker(decisionBroker: TaintDecisionBroker | undefined): void {
    this.decisionBroker = decisionBroker;
  }

  registerSource(input: RegisterSourceInput): SourceSummary {
    return this.tracker.registerSource(input);
  }

  recordVisualAdvisory(sessionId: string, advisory: VisualTaintAdvisory): void {
    this.appendAudit("visual-taint-advisory", sessionId, { advisory });
  }

  async authorize(input: TaintAuthorizationInput): Promise<TaintAuthorizationResult> {
    const trace = this.tracker.traceArguments(input.action.args);
    const evaluation = evaluateTaintSink({
      sessionId: input.sessionId,
      action: input.action,
      label: trace.label,
      sources: trace.sources,
      sink: input.sink,
    });
    const receiptPersisted = this.appendAudit("taint-receipt", input.sessionId, {
      receipt: evaluation.receipt,
    });

    if (evaluation.verdict === "block") {
      return this.deny(input.sessionId, evaluation.receipt, evaluation.receipt.reason);
    }
    if (
      !receiptPersisted &&
      (evaluation.verdict !== "receipt" || !isNonMutatingReceipt(evaluation.receipt))
    ) {
      return this.deny(input.sessionId, evaluation.receipt, "receipt persistence failed closed");
    }
    if (evaluation.verdict === "receipt") {
      return Object.freeze({
        authorized: true,
        receipt: evaluation.receipt,
        ...(receiptPersisted ? {} : { warning: "receipt persisted in memory only" }),
      });
    }
    if (evaluation.verdict === "allow") {
      return Object.freeze({ authorized: true, receipt: evaluation.receipt });
    }
    if (!this.decisionBroker) {
      return this.deny(input.sessionId, evaluation.receipt, "approval broker unavailable");
    }

    const binding = Object.freeze({ ...this.binder.bind(toCanonicalAction(input.action)) });
    let decision: "allow" | "deny";
    try {
      decision = await this.decisionBroker.requestDecision({
        sessionId: input.sessionId,
        receipt: evaluation.receipt,
        binding,
      });
    } catch {
      return this.deny(input.sessionId, evaluation.receipt, "approval broker failed closed");
    }
    if (decision !== "allow") {
      return this.deny(input.sessionId, evaluation.receipt, "approval denied");
    }
    if (!this.appendAudit("taint-approval-allowed", input.sessionId, {
      receiptId: evaluation.receipt.id,
      bindingId: binding.bindingId,
    })) {
      return this.deny(input.sessionId, evaluation.receipt, "approval receipt persistence failed closed");
    }
    return Object.freeze({ authorized: true, receipt: evaluation.receipt, binding });
  }

  verifyExecution(input: TaintExecutionVerificationInput): VerifyResult {
    if (!input.authorization.authorized) {
      return { ok: false, reason: input.authorization.reason };
    }
    if (digestTaintAction(input.action) !== input.authorization.receipt.actionDigest) {
      return this.denyExecution(
        input.authorization.receipt,
        "action digest drift: executor input changed since authorization",
      );
    }
    if (!input.authorization.binding) {
      if (input.authorization.receipt.verdict === "require-approval") {
        return this.denyExecution(input.authorization.receipt, "missing approval binding");
      }
      const persisted = this.appendAudit("taint-execution-allowed", "system", {
        receiptId: input.authorization.receipt.id,
      });
      if (!persisted && !isNonMutatingReceipt(input.authorization.receipt)) {
        return this.denyExecution(input.authorization.receipt, "execution receipt persistence failed closed");
      }
      return { ok: true };
    }

    const result = this.binder.verify(
      input.authorization.binding,
      toCanonicalAction(input.action),
    );
    const persisted = this.appendAudit(result.ok ? "taint-execution-allowed" : "taint-execution-denied", "system", {
      receiptId: input.authorization.receipt.id,
      bindingId: input.authorization.binding.bindingId,
      ...(result.ok ? {} : { reason: result.reason }),
    });
    return result.ok && !persisted
      ? { ok: false, reason: "execution receipt persistence failed closed" }
      : result;
  }

  private denyExecution(receipt: TaintReceipt, reason: string): VerifyResult {
    this.appendAudit("taint-execution-denied", "system", {
      receiptId: receipt.id,
      reason,
    });
    return { ok: false, reason };
  }

  private deny(sessionId: string, receipt: TaintReceipt, reason: string): TaintAuthorizationResult {
    this.appendAudit("taint-authorization-denied", sessionId, {
      receiptId: receipt.id,
      reason,
    });
    return Object.freeze({ authorized: false, receipt, reason });
  }

  private appendAudit(action: string, actor: string, data: Record<string, unknown>): boolean {
    this.auditChain.append(action, actor, data);
    if (!this.persistAuditChain) return true;
    try {
      this.persistAuditChain();
      return true;
    } catch {
      this.auditChain.append("taint-audit-persistence-warning", actor, {
        failedAction: action,
      });
      return false;
    }
  }
}

export function toCanonicalAction(action: TaintAction): CanonicalAction {
  return {
    tool: action.tool,
    args: [stableSerialize(action.args)],
    cwd: action.cwd,
  };
}

function isNonMutatingReceipt(receipt: TaintReceipt): boolean {
  return receipt.sink === "none" || receipt.sink === "read-only";
}
