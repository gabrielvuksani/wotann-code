import { describe, it, expect } from "vitest";
import {
  defineInputGuardrail,
  defineToolGuardrail,
  evaluateGuardrails,
} from "../../src/guardrails/tripwire.js";

describe("guardrail tripwires", () => {
  it("blocks input when a blocking guardrail trips", async () => {
    const result = await evaluateGuardrails(
      [
        defineInputGuardrail({
          name: "no-secrets",
          evaluate: (target) => ({
            tripwireTriggered: target.scope === "input" && target.prompt.includes("sk-"),
            message: "secret-like token in prompt",
          }),
        }),
      ],
      { scope: "input", prompt: "use sk-test" },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.guardrail).toBe("no-secrets");
      expect(result.mode).toBe("blocking");
      expect(result.message).toBe("secret-like token in prompt");
    }
  });

  it("runs parallel tool guardrails after blocking checks pass", async () => {
    const result = await evaluateGuardrails(
      [
        defineToolGuardrail({
          name: "safe-shell",
          evaluate: () => ({ tripwireTriggered: false }),
        }),
        defineToolGuardrail({
          name: "no-force-push",
          mode: "parallel",
          evaluate: (target) => ({
            tripwireTriggered:
              target.scope === "tool" &&
              target.toolName === "Bash" &&
              String(target.args["command"]).includes("push --force"),
            message: "force push requires explicit approval",
          }),
        }),
      ],
      { scope: "tool", toolName: "Bash", args: { command: "git push --force origin main" } },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.guardrail).toBe("no-force-push");
      expect(result.mode).toBe("parallel");
      expect(result.checked).toEqual(["safe-shell", "no-force-push"]);
    }
  });

  it("ignores guardrails for other scopes", async () => {
    const result = await evaluateGuardrails(
      [
        defineToolGuardrail({
          name: "tool-only",
          evaluate: () => ({ tripwireTriggered: true }),
        }),
      ],
      { scope: "input", prompt: "hello" },
    );

    expect(result).toEqual({ ok: true, checked: [] });
  });
});
