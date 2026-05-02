import { describe, it, expect } from "vitest";

import {
  runArchitectImplement,
  _fixtureSpecForTesting,
  _fixtureImplForTesting,
  type LlmCallable,
} from "../../src/orchestration/architect-implement.js";

describe("architect-implement", () => {
  it("uses honest fixture stubs when no LLMs are wired", async () => {
    const result = await runArchitectImplement("build a calculator");
    expect(result.architectStub).toBe(true);
    expect(result.implementerStub).toBe(true);
    expect(result.spec).toContain("Architect Spec");
    expect(result.spec).toContain("build a calculator");
    expect(result.implementation).toContain("Implementation");
  });

  it("calls the architect LLM when supplied", async () => {
    let architectCalls = 0;
    const architect: LlmCallable = async (prompt) => {
      architectCalls += 1;
      expect(prompt).toContain("ARCHITECT");
      return "## Plan\nDo the thing.";
    };
    const result = await runArchitectImplement("task X", { architectLlm: architect });
    expect(architectCalls).toBe(1);
    expect(result.spec).toBe("## Plan\nDo the thing.");
    expect(result.architectStub).toBe(false);
    expect(result.implementerStub).toBe(true);
  });

  it("calls the implementer LLM with the architect's spec embedded", async () => {
    const architect: LlmCallable = async () => "MY_SPEC_CONTENTS";
    let implPrompt = "";
    const impl: LlmCallable = async (prompt) => {
      implPrompt = prompt;
      return "MY_CODE";
    };
    const result = await runArchitectImplement("X", {
      architectLlm: architect,
      implementerLlm: impl,
    });
    expect(implPrompt).toContain("MY_SPEC_CONTENTS");
    expect(result.implementation).toBe("MY_CODE");
    expect(result.architectStub).toBe(false);
    expect(result.implementerStub).toBe(false);
  });

  it("freezes the result so callers can't accidentally mutate it", async () => {
    const result = await runArchitectImplement("task");
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("fixture spec includes the task verbatim for traceability", () => {
    const spec = _fixtureSpecForTesting("FOO_TASK_VERBATIM");
    expect(spec).toContain("FOO_TASK_VERBATIM");
  });

  it("fixture impl wraps the spec in markers for downstream parsing", () => {
    const impl = _fixtureImplForTesting("# my spec");
    expect(impl).toContain("/* SPEC START */");
    expect(impl).toContain("# my spec");
    expect(impl).toContain("/* SPEC END */");
  });
});
