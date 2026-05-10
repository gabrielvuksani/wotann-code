import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DANGEROUS_ENV_VARS,
  _resetHardenedForTests,
  hardenProcess,
  isHardened,
} from "../../src/security/process-hardening.js";

describe("process-hardening", () => {
  beforeEach(() => {
    _resetHardenedForTests();
  });

  afterEach(() => {
    _resetHardenedForTests();
  });

  describe("DANGEROUS_ENV_VARS", () => {
    it("includes the canonical Linux dynamic-linker vars", () => {
      expect(DANGEROUS_ENV_VARS).toContain("LD_PRELOAD");
      expect(DANGEROUS_ENV_VARS).toContain("LD_LIBRARY_PATH");
      expect(DANGEROUS_ENV_VARS).toContain("LD_AUDIT");
    });

    it("includes the canonical macOS dyld vars", () => {
      expect(DANGEROUS_ENV_VARS).toContain("DYLD_INSERT_LIBRARIES");
      expect(DANGEROUS_ENV_VARS).toContain("DYLD_LIBRARY_PATH");
    });

    it("includes Bash env for Shellshock surface", () => {
      expect(DANGEROUS_ENV_VARS).toContain("BASH_ENV");
    });

    it("is frozen", () => {
      expect(Object.isFrozen(DANGEROUS_ENV_VARS)).toBe(true);
    });
  });

  describe("hardenProcess", () => {
    it("strips set vars from a test env without touching process.env", () => {
      const env: Record<string, string | undefined> = {
        LD_PRELOAD: "/evil/path.so",
        DYLD_INSERT_LIBRARIES: "/another/evil.dylib",
        SAFE_VAR: "keep me",
      };
      const result = hardenProcess({ env });
      expect(result.stripped).toHaveLength(2);
      expect(env["LD_PRELOAD"]).toBeUndefined();
      expect(env["DYLD_INSERT_LIBRARIES"]).toBeUndefined();
      expect(env["SAFE_VAR"]).toBe("keep me");
    });

    it("does not include values by default", () => {
      const env: Record<string, string | undefined> = { LD_PRELOAD: "/secret/path" };
      const result = hardenProcess({ env });
      expect(result.stripped[0]?.value).toBeUndefined();
    });

    it("includes values when includeValues:true", () => {
      const env: Record<string, string | undefined> = { LD_PRELOAD: "/secret/path" };
      const result = hardenProcess({ env, includeValues: true });
      expect(result.stripped[0]?.value).toBe("/secret/path");
    });

    it("returns empty stripped when no dangerous vars set", () => {
      const env: Record<string, string | undefined> = { SAFE_VAR: "x" };
      const result = hardenProcess({ env });
      expect(result.stripped).toHaveLength(0);
    });

    it("ignores empty-string values", () => {
      const env: Record<string, string | undefined> = { LD_PRELOAD: "" };
      const result = hardenProcess({ env });
      expect(result.stripped).toHaveLength(0);
    });

    it("respects custom var list (test override)", () => {
      const env: Record<string, string | undefined> = {
        CUSTOM_DANGER: "x",
        LD_PRELOAD: "y",
      };
      const result = hardenProcess({ env, varsToStrip: ["CUSTOM_DANGER"] });
      expect(result.stripped.map((s) => s.name)).toEqual(["CUSTOM_DANGER"]);
      expect(env["LD_PRELOAD"]).toBe("y");
    });

    it("returns frozen result with platform info", () => {
      const env: Record<string, string | undefined> = {};
      const result = hardenProcess({ env });
      expect(Object.isFrozen(result)).toBe(true);
      expect(result.platform).toBeTruthy();
      expect(result.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it("does not mutate process.env when test env is supplied", () => {
      const before = process.env["LD_PRELOAD"];
      hardenProcess({ env: { LD_PRELOAD: "test-value" } });
      expect(process.env["LD_PRELOAD"]).toBe(before);
    });
  });

  describe("isHardened", () => {
    it("starts false", () => {
      expect(isHardened()).toBe(false);
    });

    it("does NOT flip when test env is supplied (test mode)", () => {
      hardenProcess({ env: {} });
      expect(isHardened()).toBe(false);
    });
  });
});
