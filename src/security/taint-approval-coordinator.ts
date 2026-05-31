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

export type TaintAuthorizationResult =
  | {
      readonly authorized: true;
      readonly receipt: TaintReceipt;
      readonly binding?: ApprovalBinding;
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
}

export class TaintApprovalCoordinator {
  private readonly tracker: ProvenanceTracker;
  private readonly binder: ApprovalBinder;
  private readonly auditChain: HashAuditChain;
  private decisionBroker: TaintDecisionBroker | undefined;

  constructor(options: TaintApprovalCoordinatorOptions) {
    this.tracker = options.tracker;
    this.binder = options.binder;
    this.auditChain = options.auditChain;
    this.decisionBroker = options.decisionBroker;
  }

  setDecisionBroker(decisionBroker: TaintDecisionBroker | undefined): void {
    this.decisionBroker = decisionBroker;
  }

  registerSource(input: RegisterSourceInput): SourceSummary {
    return this.tracker.registerSource(input);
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
    this.auditChain.append("taint-receipt", input.sessionId, { receipt: evaluation.receipt });

    if (evaluation.verdict === "block") {
      return this.deny(input.sessionId, evaluation.receipt, evaluation.receipt.reason);
    }
    if (evaluation.verdict === "receipt" || evaluation.verdict === "allow") {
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
    this.auditChain.append("taint-approval-allowed", input.sessionId, {
      receiptId: evaluation.receipt.id,
      bindingId: binding.bindingId,
    });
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
      this.auditChain.append("taint-execution-allowed", "system", {
        receiptId: input.authorization.receipt.id,
      });
      return { ok: true };
    }

    const result = this.binder.verify(
      input.authorization.binding,
      toCanonicalAction(input.action),
    );
    this.auditChain.append(result.ok ? "taint-execution-allowed" : "taint-execution-denied", "system", {
      receiptId: input.authorization.receipt.id,
      bindingId: input.authorization.binding.bindingId,
      ...(result.ok ? {} : { reason: result.reason }),
    });
    return result;
  }

  private denyExecution(receipt: TaintReceipt, reason: string): VerifyResult {
    this.auditChain.append("taint-execution-denied", "system", {
      receiptId: receipt.id,
      reason,
    });
    return { ok: false, reason };
  }

  private deny(sessionId: string, receipt: TaintReceipt, reason: string): TaintAuthorizationResult {
    this.auditChain.append("taint-authorization-denied", sessionId, {
      receiptId: receipt.id,
      reason,
    });
    return Object.freeze({ authorized: false, receipt, reason });
  }
}

export function toCanonicalAction(action: TaintAction): CanonicalAction {
  return {
    tool: action.tool,
    args: [stableSerialize(action.args)],
    cwd: action.cwd,
  };
}
