// ESM↔CJS interop shim for React's automatic JSX *development* runtime.
//
// esbuild (and therefore tsx and vitest) emit `jsxDEV` imports from
//   "#wotann-jsx/jsx-dev-runtime"
// when transforming .tsx in development/test. React 19's
// `react/jsx-dev-runtime` only exposes `jsxDEV`/`Fragment` reliably from
// its *production* CJS file; the development CJS file's IIFE-guarded
// exports do not surface through a plain Node default import (the
// esbuild-bundled toolchains used to paper over this via their own CJS
// interop — a non-bundled raw shim does not).
//
// `react/jsx-runtime`, by contrast, resolves working `jsx`/`jsxs`/
// `Fragment` in *every* NODE_ENV (empirically verified: unset, test,
// production). So: prefer React's real `jsxDEV` when the runtime
// actually exposes it (bundled/SEA/production paths), otherwise build
// `jsxDEV` from the rock-solid production factories. The elements
// produced are functionally identical — production React itself routes
// dev JSX through jsx/jsxs — only verbose dev-only source debug
// metadata is omitted, which is correct and harmless for the test and
// npm runtime paths. See ./jsx-runtime.js for the named-import rationale.
import jsxRuntime from "react/jsx-runtime";
import jsxDevRuntime from "react/jsx-dev-runtime";

const jsx = jsxRuntime.jsx;
const jsxs = jsxRuntime.jsxs;

export const Fragment = jsxDevRuntime.Fragment ?? jsxRuntime.Fragment;

export const jsxDEV =
  typeof jsxDevRuntime.jsxDEV === "function"
    ? jsxDevRuntime.jsxDEV
    : function jsxDEV(type, config, maybeKey, isStaticChildren) {
        return (isStaticChildren ? jsxs : jsx)(type, config, maybeKey);
      };
