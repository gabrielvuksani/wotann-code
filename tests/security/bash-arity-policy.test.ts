import { describe, expect, it } from "vitest";
import {
  DEFAULT_ARITY_RULES,
  evaluateArity,
  evaluateAritySimple,
  type ArityRule,
} from "../../src/security/bash-arity-policy.js";

describe("bash-arity-policy", () => {
  describe("default rules", () => {
    it("freezes the default rules array", () => {
      expect(Object.isFrozen(DEFAULT_ARITY_RULES)).toBe(true);
    });
  });

  describe("rm rule", () => {
    it("allows rm with up to 5 args", () => {
      const v = evaluateAritySimple("rm a b c d e");
      expect(v.severity).toBe("ok");
    });

    it("flags rm with >5 args as suspicious (not blocked)", () => {
      const v = evaluateAritySimple("rm a b c d e f g h");
      expect(v.severity).toBe("suspicious");
      expect(v.reason).toMatch(/glob/);
    });

    it("blocks rm with no args", () => {
      const v = evaluateAritySimple("rm");
      expect(v.severity).toBe("blocked");
    });

    it("does not count flags in arg total", () => {
      const v = evaluateAritySimple("rm -rf -v file");
      expect(v.severity).toBe("ok");
      expect(v.observedArgs).toBe(1);
    });
  });

  describe("dd rule", () => {
    it("hard-blocks dd with no args", () => {
      const v = evaluateAritySimple("dd");
      expect(v.severity).toBe("blocked");
    });

    it("allows dd with at least one arg", () => {
      const v = evaluateAritySimple("dd if=/dev/zero of=/tmp/x bs=1M count=1");
      expect(v.severity).toBe("ok");
    });
  });

  describe("chmod / chown rules", () => {
    it("hard-blocks chmod with <2 args", () => {
      const v = evaluateAritySimple("chmod 777");
      expect(v.severity).toBe("blocked");
    });

    it("allows chmod with mode + path", () => {
      const v = evaluateAritySimple("chmod 644 file.txt");
      expect(v.severity).toBe("ok");
    });

    it("hard-blocks chown with <2 args", () => {
      const v = evaluateAritySimple("chown root");
      expect(v.severity).toBe("blocked");
    });
  });

  describe("wrapper stripping", () => {
    it("looks past sudo to the actual command", () => {
      const v = evaluateAritySimple("sudo rm -rf a b c d e f g h i");
      expect(v.command).toBe("rm");
      expect(v.severity).toBe("suspicious");
    });

    it("looks past env VAR=val", () => {
      const v = evaluateAritySimple("env DEBUG=1 PATH=/usr/bin rm a b c d e f g");
      expect(v.command).toBe("rm");
      expect(v.severity).toBe("suspicious");
    });

    it("looks past nice / ionice", () => {
      const v = evaluateAritySimple("nice ionice rm");
      expect(v.command).toBe("rm");
      expect(v.severity).toBe("blocked");
    });
  });

  describe("unknown commands", () => {
    it("returns ok for commands without a rule", () => {
      const v = evaluateAritySimple("ls -la /tmp");
      expect(v.severity).toBe("ok");
      expect(v.command).toBe("ls");
    });

    it("returns ok for invented commands with many args", () => {
      const v = evaluateAritySimple("my-tool a b c d e f g h i j");
      expect(v.severity).toBe("ok");
    });
  });

  describe("custom rules", () => {
    it("applies extraRules in addition to defaults", () => {
      const extra: readonly ArityRule[] = [
        Object.freeze({
          command: "danger-tool",
          minArgs: 3,
          maxArgs: 3,
          hardBlock: true,
          reason: "exactly 3 required",
        }),
      ];
      const v1 = evaluateArity(["danger-tool", "a", "b"], { extraRules: extra });
      expect(v1.severity).toBe("blocked");
      const v2 = evaluateArity(["danger-tool", "a", "b", "c"], { extraRules: extra });
      expect(v2.severity).toBe("ok");
      const v3 = evaluateArity(["danger-tool", "a", "b", "c", "d"], { extraRules: extra });
      expect(v3.severity).toBe("blocked");
    });
  });

  describe("empty input", () => {
    it("blocks empty command", () => {
      expect(evaluateArity([]).severity).toBe("blocked");
      expect(evaluateAritySimple("").severity).toBe("blocked");
    });

    it("blocks command that becomes empty after wrapper strip", () => {
      expect(evaluateAritySimple("sudo").severity).toBe("blocked");
    });
  });
});
