/**
 * Regression suite for the isomorphic-dompurify -> sanitize-html swap (P6 SEA
 * binary fix).
 *
 * These tests pin the security posture of the A2UI surface sanitizer so a
 * future bump of sanitize-html (or another swap) can't silently regress.
 *
 * The XSS payloads here are the OWASP cheat-sheet baseline:
 *   - <script> injection
 *   - inline event handlers (onerror, onclick, onmouseover, ...)
 *   - javascript: / data: URLs in href/src
 *   - <iframe>, <object>, <embed>, <link>, <meta>, <base>
 *   - SVG-based XSS (<svg><script>)
 *   - HTML entity-encoded variants
 */
import { describe, expect, it } from "vitest";
import { parseA2UISurfaceUpdate } from "../../src/design/a2ui.js";

function sanitize(html: string): string {
  const result = parseA2UISurfaceUpdate({
    action: "surfaceUpdate",
    surface: {
      id: "xss_probe",
      html,
      dataModel: {},
    },
  });
  if (!result.ok) {
    return "";
  }
  return result.message.surface.html;
}

describe("sanitize-html replacement — XSS regression suite", () => {
  it("strips <script> tags entirely (no escaped passthrough)", () => {
    const out = sanitize("<div>hi<script>alert(1)</script></div>");
    expect(out).toContain("<div>hi</div>");
    expect(out).not.toContain("<script");
    expect(out).not.toContain("alert(1)");
  });

  it("strips inline event-handler attributes", () => {
    const handlers = [
      "onclick",
      "onerror",
      "onload",
      "onmouseover",
      "onfocus",
      "onblur",
      "onsubmit",
      "onchange",
    ];
    for (const handler of handlers) {
      const out = sanitize(`<div ${handler}="evil()">x</div>`);
      expect(out, `handler=${handler} survived`).not.toContain(handler);
      // The element itself (and its visible content) should survive.
      expect(out).toContain(">x</div>");
    }
  });

  it("drops javascript: URLs in anchor href", () => {
    const out = sanitize('<a href="javascript:alert(1)">click</a>');
    expect(out).not.toContain("javascript:");
    expect(out).toContain(">click</a>");
  });

  it("drops javascript: URLs encoded with whitespace and casing", () => {
    const payloads = [
      '<a href="JAVASCRIPT:alert(1)">x</a>',
      '<a href=" javascript:alert(1)">x</a>',
      '<a href="java\tscript:alert(1)">x</a>',
    ];
    for (const payload of payloads) {
      const out = sanitize(payload);
      expect(out.toLowerCase()).not.toContain("alert(1)");
    }
  });

  it("strips <iframe>, <object>, <embed>, <link>, <meta>, <base>", () => {
    for (const tag of ["iframe", "object", "embed", "link", "meta", "base"]) {
      const out = sanitize(
        `<div>ok</div><${tag} src="https://evil.test/x"></${tag}>`,
      );
      expect(out, `tag=${tag} not stripped`).not.toContain(`<${tag}`);
      expect(out).toContain("<div>ok</div>");
    }
  });

  it("strips <style> tags so CSS-injection cannot leak into the iframe sandbox", () => {
    const out = sanitize("<div>ok</div><style>body { background: red }</style>");
    expect(out).not.toContain("<style");
    expect(out).toContain("<div>ok</div>");
  });

  it("strips srcdoc attribute from iframe-shaped payloads", () => {
    const out = sanitize('<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>');
    // <iframe> is stripped entirely, and srcdoc has no carrier left.
    expect(out).not.toContain("srcdoc");
    expect(out).not.toContain("<iframe");
  });

  it("removes SVG-based <script> XSS", () => {
    const out = sanitize('<svg><script>alert(1)</script></svg>');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("alert(1)");
  });

  it("preserves safe data attributes, role, and aria-* attributes", () => {
    const out = sanitize(
      '<div role="alert" aria-live="polite" data-test-id="x">notice</div>',
    );
    expect(out).toContain('role="alert"');
    expect(out).toContain('aria-live="polite"');
    expect(out).toContain('data-test-id="x"');
    expect(out).toContain("notice");
  });

  it("preserves typical form primitives needed by A2UI surfaces", () => {
    const out = sanitize(
      '<form><label for="n">Name</label><input type="text" name="n" /><button type="submit">go</button></form>',
    );
    expect(out).toContain("<form");
    expect(out).toContain("<input");
    expect(out).toContain('type="text"');
    expect(out).toContain('name="n"');
    expect(out).toContain("<button");
  });
});
