import { describe, expect, it } from "vitest";

import {
  isReadOnly,
  ReadOnlyViolation,
  requireWritable,
  withReadOnlyGuard,
} from "../../../src/cli/safety/read-only-gate.js";

describe("read-only-gate (Round 32)", () => {
  describe("isReadOnly", () => {
    it("returns false by default", () => {
      expect(isReadOnly({ argv: ["node", "wotann"], env: {} })).toBe(false);
    });

    it("matches --read-only in argv", () => {
      expect(isReadOnly({ argv: ["node", "wotann", "--read-only", "compute"], env: {} })).toBe(true);
    });

    it("matches WOTANN_READONLY=1 in env", () => {
      expect(isReadOnly({ argv: ["node"], env: { WOTANN_READONLY: "1" } })).toBe(true);
    });

    it("matches WOTANN_READONLY=true (any truthy)", () => {
      expect(isReadOnly({ argv: ["node"], env: { WOTANN_READONLY: "true" } })).toBe(true);
      expect(isReadOnly({ argv: ["node"], env: { WOTANN_READONLY: "yes" } })).toBe(true);
    });

    it("treats WOTANN_READONLY=0 as off", () => {
      expect(isReadOnly({ argv: ["node"], env: { WOTANN_READONLY: "0" } })).toBe(false);
    });

    it("treats WOTANN_READONLY=false as off", () => {
      expect(isReadOnly({ argv: ["node"], env: { WOTANN_READONLY: "false" } })).toBe(false);
      expect(isReadOnly({ argv: ["node"], env: { WOTANN_READONLY: "FALSE" } })).toBe(false);
    });

    it("treats empty string as off", () => {
      expect(isReadOnly({ argv: ["node"], env: { WOTANN_READONLY: "" } })).toBe(false);
    });
  });

  describe("requireWritable", () => {
    it("returns silently when not read-only", () => {
      expect(() => requireWritable("test-cmd", { argv: [], env: {} })).not.toThrow();
    });

    it("throws ReadOnlyViolation when read-only", () => {
      expect(() => requireWritable("test-cmd", { argv: ["--read-only"], env: {} })).toThrow(
        ReadOnlyViolation,
      );
    });

    it("includes the commandName in the error", () => {
      try {
        requireWritable("wotann compute start", { argv: ["--read-only"], env: {} });
      } catch (err) {
        expect(err).toBeInstanceOf(ReadOnlyViolation);
        if (err instanceof ReadOnlyViolation) {
          expect(err.commandName).toBe("wotann compute start");
          expect(err.message).toContain("wotann compute start");
        }
      }
    });
  });

  describe("withReadOnlyGuard", () => {
    it("runs the function when not read-only", async () => {
      const r = await withReadOnlyGuard("ok-cmd", async () => "done");
      expect(r).toBe("done");
    });

    it("re-throws non-ReadOnlyViolation errors", async () => {
      await expect(
        withReadOnlyGuard("err-cmd", async () => {
          throw new Error("real error");
        }),
      ).rejects.toThrow("real error");
    });
  });
});
