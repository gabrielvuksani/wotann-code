// Type surface for the jsx-runtime interop shim. tsc's automatic runtime
// resolves <jsxImportSource>/jsx-runtime for the `jsx`/`jsxs` factories
// and the `JSX` namespace (intrinsic elements, element types). Re-export
// React's own types verbatim so JSX type-checking is byte-identical to
// importing react/jsx-runtime directly. `export *` does not propagate a
// `namespace`, so the JSX namespace is re-exported explicitly.
export * from "react/jsx-runtime";
export { JSX } from "react/jsx-runtime";
