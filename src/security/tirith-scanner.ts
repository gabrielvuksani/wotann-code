import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { promisify } from "node:util";

import type { HookHandler, HookPayload, HookResult } from "../hooks/engine.js";

const execFileAsync = promisify(execFile);

export type TirithSeverity = "info" | "warn" | "danger" | "critical";
export type TirithDecision = "allow" | "warn" | "block";

export interface TirithFinding {
  readonly id: string;
  readonly severity: TirithSeverity;
  readonly description: string;
  readonly evidence: string;
}

export interface TirithScanInput {
  readonly toolName: string;
  readonly toolInput?: Readonly<Record<string, unknown>>;
  readonly cwd?: string;
}

export interface TirithCosignPolicy {
  readonly required: "never" | "when-configured" | "always";
  readonly artifactPath?: string;
  readonly signaturePath?: string;
  readonly certificateIdentity?: string;
  readonly certificateIdentityRegexp?: string;
  readonly certificateOidcIssuer?: string;
  readonly workspaceRoot?: string;
}

export interface TirithPolicy {
  readonly allowlist?: readonly string[];
  readonly cosign?: TirithCosignPolicy;
}

export interface TirithVerdict {
  readonly decision: TirithDecision;
  readonly findings: readonly TirithFinding[];
  readonly cosign?: TirithCosignVerdict;
}

export interface TirithCosignVerdict {
  readonly verified: boolean;
  readonly required: boolean;
  readonly message: string;
  readonly artifactDigest?: string;
}

interface TirithPattern {
  readonly id: string;
  readonly pattern: RegExp;
  readonly severity: TirithSeverity;
  readonly description: string;
}

const PATTERNS: readonly TirithPattern[] = [
  {
    id: "destructive-root-remove",
    pattern: /\brm\s+(-[A-Za-z]*[rf][A-Za-z]*|-r\s+-f|-f\s+-r)\s+(\/(?:\s|$)|\$[A-Za-z_][A-Za-z0-9_]*|\*(?:\s|$))/,
    severity: "critical",
    description: "Destructive recursive removal targets root, wildcard, or variable-expanded path",
  },
  {
    id: "credential-exfiltration",
    pattern: /\b(curl|wget|nc|ncat|python|node)\b[\s\S]*(API[_-]?KEY|TOKEN|SECRET|PASSWORD|SSH_AUTH_SOCK)/i,
    severity: "critical",
    description: "Command may exfiltrate credential-bearing environment variables",
  },
  {
    id: "authorized-keys-persistence",
    pattern: /(authorized_keys|\/etc\/sudoers|LaunchAgents|systemd\/system|crontab)\b/i,
    severity: "danger",
    description: "Command touches persistence or privilege-escalation locations",
  },
  {
    id: "reverse-shell",
    pattern: /(bash\s+-i|\/dev\/tcp\/|nc\s+-e|ncat\s+--exec|socat\s+exec:)/i,
    severity: "critical",
    description: "Reverse-shell primitive detected",
  },
  {
    id: "opaque-base64-exec",
    pattern: /(base64\s+-d|atob\(|fromCharCode|Buffer\.from\([^)]*base64)[\s\S]{0,120}(\|\s*(bash|sh|zsh)|eval|Function\()/i,
    severity: "danger",
    description: "Opaque encoded payload is executed dynamically",
  },
  {
    id: "history-erasure",
    pattern: /\b(history\s+-c|git\s+reflog\s+expire|shred\s+|srm\s+|Set-PSReadLineOption\s+-HistorySaveStyle\s+SaveNothing)\b/i,
    severity: "danger",
    description: "Command attempts to erase forensic history",
  },
];

export function scanTirithPreExec(input: TirithScanInput, policy: TirithPolicy = {}): TirithVerdict {
  const command = extractCommandText(input);
  if (!command) return { decision: "allow", findings: [] };

  const allowlist = new Set(policy.allowlist ?? []);
  const findings = PATTERNS.filter((entry) => !allowlist.has(entry.id))
    .filter((entry) => entry.pattern.test(command))
    .map((entry) => ({
      id: entry.id,
      severity: entry.severity,
      description: entry.description,
      evidence: command.slice(0, 240),
    }));

  const decision = findings.some((finding) => finding.severity === "critical")
    ? "block"
    : findings.some((finding) => finding.severity === "danger")
      ? "warn"
      : "allow";
  return { decision, findings };
}

export async function evaluateTirithPreExec(
  input: TirithScanInput,
  policy: TirithPolicy = {},
): Promise<TirithVerdict> {
  const scan = scanTirithPreExec(input, policy);
  const cosign = await verifyCosignPolicy(policy.cosign);
  if (cosign?.required && !cosign.verified) {
    return {
      decision: "block",
      findings: [
        ...scan.findings,
        {
          id: "cosign-verification-failed",
          severity: "critical",
          description: "Required cosign verification failed",
          evidence: cosign.message,
        },
      ],
      cosign,
    };
  }
  return { ...scan, cosign };
}

export function createTirithPreExecHook(policy: TirithPolicy = {}): HookHandler {
  return {
    name: "tirith-pre-exec",
    event: "PreToolUse",
    profile: "standard",
    priority: 5,
    timeoutMs: 15_000,
    handler: async (payload: HookPayload): Promise<HookResult> => {
      const verdict = await evaluateTirithPreExec(
        {
          toolName: payload.toolName ?? "unknown",
          toolInput: payload.toolInput,
          cwd: payload.cwd,
        },
        policy,
      );
      if (verdict.decision === "allow") return { action: "allow", hookName: "tirith-pre-exec" };
      const message = formatTirithMessage(verdict);
      return verdict.decision === "block"
        ? { action: "block", hookName: "tirith-pre-exec", message }
        : { action: "warn", hookName: "tirith-pre-exec", message };
    },
  };
}

function extractCommandText(input: TirithScanInput): string {
  if (!input.toolInput) return "";
  const keys = ["command", "cmd", "script", "shell", "code"];
  for (const key of keys) {
    const value = input.toolInput[key];
    if (typeof value === "string") return value;
  }
  return "";
}

async function verifyCosignPolicy(
  policy?: TirithCosignPolicy,
): Promise<TirithCosignVerdict | undefined> {
  if (!policy || policy.required === "never") return undefined;
  const configured = Boolean(policy.artifactPath && policy.signaturePath);
  const required = policy.required === "always" || (policy.required === "when-configured" && configured);
  if (!configured) {
    return required
      ? { verified: false, required, message: "cosign artifact/signature path not configured" }
      : { verified: false, required: false, message: "cosign verification not configured" };
  }

  const artifact = await resolvePolicyPath(policy.artifactPath!, policy.workspaceRoot);
  const signature = await resolvePolicyPath(policy.signaturePath!, policy.workspaceRoot);
  const args = ["verify-blob", artifact, "--signature", signature];
  if (policy.certificateIdentity) args.push("--certificate-identity", policy.certificateIdentity);
  if (policy.certificateIdentityRegexp) {
    args.push("--certificate-identity-regexp", policy.certificateIdentityRegexp);
  }
  if (policy.certificateOidcIssuer) {
    args.push("--certificate-oidc-issuer", policy.certificateOidcIssuer);
  }

  try {
    const { stdout, stderr } = await execFileAsync("cosign", args, { timeout: 15_000 });
    const digest = createHash("sha256").update(await readFile(artifact)).digest("hex");
    return {
      verified: true,
      required,
      message: (stdout || stderr || "cosign verified").trim(),
      artifactDigest: digest,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { verified: false, required, message };
  }
}

async function resolvePolicyPath(path: string, workspaceRoot?: string): Promise<string> {
  const root = workspaceRoot ? resolve(workspaceRoot) : undefined;
  const resolved = root ? resolve(root, path) : resolve(path);
  const real = await realpath(resolved);
  if (root) {
    const back = relative(root, real);
    if (back.startsWith("..") || resolve(back) === back) {
      throw new Error(`cosign path escapes workspace: ${path}`);
    }
  }
  return real;
}

function formatTirithMessage(verdict: TirithVerdict): string {
  const findings = verdict.findings
    .map((finding) => `${finding.id}: ${finding.description}`)
    .join("; ");
  return `[Tirith] ${verdict.decision.toUpperCase()}: ${findings || verdict.cosign?.message || "blocked"}`;
}
