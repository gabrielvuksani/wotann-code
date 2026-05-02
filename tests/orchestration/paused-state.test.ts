import { describe, expect, it } from "vitest";

import {
  cancelPause,
  isIllegalTransition,
  makeAgentState,
  pauseAwaiting,
  resumeWithInput,
} from "../../src/orchestration/paused-state.js";

describe("paused-state", () => {
  describe("makeAgentState", () => {
    it("starts in 'running' status", () => {
      const s = makeAgentState();
      expect(s.status).toBe("running");
      expect(s.pauseReason).toBeNull();
      expect(s.lastInput).toBeNull();
      expect(s.transitionCount).toBe(0);
    });

    it("returns a frozen state", () => {
      const s = makeAgentState();
      expect(Object.isFrozen(s)).toBe(true);
    });
  });

  describe("pauseAwaiting", () => {
    it("transitions running -> paused_awaiting_input", () => {
      const s0 = makeAgentState();
      const s1 = pauseAwaiting(s0, "needs 2FA code");
      if (isIllegalTransition(s1)) throw new Error("should not be illegal");
      expect(s1.status).toBe("paused_awaiting_input");
      expect(s1.pauseReason).toBe("needs 2FA code");
      expect(s1.transitionCount).toBe(1);
    });

    it("rejects empty reason", () => {
      const s0 = makeAgentState();
      const r = pauseAwaiting(s0, "");
      expect(isIllegalTransition(r)).toBe(true);
    });

    it("rejects pause from non-running state", () => {
      const s0 = makeAgentState();
      const s1 = pauseAwaiting(s0, "first pause");
      if (isIllegalTransition(s1)) throw new Error("setup failed");
      const s2 = pauseAwaiting(s1, "second pause");
      expect(isIllegalTransition(s2)).toBe(true);
    });

    it("does not mutate the input state", () => {
      const s0 = makeAgentState();
      const before = { ...s0 };
      pauseAwaiting(s0, "test");
      expect(s0).toEqual(before);
    });
  });

  describe("resumeWithInput", () => {
    it("transitions paused_awaiting_input -> running with lastInput recorded", () => {
      const s0 = makeAgentState();
      const s1 = pauseAwaiting(s0, "give me a code");
      if (isIllegalTransition(s1)) throw new Error("setup failed");
      const s2 = resumeWithInput(s1, "123456");
      if (isIllegalTransition(s2)) throw new Error("should resume");
      expect(s2.status).toBe("running");
      expect(s2.lastInput).toBe("123456");
      expect(s2.pauseReason).toBeNull();
      expect(s2.transitionCount).toBe(2);
    });

    it("rejects resume from running state", () => {
      const s0 = makeAgentState();
      const r = resumeWithInput(s0, "anything");
      expect(isIllegalTransition(r)).toBe(true);
    });

    it("rejects empty input", () => {
      const s0 = makeAgentState();
      const s1 = pauseAwaiting(s0, "reason");
      if (isIllegalTransition(s1)) throw new Error("setup failed");
      const r = resumeWithInput(s1, "");
      expect(isIllegalTransition(r)).toBe(true);
    });
  });

  describe("cancelPause", () => {
    it("transitions paused_awaiting_input -> failed", () => {
      const s0 = makeAgentState();
      const s1 = pauseAwaiting(s0, "blocked");
      if (isIllegalTransition(s1)) throw new Error("setup failed");
      const s2 = cancelPause(s1);
      if (isIllegalTransition(s2)) throw new Error("should cancel");
      expect(s2.status).toBe("failed");
      expect(s2.lastInput).toBe("blocked"); // pause reason preserved as lastInput
    });

    it("rejects cancel from running", () => {
      const s0 = makeAgentState();
      const r = cancelPause(s0);
      expect(isIllegalTransition(r)).toBe(true);
    });
  });

  describe("immutability invariants", () => {
    it("each transition increments transitionCount", () => {
      const s0 = makeAgentState();
      const s1 = pauseAwaiting(s0, "r1");
      if (isIllegalTransition(s1)) throw new Error();
      const s2 = resumeWithInput(s1, "i1");
      if (isIllegalTransition(s2)) throw new Error();
      expect(s2.transitionCount).toBe(2);
    });

    it("returned states are frozen", () => {
      const s0 = makeAgentState();
      const s1 = pauseAwaiting(s0, "reason");
      if (isIllegalTransition(s1)) throw new Error();
      expect(Object.isFrozen(s1)).toBe(true);
    });
  });
});
