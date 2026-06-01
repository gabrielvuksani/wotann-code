import type { ApprovalBinding } from "./approval-binding.js";
import type { TaintReceipt } from "./taint-receipt.js";
import { ApprovalQueue, type ApprovalDecision, type RiskLevel } from "../session/approval-queue.js";

export interface TaintDecisionRequest {
  readonly sessionId: string;
  readonly receipt: TaintReceipt;
  readonly binding: ApprovalBinding;
  readonly summary?: string;
  readonly riskLevel?: RiskLevel;
}

export interface TaintDecisionBroker {
  requestDecision(input: TaintDecisionRequest): Promise<ApprovalDecision>;
}

export interface ApprovalQueueDecisionBrokerOptions {
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

export class ApprovalQueueDecisionBroker implements TaintDecisionBroker {
  private readonly queue: ApprovalQueue;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (handle: ReturnType<typeof setTimeout>) => void;
  private readonly pendingSettlers = new Set<(decision: ApprovalDecision) => void>();
  private disposed = false;

  constructor(queue: ApprovalQueue, options: ApprovalQueueDecisionBrokerOptions = {}) {
    this.queue = queue;
    this.now = options.now ?? (() => Date.now());
    this.setTimer = options.setTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));
  }

  requestDecision(input: TaintDecisionRequest): Promise<ApprovalDecision> {
    if (this.disposed) return Promise.resolve("deny");

    return new Promise((resolve) => {
      let approvalId: string | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let settled = false;
      let unsubscribe = (): void => {};

      const settle = (decision: ApprovalDecision): void => {
        if (settled) return;
        settled = true;
        if (timer) this.clearTimer(timer);
        unsubscribe();
        this.pendingSettlers.delete(settle);
        resolve(decision);
      };

      this.pendingSettlers.add(settle);
      unsubscribe = this.queue.subscribe((event) => {
        if (approvalId === null || event.approvalId !== approvalId) return;
        if (event.type === "expired") settle("deny");
        if (event.type === "decided") settle(event.decision ?? "deny");
      });

      try {
        const ttlMs = Math.max(0, input.binding.expiresAt - this.now());
        const record = this.queue.enqueue({
          sessionId: input.sessionId,
          payload: { kind: "taint-sink", receipt: input.receipt, binding: input.binding },
          summary: input.summary ?? input.receipt.reason,
          riskLevel: input.riskLevel ?? "high",
          ttlMs,
        });
        approvalId = record.approvalId;

        if (ttlMs <= 0) {
          this.queue.sweepExpired();
          settle("deny");
          return;
        }
        timer = this.setTimer(() => {
          this.queue.sweepExpired();
          settle("deny");
        }, ttlMs);

        const current = this.queue.getRecord(record.approvalId);
        if (current?.state === "expired") settle("deny");
        if (current?.state === "decided") settle(current.decision ?? "deny");
      } catch {
        settle("deny");
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const settle of [...this.pendingSettlers]) settle("deny");
  }
}
