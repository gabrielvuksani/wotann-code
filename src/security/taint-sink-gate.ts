import type { ComputerAction } from "../computer-use/driver-contract.js";
import type { ProvenanceLabel } from "./provenance-label.js";
import type { SourceSummary } from "./provenance-tracker.js";
import {
  createTaintReceipt,
  type TaintAction,
  type TaintReceipt,
  type TaintSinkKind,
  type TaintVerdict,
} from "./taint-receipt.js";

export type { TaintSinkKind, TaintVerdict } from "./taint-receipt.js";

export interface TaintSinkEvaluation {
  readonly receipt: TaintReceipt;
  readonly verdict: TaintVerdict;
}

export interface EvaluateTaintSinkInput {
  readonly sessionId: string;
  readonly action: TaintAction;
  readonly label: ProvenanceLabel;
  readonly sources: readonly SourceSummary[];
  readonly sink?: TaintSinkKind;
  readonly now?: () => number;
  readonly id?: () => string;
}

const READ_ONLY_TOOLS = new Set([
  "read",
  "grep",
  "glob",
  "notebookread",
  "plan_list",
  "image_read",
  "tmux_pull",
  "find_symbol",
  "find_references",
  "browser.screenshot",
  "browser.read",
  "browser.read_page",
  "browser.plan",
]);

const NONE_TOOLS = new Set(["exitplanmode", "browser.approve_action"]);

const LOCAL_WRITE_TOOLS = new Set([
  "write",
  "edit",
  "notebookedit",
  "plan_create",
  "plan_advance",
  "rename_symbol",
]);

const LOCAL_EXEC_TOOLS = new Set(["bash", "terminal_run", "monitor"]);

const EXTERNAL_TOOLS = new Set([
  "message",
  "websearch",
  "task",
  "askuserquestion",
  "web_fetch",
  "x_search",
  "parallel_search",
  "browser.goto",
  "browser.navigate",
  "browser.click",
  "browser.type",
  "browser.spawn_tab",
]);

const CONNECTOR_PREFIXES = ["jira.", "linear.", "notion.", "confluence.", "drive.", "slack."];

export function decideTaintVerdict(sink: TaintSinkKind, label: ProvenanceLabel): TaintVerdict {
  if (sink === "none" || sink === "read-only") return "receipt";
  if (sink === "external-communication" && label.confidentiality === "private") return "block";
  if (label.integrity === "trusted") return "allow";
  if (label.integrity === "untrusted") return "require-approval";
  if (sink === "destructive" || sink === "external-communication") return "require-approval";
  return "receipt";
}

export function evaluateTaintSink(input: EvaluateTaintSinkInput): TaintSinkEvaluation {
  const sink = input.sink ?? classifyTaintSink(input.action.tool, input.action.args);
  const verdict = decideTaintVerdict(sink, input.label);
  const receipt = createTaintReceipt({
    sessionId: input.sessionId,
    action: input.action,
    sink,
    verdict,
    label: input.label,
    sources: input.sources,
    reason: reasonFor(verdict, sink, input.label),
    now: input.now,
    id: input.id,
  });
  return Object.freeze({ receipt, verdict });
}

export function classifyTaintSink(tool: string, args?: unknown): TaintSinkKind {
  const normalized = tool.trim().toLowerCase();
  if (normalized === "computer_use") return classifyRawComputerUseSink(args);
  if (NONE_TOOLS.has(normalized)) return "none";
  if (READ_ONLY_TOOLS.has(normalized)) return "read-only";
  if (LOCAL_WRITE_TOOLS.has(normalized)) return "local-write";
  if (LOCAL_EXEC_TOOLS.has(normalized)) return "local-exec";
  if (EXTERNAL_TOOLS.has(normalized)) return "external-communication";
  if (CONNECTOR_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return "external-communication";
  }
  return "external-communication";
}

export function classifyComputerUseSink(action: ComputerAction): TaintSinkKind {
  switch (action.type) {
    case "screenshot":
    case "get_active_window":
    case "screen_size":
      return "read-only";
    case "wait":
      return "none";
    case "open_url":
      return "external-communication";
    case "click":
    case "double_click":
    case "move":
    case "mouse_down":
    case "mouse_up":
    case "drag":
    case "drag_path":
    case "scroll_at":
    case "type":
    case "keypress":
    case "open_path":
    case "open_app":
      return "gui-mutation";
    case "clipboard":
      return action.operation === "get" ? "read-only" : "gui-mutation";
  }
}

function classifyRawComputerUseSink(args: unknown): TaintSinkKind {
  if (!args || typeof args !== "object") return "external-communication";
  const action = (args as { readonly action?: unknown }).action;
  if (typeof action !== "string") return "external-communication";
  switch (action.trim().toLowerCase()) {
    case "screenshot":
    case "read_screen":
    case "get_active_window":
    case "screen_size":
    case "clipboard_get":
      return "read-only";
    case "wait":
      return "none";
    case "open_url":
      return "external-communication";
    default:
      return "gui-mutation";
  }
}

function reasonFor(verdict: TaintVerdict, sink: TaintSinkKind, label: ProvenanceLabel): string {
  switch (verdict) {
    case "receipt":
      return `${sink} action recorded with ${label.integrity}/${label.confidentiality} provenance`;
    case "allow":
      return `${sink} action allowed from trusted provenance`;
    case "require-approval":
      return `${sink} action requires approval for ${label.integrity} provenance`;
    case "block":
      return `${sink} action blocked because private data cannot leave the machine`;
  }
}
