#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const startedAt = Date.now();
let stepStartedAt = startedAt;

logStep("read tsconfig");
const configPath = ts.findConfigFile(root, ts.sys.fileExists, "tsconfig.json");

if (!configPath) {
  console.error("tsconfig.json not found");
  process.exit(1);
}

const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
if (configFile.error) {
  reportDiagnostics([configFile.error]);
  process.exit(1);
}

const parsed = ts.parseJsonConfigFileContent(
  configFile.config,
  ts.sys,
  root,
  undefined,
  configPath,
);
if (parsed.errors.length > 0) {
  reportDiagnostics(parsed.errors);
  process.exit(1);
}

logStep(`create program (${parsed.fileNames.length} files)`);
const program = ts.createProgram({
  rootNames: parsed.fileNames,
  options: {
    ...parsed.options,
    sourceMap: false,
    declarationMap: false,
  },
  projectReferences: parsed.projectReferences,
});
logStep("emit");
const emitResult = program.emit();
logStep("collect diagnostics");
const diagnostics = ts.getPreEmitDiagnostics(program).concat(emitResult.diagnostics);
const errors = diagnostics.filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);

if (diagnostics.length > 0) {
  reportDiagnostics(diagnostics);
}

process.exit(emitResult.emitSkipped || errors.length > 0 ? 1 : 0);

function logStep(label) {
  const now = Date.now();
  if (label !== "read tsconfig") {
    const previousMs = now - stepStartedAt;
    console.error(`[build-typescript] ${label} (${previousMs}ms)`);
  } else {
    console.error(`[build-typescript] ${label}`);
  }
  stepStartedAt = now;
}

function reportDiagnostics(diagnostics) {
  const host = {
    getCanonicalFileName: (fileName) => fileName,
    getCurrentDirectory: () => root,
    getNewLine: () => "\n",
  };
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, host));
}
