import { describe, expect, it } from "vitest";
import {
  buildArtifact,
  buildHtmlArtifact,
  buildReactArtifact,
  writeArtifact,
  type ArtifactWriter,
} from "../../src/desktop/web-artifacts-builder.ts";
import { THEME_PRESETS } from "../../src/design/theme-presets.js";

describe("buildArtifact — react-component kind", () => {
  it("emits a self-contained HTML doc with React import map", () => {
    const r = buildArtifact({
      name: "hello",
      kind: "react-component",
      componentBody: `<div className="p-4">Hello</div>`,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.filename).toBe("hello.html");
      expect(r.html).toContain("<!DOCTYPE html>");
      expect(r.html).toContain("react");
      expect(r.html).toContain("createRoot");
      expect(r.html).toContain("Hello");
    }
  });

  it("escapes the title", () => {
    const r = buildArtifact({
      name: "x",
      kind: "react-component",
      componentBody: `<div/>`,
      title: '<script>alert(1)</script>',
    });
    if (r.ok) {
      expect(r.html).not.toContain("<script>alert(1)");
      expect(r.html).toContain("&lt;script&gt;");
    }
  });

  it("includes Tailwind CDN script", () => {
    const r = buildArtifact({ name: "x", kind: "react-component", componentBody: `<div/>` });
    if (r.ok) expect(r.html).toContain("cdn.tailwindcss.com");
  });

  it("respects custom Tailwind + React versions", () => {
    const r = buildArtifact({
      name: "x",
      kind: "react-component",
      componentBody: `<div/>`,
      tailwindVersion: "4.0.0-alpha",
      reactVersion: "19.5.0",
    });
    if (r.ok) {
      expect(r.html).toContain("cdn.tailwindcss.com/4.0.0-alpha");
      expect(r.html).toContain("react@19.5.0");
    }
  });
});

describe("buildArtifact — html-only kind", () => {
  it("emits HTML without any React injection", () => {
    const r = buildArtifact({
      name: "page",
      kind: "html-only",
      htmlBody: `<h1>Static</h1>`,
    });
    if (r.ok) {
      expect(r.html).toContain("<h1>Static</h1>");
      expect(r.html).not.toContain("createRoot");
      expect(r.html).not.toContain("importmap");
    }
  });

  it("rejects html-only without htmlBody", () => {
    const r = buildArtifact({ name: "x", kind: "html-only" });
    expect(r.ok).toBe(false);
  });
});

describe("buildArtifact — theme preset", () => {
  it("inlines CSS vars for the chosen preset", () => {
    const norse = THEME_PRESETS.norse;
    const r = buildArtifact({
      name: "x",
      kind: "react-component",
      componentBody: `<div/>`,
      themePreset: norse,
    });
    if (r.ok) {
      expect(r.html).toContain('data-theme="norse"');
      expect(r.html).toContain("--accent: #cd7f32");
    }
  });
});

describe("buildArtifact — failure modes", () => {
  it("rejects bad name", () => {
    const r = buildArtifact({
      name: "Bad Name!",
      kind: "react-component",
      componentBody: `<div/>`,
    });
    expect(r.ok).toBe(false);
  });

  it("rejects unknown kind", () => {
    const r = buildArtifact({
      name: "x",
      kind: "blob" as never,
      componentBody: `<div/>`,
    });
    expect(r.ok).toBe(false);
  });

  it("rejects react-component without body", () => {
    const r = buildArtifact({ name: "x", kind: "react-component" });
    expect(r.ok).toBe(false);
  });
});

describe("buildArtifact — extra blocks", () => {
  it("inlines extraCss + extraHead", () => {
    const r = buildArtifact({
      name: "x",
      kind: "react-component",
      componentBody: `<div/>`,
      extraCss: ".custom { color: red }",
      extraHead: '<link rel="manifest" href="/m.json">',
    });
    if (r.ok) {
      expect(r.html).toContain(".custom { color: red }");
      expect(r.html).toContain('rel="manifest"');
    }
  });
});

describe("buildReactArtifact / buildHtmlArtifact convenience", () => {
  it("buildReactArtifact wraps a JSX expression", () => {
    const r = buildReactArtifact({ name: "x", jsx: `<div>hi</div>` });
    if (r.ok) {
      expect(r.html).toContain("<div>hi</div>");
      expect(r.html).toContain("createRoot");
    }
  });

  it("buildHtmlArtifact wraps raw HTML", () => {
    const r = buildHtmlArtifact({ name: "x", htmlBody: `<p>hi</p>` });
    if (r.ok) {
      expect(r.html).toContain("<p>hi</p>");
      expect(r.html).not.toContain("createRoot");
    }
  });
});

describe("writeArtifact", () => {
  function makeWriter(): { writer: ArtifactWriter; written: Record<string, string> } {
    const written: Record<string, string> = {};
    return {
      written,
      writer: {
        async writeFile(path, content) {
          written[path] = content;
        },
        async mkdir() {
          // no-op for in-memory
        },
      },
    };
  }

  it("writes the HTML file under the named directory", async () => {
    const r = buildArtifact({
      name: "out",
      kind: "react-component",
      componentBody: `<div/>`,
    });
    const { writer, written } = makeWriter();
    const w = await writeArtifact(r, "/tmp/artifacts", writer);
    expect(w.ok).toBe(true);
    if (w.ok) {
      expect(w.path).toBe("/tmp/artifacts/out.html");
      expect(written["/tmp/artifacts/out.html"]).toContain("<!DOCTYPE html>");
    }
  });

  it("propagates the build error when result is not ok", async () => {
    const fail = buildArtifact({ name: "BAD!", kind: "react-component", componentBody: `<div/>` });
    const { writer } = makeWriter();
    const w = await writeArtifact(fail, "/tmp/x", writer);
    expect(w.ok).toBe(false);
  });

  it("returns failure when fs throws", async () => {
    const r = buildArtifact({
      name: "x",
      kind: "react-component",
      componentBody: `<div/>`,
    });
    const writer: ArtifactWriter = {
      async writeFile() {
        throw new Error("disk full");
      },
      async mkdir() {
        // ok
      },
    };
    const w = await writeArtifact(r, "/tmp", writer);
    expect(w.ok).toBe(false);
  });
});

describe("artifact size", () => {
  it("reports byte length", () => {
    const r = buildArtifact({ name: "x", kind: "react-component", componentBody: `<div/>` });
    if (r.ok) expect(r.bytes).toBeGreaterThan(500);
  });
});
