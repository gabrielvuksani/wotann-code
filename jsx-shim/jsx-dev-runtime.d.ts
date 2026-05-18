// Type surface for the jsx-dev-runtime interop shim. Mirrors
// ./jsx-runtime.d.ts for the esbuild/tsx/vitest development transform
// (which emits `jsxDEV`). Re-exports React's own types verbatim; the
// JSX namespace is re-exported explicitly because `export *` skips it.
export * from "react/jsx-dev-runtime";
export { JSX } from "react/jsx-dev-runtime";
