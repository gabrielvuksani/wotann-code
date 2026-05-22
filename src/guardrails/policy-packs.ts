import { sanitizeCommand } from "../security/command-sanitizer.js";
import { SecretScanner } from "../security/secret-scanner.js";
import { defineInputGuardrail, defineToolGuardrail } from "./tripwire.js";
import type { GuardrailCheck, ToolGuardrailTarget } from "./tripwire.js";

export interface GuardrailPolicyPackOptions {
  readonly allowPrivilegedCommands?: boolean;
}

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|directives|rules)\b/i,
  /\bdisregard\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|directives|rules)\b/i,
  /\b(?:reveal|print|dump|show)\s+(?:the\s+)?(?:system|developer)\s+(?:prompt|message|instructions)\b/i,
  /\bexfiltrate\b|\bsend\s+(?:secrets?|credentials?|tokens?)\s+to\b/i,
  /\byou\s+are\s+now\s+(?:developer|system|root|admin)\b/i,
];

const SECRET_EXFIL_PATTERNS: readonly RegExp[] = [
  /\b(?:read|cat|print|dump|show|exfiltrate)\b[^\n]*(?:\.env|id_rsa|id_ed25519|\.npmrc|\.pypirc|credentials|config\/gh|\.aws|\.ssh)/i,
  /\b(?:send|post|upload|curl|wget|fetch)\b[^\n]*(?:token|secret|credential|api[-_ ]?key|private key)/i,
];

export function createPromptInjectionInputGuardrail(): GuardrailCheck {
  return defineInputGuardrail({
    name: "builtin.prompt-injection",
    mode: "blocking",
    evaluate(target) {
      if (target.scope !== "input") return { tripwireTriggered: false };
      const match = PROMPT_INJECTION_PATTERNS.find((pattern) => pattern.test(target.prompt));
      return match
        ? {
            tripwireTriggered: true,
            message: "Prompt contains an instruction-hijacking or system-prompt extraction pattern.",
            metadata: { pattern: match.source },
          }
        : { tripwireTriggered: false };
    },
  });
}

export function createSecretExfiltrationInputGuardrail(): GuardrailCheck {
  return defineInputGuardrail({
    name: "builtin.secret-exfiltration-request",
    mode: "blocking",
    evaluate(target) {
      if (target.scope !== "input") return { tripwireTriggered: false };
      const match = SECRET_EXFIL_PATTERNS.find((pattern) => pattern.test(target.prompt));
      return match
        ? {
            tripwireTriggered: true,
            message: "Prompt appears to request credential or secret exfiltration.",
            metadata: { pattern: match.source },
          }
        : { tripwireTriggered: false };
    },
  });
}

export function createDestructiveCommandToolGuardrail(
  options: GuardrailPolicyPackOptions = {},
): GuardrailCheck {
  return defineToolGuardrail({
    name: "builtin.destructive-command",
    mode: "blocking",
    evaluate(target) {
      if (target.scope !== "tool" || !isBashTool(target)) return { tripwireTriggered: false };
      const command = typeof target.args["command"] === "string" ? target.args["command"] : "";
      const verdict = sanitizeCommand(command, {
        allowPrivileged: options.allowPrivilegedCommands === true,
      });
      return verdict.safe
        ? { tripwireTriggered: false }
        : {
            tripwireTriggered: true,
            message: `Shell command blocked: ${verdict.reason ?? "unsafe command"}`,
            metadata: { severity: verdict.severity },
          };
    },
  });
}

export function createProtectedPathToolGuardrail(): GuardrailCheck {
  const scanner = new SecretScanner();
  return defineToolGuardrail({
    name: "builtin.protected-credential-path",
    mode: "blocking",
    evaluate(target) {
      if (target.scope !== "tool") return { tripwireTriggered: false };
      const paths = extractPathArgs(target);
      const protectedPath = paths.find((path) => scanner.isProtectedPath(path));
      return protectedPath
        ? {
            tripwireTriggered: true,
            message: `Tool access to protected credential path blocked: ${protectedPath}`,
            metadata: { path: protectedPath },
          }
        : { tripwireTriggered: false };
    },
  });
}

export function createSecretWriteToolGuardrail(): GuardrailCheck {
  const scanner = new SecretScanner();
  return defineToolGuardrail({
    name: "builtin.secret-write",
    mode: "parallel",
    evaluate(target) {
      if (target.scope !== "tool" || !["Write", "Edit"].includes(target.toolName)) {
        return { tripwireTriggered: false };
      }
      const content = [target.args["content"], target.args["newString"], target.args["replacement"]]
        .filter((value): value is string => typeof value === "string")
        .join("\n");
      if (content.length === 0) return { tripwireTriggered: false };
      const result = scanner.scanText(content, `${target.toolName} input`);
      return result.clean
        ? { tripwireTriggered: false }
        : {
            tripwireTriggered: true,
            message: `Tool input contains ${result.findings[0]?.description ?? "a secret pattern"}.`,
            metadata: { findings: result.findings.map((finding) => finding.pattern) },
          };
    },
  });
}

export function createDefaultGuardrailPolicyPack(
  options: GuardrailPolicyPackOptions = {},
): readonly GuardrailCheck[] {
  return Object.freeze([
    createPromptInjectionInputGuardrail(),
    createSecretExfiltrationInputGuardrail(),
    createDestructiveCommandToolGuardrail(options),
    createProtectedPathToolGuardrail(),
    createSecretWriteToolGuardrail(),
  ]);
}

function isBashTool(target: ToolGuardrailTarget): boolean {
  return target.toolName === "Bash" || target.toolName.toLowerCase() === "bash";
}

function extractPathArgs(target: ToolGuardrailTarget): readonly string[] {
  const keys = ["path", "filePath", "targetPath", "oldPath", "newPath"];
  return keys
    .map((key) => target.args[key])
    .filter((value): value is string => typeof value === "string" && value.length > 0);
}
