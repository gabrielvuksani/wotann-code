import { describe, expect, it } from "vitest";
import {
  listUiResources,
  makeLiveCanvasResourceUri,
  readUiResource,
} from "../../src/mcp/ui-resources.js";
import { parseA2UISurfaceUpdate } from "../../src/design/a2ui.js";

describe("MCP UI resources — A2UI Live Canvas", () => {
  it("advertises a live canvas MCP Apps resource", () => {
    const resources = listUiResources();
    expect(resources.some((resource) => resource.uri === "ui://wotann/live-canvas")).toBe(true);
  });

  it("renders a sanitized surface from a payload resource URI", () => {
    const parsed = parseA2UISurfaceUpdate({
      action: "surfaceUpdate",
      surface: {
        id: "report",
        title: "Report",
        html: "<section><h1>Report</h1></section><script>alert(1)</script>",
        css: ".metric { color: lime; }",
        dataModel: { value: 7 },
      },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const uri = makeLiveCanvasResourceUri(parsed.message);
    const resource = readUiResource(uri);
    expect(resource).not.toBeNull();
    expect(resource?.mimeType).toBe("text/html;profile=mcp-app");
    expect(resource?.text).toContain("Report");
    expect(resource?.text).toContain(".metric { color: lime; }");
    expect(resource?.text).not.toContain("<script>alert(1)</script>");
  });

  it("returns an explicit rejection document for invalid payloads", () => {
    const resource = readUiResource("ui://wotann/live-canvas?payload=not-base64-json");
    expect(resource).not.toBeNull();
    expect(resource?.text).toContain("Live Canvas payload rejected");
  });
});
