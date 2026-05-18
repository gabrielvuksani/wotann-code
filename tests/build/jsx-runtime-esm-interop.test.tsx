/**
 * P0 regression guard — react/jsx-runtime ESM↔CJS interop.
 *
 * Why this test exists:
 *   tsc's automatic JSX runtime ("jsx":"react-jsx") emits a *named* import
 *   `import { jsx, jsxs } from "<jsxImportSource>/jsx-runtime"`. React 19
 *   ships jsx-runtime as a CommonJS conditional re-export. Node's native
 *   ESM loader uses cjs-module-lexer to discover named exports of a CJS
 *   module and provably CANNOT see through that indirection — so every
 *   tsc-emitted UI file died at import with:
 *     SyntaxError: Named export 'jsx' not found. 'react/jsx-runtime' is a
 *     CommonJS module ...
 *   This made `npx wotann` (the npm/raw-tsc ship channel — TUI entry) DOA
 *   for ~50 releases. It was masked because every smoke test used
 *   `--version`/`--help`, which commander resolves before the TUI's lazy
 *   `import("./ui/App.js")` ever runs (QB#21: smoke the REAL entry path).
 *
 * The fix: a committed ESM shim ("#wotann-jsx/jsx-runtime" +
 * "#wotann-jsx/jsx-dev-runtime") that imports React's runtime via the
 * CJS-interop-safe *default* import and re-exports named bindings; wired
 * through Node subpath `imports` + tsconfig `jsxImportSource`. The dev
 * shim additionally builds `jsxDEV` on the empirically-reliable
 * `react/jsx-runtime` factory because `react/jsx-dev-runtime`'s
 * IIFE-guarded exports do not surface through a plain Node default
 * import (vitest transforms .tsx with the dev runtime — without the
 * shim, every .tsx test fails `jsxDEV is not a function`).
 *
 * This guard is a .tsx file ON PURPOSE: vitest/esbuild transforms it
 * with the development automatic runtime, so the inline Ink render below
 * exercises `#wotann-jsx/jsx-dev-runtime` through the real React + Ink
 * pipeline — a true render, not an inference.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Text } from "ink";
import { render } from "ink-testing-library";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const pkg = JSON.parse(
  readFileSync(resolve(ROOT, "package.json"), "utf8"),
) as { imports?: Record<string, string>; files?: string[] };
const tsconfig = JSON.parse(
  readFileSync(resolve(ROOT, "tsconfig.json"), "utf8"),
) as { compilerOptions?: { jsxImportSource?: string } };

describe("jsx-runtime ESM interop: wiring", () => {
  it("tsconfig routes the automatic runtime through the local shim", () => {
    expect(tsconfig.compilerOptions?.jsxImportSource).toBe("#wotann-jsx");
  });

  it("package.json subpath imports map both runtimes to the shim", () => {
    expect(pkg.imports?.["#wotann-jsx/jsx-runtime"]).toBe(
      "./jsx-shim/jsx-runtime.js",
    );
    expect(pkg.imports?.["#wotann-jsx/jsx-dev-runtime"]).toBe(
      "./jsx-shim/jsx-dev-runtime.js",
    );
  });

  it("npm tarball ships the shim (files[] includes jsx-shim/)", () => {
    expect(pkg.files ?? []).toContain("jsx-shim/");
  });
});

describe("jsx-runtime ESM interop: shim resolves and re-exports", () => {
  it("#wotann-jsx/jsx-runtime exposes callable jsx/jsxs + Fragment", async () => {
    const rt = await import("#wotann-jsx/jsx-runtime");
    expect(typeof rt.jsx).toBe("function");
    expect(typeof rt.jsxs).toBe("function");
    expect(rt.Fragment).toBeDefined();
  });

  it("#wotann-jsx/jsx-dev-runtime exposes callable jsxDEV + Fragment", async () => {
    const dev = (await import("#wotann-jsx/jsx-dev-runtime")) as {
      jsxDEV?: unknown;
      Fragment?: unknown;
    };
    expect(typeof dev.jsxDEV).toBe("function");
    expect(dev.Fragment).toBeDefined();
  });

  it("shim jsx produces a real React element (not a stub)", async () => {
    const { jsx } = await import("#wotann-jsx/jsx-runtime");
    const el = (jsx as (t: unknown, p: unknown) => { type?: unknown })(
      "span",
      { children: "ok" },
    );
    expect(el).toBeTruthy();
    expect((el as { type?: unknown }).type).toBe("span");
  });

  it("shim jsxDEV produces a real React element (not a stub)", async () => {
    const { jsxDEV } = (await import("#wotann-jsx/jsx-dev-runtime")) as {
      jsxDEV: (
        t: unknown,
        p: unknown,
        k?: unknown,
        s?: boolean,
      ) => { type?: unknown };
    };
    const el = jsxDEV("span", { children: "ok" }, undefined, false);
    expect(el).toBeTruthy();
    expect(el.type).toBe("span");
  });
});

describe("jsx-runtime ESM interop: real React + Ink render (dev-shim path)", () => {
  // This .tsx is transformed by vitest/esbuild with the development
  // automatic runtime → `jsxDEV` from #wotann-jsx/jsx-dev-runtime.
  // If the dev shim were broken, this render throws
  // `TypeError: jsxDEV is not a function` (the exact mass-regression
  // signature). A green frame here is end-to-end proof.
  it("renders an Ink component through the shimmed jsxDEV pipeline", () => {
    const { lastFrame } = render(<Text>WOTANN-JSX-OK</Text>);
    expect(lastFrame() ?? "").toContain("WOTANN-JSX-OK");
  });

  it("renders nested Ink elements (jsxs / multiple children)", () => {
    const { lastFrame } = render(
      <Text>
        a<Text>b</Text>c
      </Text>,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("a");
    expect(frame).toContain("b");
    expect(frame).toContain("c");
  });
});
