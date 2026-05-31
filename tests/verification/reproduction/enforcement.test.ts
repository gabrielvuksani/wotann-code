import { describe, it, expect } from "vitest";
import { enforceReproductionVerdict } from "../../../src/verification/reproduction/enforcement.js";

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
});
