import { describe, expect, it } from "vitest";

import { renderSparkline } from "../../../src/ui/animations.js";

describe("renderSparkline", () => {
  it("renders a bounded trend using the newest values", () => {
    expect(renderSparkline([0, 1, 2, 3, 4], 3)).toBe("▁▅█");
  });

  it("falls back to ASCII glyphs for low-capability terminals", () => {
    expect(renderSparkline([10, 20, 30], 8, true)).toBe(".~#");
  });

  it("returns empty for empty input", () => {
    expect(renderSparkline([], 8)).toBe("");
  });
});
