import { describe, expect, it } from "vitest";
import {
  A2UI_PROTOCOL_VERSION,
  A2UI_LIVE_CANVAS_TYPE,
  buildA2UISandboxHtml,
  canvasBlockFromA2UIMessage,
  parseA2UIMessage,
  parseA2UISurfaceUpdate,
} from "../../src/design/a2ui.js";

describe("A2UI Live Canvas protocol", () => {
  it("normalizes and sanitizes surfaceUpdate messages", () => {
    const result = parseA2UISurfaceUpdate(
      {
        action: "surfaceUpdate",
        surface: {
          id: "dash_1",
          title: "Dashboard",
          html: '<div onclick="evil()">ok</div><script>alert(1)</script><a href="javascript:alert(1)">x</a>',
          css: "@import url('https://x.test/a.css'); .card { background-image: url(https://x.test/x.png); }",
          dataModel: { count: 1 },
        },
      },
      { now: () => 42 },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.message.protocol).toBe(A2UI_PROTOCOL_VERSION);
    expect(result.message.surface.updatedAt).toBe(42);
    expect(result.message.surface.html).toContain("<div>ok</div>");
    expect(result.message.surface.html).not.toContain("onclick");
    expect(result.message.surface.html).not.toContain("<script");
    expect(result.message.surface.html).not.toContain("javascript:");
    expect(result.message.surface.css).not.toContain("@import");
    expect(result.message.surface.css).not.toContain("https://x.test");
    expect(result.issues.map((issue) => issue.code)).toContain("HTML_SANITIZED");
    expect(result.issues.map((issue) => issue.code)).toContain("CSS_SANITIZED");
  });

  it("rejects scripts that attempt network, storage, or parent access", () => {
    for (const script of [
      "fetch('/secrets')",
      "localStorage.setItem('x', 'y')",
      "parent.postMessage({x:1}, '*')",
    ]) {
      const result = parseA2UISurfaceUpdate({
        action: "surfaceUpdate",
        surface: {
          id: "unsafe",
          html: "<div></div>",
          scripts: script,
          dataModel: {},
        },
      });
      expect(result.ok).toBe(false);
      expect(result.issues[0]?.code).toBe("UNSAFE_SCRIPT");
    }
  });

  it("normalizes data model patch and remove messages", () => {
    const patch = parseA2UIMessage(
      { action: "dataModelPatch", surfaceId: "dash", patch: { value: 2 } },
      { now: () => 100 },
    );
    expect(patch.ok).toBe(true);
    if (!patch.ok) return;
    expect(patch.message).toEqual({
      protocol: A2UI_PROTOCOL_VERSION,
      action: "dataModelPatch",
      surfaceId: "dash",
      patch: { value: 2 },
      updatedAt: 100,
    });

    const remove = parseA2UIMessage(
      { action: "surfaceRemove", surfaceId: "dash" },
      { now: () => 101 },
    );
    expect(remove.ok).toBe(true);
    if (!remove.ok) return;
    expect(remove.message.action).toBe("surfaceRemove");
    expect(remove.message.updatedAt).toBe(101);
  });

  it("escapes data model JSON inside the sandbox document", () => {
    const result = parseA2UISurfaceUpdate({
      action: "surfaceUpdate",
      surface: {
        id: "safe",
        html: "<main></main>",
        dataModel: { payload: "</script><script>alert(1)</script>" },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const html = buildA2UISandboxHtml(result.message.surface);
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("\\u003c/script\\u003e");
  });

  it("maps validated messages into canvas blocks", () => {
    const result = parseA2UISurfaceUpdate({
      action: "surfaceUpdate",
      surface: { id: "x", html: "<div>x</div>", dataModel: {} },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(canvasBlockFromA2UIMessage(result.message)).toEqual({
      type: A2UI_LIVE_CANVAS_TYPE,
      data: result.message,
    });
  });
});
