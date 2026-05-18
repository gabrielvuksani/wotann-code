// ESM↔CJS interop shim for React's automatic JSX runtime.
//
// tsc ("jsx":"react-jsx") and esbuild emit a *named* import
//   import { jsx as _jsx, jsxs as _jsxs } from "#wotann-jsx/jsx-runtime"
// React 19 ships `react/jsx-runtime` as a CommonJS conditional re-export
// (`module.exports = require(NODE_ENV ? prod : dev)`). Node's native ESM
// loader cannot statically discover the `jsx`/`jsxs` named exports through
// that indirection, so a direct named import crashes:
//   SyntaxError: Named export 'jsx' not found. ... is a CommonJS module
// Importing the CJS *default* (= module.exports) and re-exporting named
// bindings is the interop-safe form Node itself recommends, and it works
// identically under Node native ESM, esbuild, tsx, and vitest.
//
// Committed (not built into dist/) so dev/tsx/vitest resolve it with no
// build step; shipped in the npm tarball via package.json "files".
import jsxRuntime from "react/jsx-runtime";

export const jsx = jsxRuntime.jsx;
export const jsxs = jsxRuntime.jsxs;
export const Fragment = jsxRuntime.Fragment;
