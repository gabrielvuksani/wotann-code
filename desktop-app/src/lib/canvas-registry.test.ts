import { describe, expect, it, beforeEach } from "vitest";
import {
  __resetCanvasRegistry,
  parseCanvasBlocks,
  stripCanvasBlocks,
} from "./canvas-registry";

describe("canvas registry A2UI parsing", () => {
  beforeEach(() => {
    __resetCanvasRegistry();
  });

  it("parses fenced a2ui payloads as a2ui-live canvas blocks", () => {
    const source = [
      "before",
      "```a2ui",
      JSON.stringify({
        action: "surfaceUpdate",
        surface: { id: "dash", html: "<div>dash</div>", dataModel: {} },
      }),
      "```",
      "after",
    ].join("\n");

    const blocks = parseCanvasBlocks(source);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.type).toBe("a2ui-live");
    expect(blocks[0]?.data).toMatchObject({ action: "surfaceUpdate" });
    expect(stripCanvasBlocks(source)).toContain("before");
    expect(stripCanvasBlocks(source)).toContain("after");
    expect(stripCanvasBlocks(source)).not.toContain("surfaceUpdate");
  });
});
