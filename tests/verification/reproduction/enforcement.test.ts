import { describe, it, expect } from "vitest";
import {
  allowsAutonomousCompletion,
  enforceReproductionVerdict,
} from "../../../src/verification/reproduction/enforcement.js";

describe("enforceReproductionVerdict (asymmetric — false-pass is the moat-killer)", () => {
  it("BLOCKS tamper and contradicted", () => {
    expect(enforceReproductionVerdict("tamper").action).toBe("block");
    expect(enforceReproductionVerdict("contradicted").action).toBe("block");
  });

  it("SURFACES weak-tests (reproduction passed; warn, don't block)", () => {
    expect(enforceReproductionVerdict("weak-tests").action).toBe("surface");
  });

  it("ESCALATES infra-error (couldn't verify — never silently allow)", () => {
    expect(enforceReproductionVerdict("infra-error").action).toBe("escalate");
  });

  it("ALLOWS reproduced", () => {
    expect(enforceReproductionVerdict("reproduced").action).toBe("allow");
  });

  it("only completes autonomous execution for allow or surfaced advisory", () => {
    expect(allowsAutonomousCompletion(enforceReproductionVerdict("reproduced"))).toBe(true);
    expect(allowsAutonomousCompletion(enforceReproductionVerdict("weak-tests"))).toBe(true);
    expect(allowsAutonomousCompletion(enforceReproductionVerdict("tamper"))).toBe(false);
    expect(allowsAutonomousCompletion(enforceReproductionVerdict("contradicted"))).toBe(false);
    expect(allowsAutonomousCompletion(enforceReproductionVerdict("infra-error"))).toBe(false);
  });
});
