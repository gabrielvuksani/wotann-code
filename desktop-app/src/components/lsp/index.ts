/**
 * lsp — barrel export for the LSP editor panel + its pure helpers.
 * Import from this barrel rather than the panel file so future
 * splits (e.g. extracting `useLspSymbols`) don't churn consumers.
 */
export {
  LSPEditorPanel,
  cursorPosition,
  identifierAt,
  formatHover,
  formatCompletionStatus,
  __internal__,
} from "./LSPEditorPanel";
