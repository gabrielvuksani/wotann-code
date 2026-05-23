import {
  findDesktopPaletteAffordanceDrift,
  findDesktopShortcutAffordanceDrift,
  findDesktopTrayAffordanceDrift,
  findRpcAffordanceDrift,
  findSlashAffordanceDrift,
  findToolAffordanceDrift,
  listAgentToolNames,
  listAppV3SlashCommandIds,
  listDesktopPaletteCommandIds,
  listDesktopShortcutIds,
  listDesktopTrayActionIds,
  type AffordanceDrift,
} from "./registry.js";
import { buildKairosRpcAffordances, listKairosRpcMethods } from "./runtime-rpc.js";

export interface AffordanceCheckResult {
  readonly id: string;
  readonly title: string;
  readonly passed: boolean;
  readonly failures: readonly string[];
  readonly warnings: readonly string[];
}

export interface AffordanceCheckSummary {
  readonly passed: boolean;
  readonly checks: readonly AffordanceCheckResult[];
}

export interface AffordanceCheckOptions {
  readonly actualSlashCommands?: readonly string[];
  readonly actualToolNames?: readonly string[];
  readonly actualDesktopPaletteCommandIds?: readonly string[];
  readonly actualDesktopShortcutIds?: readonly string[];
  readonly actualDesktopTrayActionIds?: readonly string[];
  readonly actualRpcMethods?: readonly string[];
}

export function runAffordanceChecks(options: AffordanceCheckOptions = {}): AffordanceCheckSummary {
  const slashCommands = options.actualSlashCommands ?? listAppV3SlashCommandIds();
  const toolNames = options.actualToolNames ?? listAgentToolNames();
  const desktopPaletteCommandIds =
    options.actualDesktopPaletteCommandIds ?? listDesktopPaletteCommandIds();
  const desktopShortcutIds = options.actualDesktopShortcutIds ?? listDesktopShortcutIds();
  const desktopTrayActionIds = options.actualDesktopTrayActionIds ?? listDesktopTrayActionIds();
  const rpcMethods = options.actualRpcMethods ?? listKairosRpcMethods();
  const slashDrift = findSlashAffordanceDrift(slashCommands);
  const toolDrift = findToolAffordanceDrift(toolNames);
  const desktopPaletteDrift = findDesktopPaletteAffordanceDrift(desktopPaletteCommandIds);
  const desktopShortcutDrift = findDesktopShortcutAffordanceDrift(desktopShortcutIds);
  const desktopTrayDrift = findDesktopTrayAffordanceDrift(desktopTrayActionIds);
  const rpcDrift = findRpcAffordanceDrift(rpcMethods, buildKairosRpcAffordances(rpcMethods));
  const checks = [
    slashRouterCoverageCheck(slashDrift),
    agentToolCoverageCheck(toolDrift),
    desktopPaletteCoverageCheck(desktopPaletteDrift),
    desktopShortcutCoverageCheck(desktopShortcutDrift),
    desktopTrayCoverageCheck(desktopTrayDrift),
    daemonRpcCoverageCheck(rpcDrift),
  ];
  return {
    passed: checks.every((check) => check.passed),
    checks,
  };
}

export function renderAffordanceCheckSummary(summary: AffordanceCheckSummary): string {
  const lines: string[] = [];
  for (const check of summary.checks) {
    lines.push(`${check.passed ? "PASS" : "FAIL"}  ${check.id}  ${check.title}`);
    for (const failure of check.failures) lines.push(`  missing: ${failure}`);
    for (const warning of check.warnings) lines.push(`  warning: ${warning}`);
  }
  return lines.join("\n");
}

function slashRouterCoverageCheck(drift: AffordanceDrift): AffordanceCheckResult {
  return {
    id: "tui.slash.router-coverage",
    title: "Every AppV3 slash-router command has a registered slash affordance",
    passed: drift.missing.length === 0,
    failures: drift.missing,
    warnings: drift.orphaned,
  };
}

function agentToolCoverageCheck(drift: AffordanceDrift): AffordanceCheckResult {
  return {
    id: "agent.tools.registry-coverage",
    title: "Every agent-loop tool definition has registered tool affordances",
    passed: drift.missing.length === 0,
    failures: drift.missing,
    warnings: drift.orphaned,
  };
}

function desktopPaletteCoverageCheck(drift: AffordanceDrift): AffordanceCheckResult {
  return {
    id: "desktop.palette.registry-coverage",
    title: "Every default desktop command-palette command has a registered palette affordance",
    passed: drift.missing.length === 0,
    failures: drift.missing,
    warnings: drift.orphaned,
  };
}

function desktopShortcutCoverageCheck(drift: AffordanceDrift): AffordanceCheckResult {
  return {
    id: "desktop.shortcuts.registry-coverage",
    title: "Every default desktop keyboard shortcut has a registered shortcut affordance",
    passed: drift.missing.length === 0,
    failures: drift.missing,
    warnings: drift.orphaned,
  };
}

function desktopTrayCoverageCheck(drift: AffordanceDrift): AffordanceCheckResult {
  return {
    id: "desktop.tray.registry-coverage",
    title: "Every default desktop tray quick action has a registered tray affordance",
    passed: drift.missing.length === 0,
    failures: drift.missing,
    warnings: drift.orphaned,
  };
}

function daemonRpcCoverageCheck(drift: AffordanceDrift): AffordanceCheckResult {
  return {
    id: "daemon.rpc.registry-coverage",
    title: "Every live KAIROS RPC handler is generated into the daemon RPC affordance list",
    passed: drift.missing.length === 0,
    failures: drift.missing,
    warnings: drift.orphaned,
  };
}
