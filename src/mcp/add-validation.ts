export const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export const BLOCKED_MCP_COMMANDS: ReadonlySet<string> = new Set([
  "bash",
  "sh",
  "zsh",
  "fish",
  "cmd",
  "cmd.exe",
  "curl",
  "wget",
  "nc",
  "netcat",
  "osascript",
  "powershell",
  "pwsh",
]);

export const ALLOWLISTED_MCP_COMMANDS: ReadonlySet<string> = new Set([
  "node",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "bun",
  "python",
  "python3",
  "uv",
  "uvx",
  "docker",
  "deno",
]);

export interface McpAddValidationInput {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly transport: string;
  readonly trusted: boolean;
}

export function mcpExecutableName(command: string): string {
  return command.split(/[\\/]/).pop()?.toLowerCase() ?? command.toLowerCase();
}

export function isAllowlistedMcpCommand(command: string): boolean {
  return ALLOWLISTED_MCP_COMMANDS.has(mcpExecutableName(command.trim()));
}

export function validateMcpAddRequest(input: McpAddValidationInput): string | null {
  if (!MCP_SERVER_NAME_PATTERN.test(input.name)) {
    return "MCP server name must be 1-80 chars and contain only letters, numbers, dot, underscore, or dash";
  }
  if (input.transport !== "stdio" && input.transport !== "http") {
    return "MCP server transport must be stdio or http";
  }
  if (!Array.isArray(input.args) || input.args.some((arg) => typeof arg !== "string")) {
    return "MCP server args must be strings";
  }

  const command = input.command.trim();
  if (command.length === 0) return "MCP server command required";
  if (/[;&|`$<>]/.test(command)) {
    return "MCP server command must be an executable name or path, not a shell expression";
  }

  const executable = mcpExecutableName(command);
  if (BLOCKED_MCP_COMMANDS.has(executable)) {
    return `MCP server command '${executable}' is blocked; register a concrete MCP executable instead`;
  }

  const pathLike = command.includes("/") || command.includes("\\") || command.startsWith(".");
  if ((pathLike || !ALLOWLISTED_MCP_COMMANDS.has(executable)) && !input.trusted) {
    return "untrusted MCP command requires --trust after explicit user confirmation";
  }

  return null;
}
