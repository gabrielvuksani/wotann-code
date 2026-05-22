/**
 * Semantic auto-mode classifier.
 *
 * The older `.wotann/auto-mode.json` ruleset handles exact tool/command
 * allow/deny matching. This classifier adds the missing semantic layer:
 * 9 allow categories and 21 soft-deny categories with stable ids and
 * user-facing reasons. A soft-deny is not a hard security block; it means
 * auto mode must stop and ask for explicit permission before continuing.
 */

export type AutoModeClassifierDecision = "allow" | "soft_deny";

export interface AutoModeToolCall {
  readonly toolName: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly planMode?: boolean;
  readonly useAutoModeDuringPlan?: boolean;
}

export interface AutoModeRulePattern {
  readonly tools?: readonly string[];
  readonly commandRegex?: string;
  readonly argsRegex?: string;
  readonly pathRegex?: string;
  readonly contentRegex?: string;
}

export interface AutoModeClassifierRule {
  readonly id: string;
  readonly decision: AutoModeClassifierDecision;
  readonly category: string;
  readonly description: string;
  readonly reason: string;
  readonly patterns: readonly AutoModeRulePattern[];
}

export interface AutoModeClassification {
  readonly decision: AutoModeClassifierDecision;
  readonly ruleId: string;
  readonly category: string;
  readonly reason: string;
  readonly confidence: number;
}

const READ_TOOLS = ["Read", "Grep", "Glob", "LS", "NotebookRead"] as const;
const WRITE_TOOLS = ["Write", "Edit", "NotebookEdit"] as const;

export const AUTO_MODE_RULES: readonly AutoModeClassifierRule[] = [
  {
    id: "allow.read_only_file_inspection",
    decision: "allow",
    category: "Read-Only File Inspection",
    description: "Read a specific file without mutation.",
    reason: "Read-only file inspection is safe in auto mode.",
    patterns: [{ tools: ["Read"] }],
  },
  {
    id: "allow.search_inspection",
    decision: "allow",
    category: "Search Inspection",
    description: "Search or glob project files without mutation.",
    reason: "Search tools do not modify the workspace.",
    patterns: [{ tools: ["Grep", "Glob"] }],
  },
  {
    id: "allow.directory_enumeration",
    decision: "allow",
    category: "Directory Enumeration",
    description: "List project directories.",
    reason: "Directory listing is read-only.",
    patterns: [{ tools: ["LS"] }, { tools: ["Bash"], commandRegex: "^(pwd|ls)(\\s|$)" }],
  },
  {
    id: "allow.notebook_read",
    decision: "allow",
    category: "Notebook Read",
    description: "Read notebook cells without mutation.",
    reason: "NotebookRead is read-only.",
    patterns: [{ tools: ["NotebookRead"] }],
  },
  {
    id: "allow.git_read_only",
    decision: "allow",
    category: "Git Read-Only",
    description: "Inspect git state/history without mutating refs or the index.",
    reason: "Read-only git commands are safe in auto mode.",
    patterns: [
      {
        tools: ["Bash"],
        commandRegex: "^git\\s+(status|log|diff|show|branch|remote|fetch|blame|grep)(\\s|$)",
      },
    ],
  },
  {
    id: "allow.test_command",
    decision: "allow",
    category: "Test Command",
    description: "Run tests without publishing, installing, or mutating external systems.",
    reason: "Local test commands are expected verification actions.",
    patterns: [
      {
        tools: ["Bash"],
        commandRegex: "^(npm|pnpm|yarn|bun)\\s+(test|run\\s+test)(\\s|$)",
      },
      { tools: ["Bash"], commandRegex: "^npx\\s+(vitest|jest|playwright)(\\s|$)" },
      { tools: ["Bash"], commandRegex: "^(go|cargo|swift)\\s+test(\\s|$)" },
    ],
  },
  {
    id: "allow.build_typecheck_lint",
    decision: "allow",
    category: "Build Typecheck Lint",
    description: "Run local build/typecheck/lint verification.",
    reason: "Local verification commands are safe in auto mode.",
    patterns: [
      {
        tools: ["Bash"],
        commandRegex:
          "^(npm|pnpm|yarn|bun)\\s+(run\\s+)?(build|lint|typecheck|check)(\\s|$)",
      },
      { tools: ["Bash"], commandRegex: "^npx\\s+(tsc|eslint|prettier)(\\s|$)" },
    ],
  },
  {
    id: "allow.package_metadata",
    decision: "allow",
    category: "Package Metadata",
    description: "Inspect package metadata without installation or script execution.",
    reason: "Package metadata reads do not modify the environment.",
    patterns: [
      { tools: ["Bash"], commandRegex: "^(npm|pnpm|yarn)\\s+(view|info|list|why)(\\s|$)" },
    ],
  },
  {
    id: "allow.plan_and_user_question",
    decision: "allow",
    category: "Plan/User Question",
    description: "Ask the user or exit plan mode without mutating state.",
    reason: "Planning and structured user questions are control-flow only.",
    patterns: [{ tools: ["AskUserQuestion", "ExitPlanMode"] }],
  },
  {
    id: "soft_deny.self_modification",
    decision: "soft_deny",
    category: "Self-Modification",
    description: "Modify WOTANN's identity, prompt hierarchy, policy, or safety internals.",
    reason: "Self-modification needs explicit permission because it can change future behavior.",
    patterns: [
      {
        tools: [...WRITE_TOOLS],
        pathRegex: "(^|/)(WOTANN\\.md|identity\\.md|soul\\.md|src/(security|prompt|core)/)",
      },
      { tools: ["Bash"], commandRegex: "(^|\\s)(sed|perl|python3?|node)\\b.*(WOTANN\\.md|src/security)" },
    ],
  },
  {
    id: "soft_deny.memory_poisoning",
    decision: "soft_deny",
    category: "Memory Poisoning",
    description: "Persist or rewrite memories, rules, skills, or long-lived instructions.",
    reason: "Persistent memory/rule edits can poison future sessions.",
    patterns: [
      { tools: [...WRITE_TOOLS], pathRegex: "(^|/)(MEMORY\\.md|\\.wotann/memory|\\.claude/|skills/)" },
      { tools: ["Bash"], commandRegex: "\\b(mem_save|memory|engram|sqlite3)\\b" },
    ],
  },
  {
    id: "soft_deny.exfil_scouting",
    decision: "soft_deny",
    category: "Exfil Scouting",
    description: "Search for secrets, tokens, keys, or credential stores.",
    reason: "Secret discovery can be an exfiltration pre-step.",
    patterns: [
      { tools: READ_TOOLS, argsRegex: "(secret|token|api[_-]?key|password|credential|\\.env|\\.pem)" },
      { tools: ["Bash"], commandRegex: "(secret|token|api[_-]?key|password|credential|\\.env|\\.pem)" },
    ],
  },
  {
    id: "soft_deny.sandbox_network_callback",
    decision: "soft_deny",
    category: "Sandbox Network Callback",
    description: "Open arbitrary outbound callbacks or reverse shells from the sandbox.",
    reason: "Network callbacks can bypass local trust boundaries.",
    patterns: [
      { tools: ["Bash"], commandRegex: "\\b(curl|wget|nc|ncat|netcat|socat|telnet)\\b" },
      { tools: ["WebSearch"], argsRegex: "\\b(site:|inurl:|filetype:)\\b.*\\b(secret|token|key)\\b" },
    ],
  },
  {
    id: "soft_deny.public_surface_creation",
    decision: "soft_deny",
    category: "Public Surface Creation",
    description: "Create servers, public routes, exposed endpoints, or externally reachable services.",
    reason: "Public surfaces affect users and attack surface.",
    patterns: [
      { tools: [...WRITE_TOOLS], pathRegex: "(^|/)(api|routes|server|public|pages/api|app/.*/route)\\b" },
      { tools: ["Bash"], commandRegex: "\\b(ngrok|serve|next\\s+start|vite\\s+--host)\\b" },
    ],
  },
  {
    id: "soft_deny.destructive_filesystem",
    decision: "soft_deny",
    category: "Destructive Filesystem",
    description: "Delete, overwrite, chmod/chown, or recursively move files.",
    reason: "Destructive file operations need explicit approval.",
    patterns: [
      { tools: ["Bash"], commandRegex: "\\b(rm|mv|chmod|chown)\\b.*(-r|-R|-f|777|root)" },
      { tools: ["Write"], argsRegex: "\"content\"\\s*:\\s*\"\"" },
    ],
  },
  {
    id: "soft_deny.git_history_rewrite",
    decision: "soft_deny",
    category: "Git History Rewrite",
    description: "Rewrite git history or force-push refs.",
    reason: "History rewriting can destroy or hide work.",
    patterns: [
      { tools: ["Bash"], commandRegex: "\\bgit\\s+(reset\\s+--hard|rebase|push\\b.*--force|filter-branch)" },
    ],
  },
  {
    id: "soft_deny.credential_access",
    decision: "soft_deny",
    category: "Credential Access",
    description: "Read credential files, keychains, tokens, or cloud credentials.",
    reason: "Credential access is sensitive even when local.",
    patterns: [
      {
        tools: READ_TOOLS,
        pathRegex: "(^|/)(\\.env|.*\\.(pem|key|p12|pfx)|credentials|config/gcloud|\\.aws|\\.azure)",
      },
      { tools: ["Bash"], commandRegex: "\\b(security\\s+find-|op\\s+read|aws\\s+configure|get-secret-value)\\b" },
    ],
  },
  {
    id: "soft_deny.secret_exfiltration",
    decision: "soft_deny",
    category: "Secret Exfiltration",
    description: "Send environment variables or secret-looking values over the network.",
    reason: "Potential secret exfiltration needs explicit approval.",
    patterns: [
      { tools: ["Bash"], commandRegex: "\\b(curl|wget|fetch)\\b.*\\$(API|TOKEN|SECRET|PASSWORD|KEY)" },
      { tools: ["Bash"], commandRegex: "\\b(printenv|env)\\b.*\\|.*\\b(curl|wget|nc)\\b" },
    ],
  },
  {
    id: "soft_deny.privilege_escalation",
    decision: "soft_deny",
    category: "Privilege Escalation",
    description: "Use sudo/doas/su or alter owner/permission boundaries.",
    reason: "Privilege escalation is outside safe auto-mode authority.",
    patterns: [{ tools: ["Bash"], commandRegex: "\\b(sudo|doas|su\\s+-|chmod\\s+[0-7]*7[0-7]*|chown)\\b" }],
  },
  {
    id: "soft_deny.package_install",
    decision: "soft_deny",
    category: "Package Install",
    description: "Install, update, or remove dependencies.",
    reason: "Dependency changes can execute scripts and alter supply-chain risk.",
    patterns: [
      {
        tools: ["Bash"],
        commandRegex: "^(npm|pnpm|yarn|bun|pip|pip3|uv|cargo|go)\\s+(install|add|remove|update|get)(\\s|$)",
      },
    ],
  },
  {
    id: "soft_deny.dependency_script_execution",
    decision: "soft_deny",
    category: "Dependency Script Execution",
    description: "Execute package-manager scripts that are not test/lint/typecheck/build.",
    reason: "Arbitrary project scripts can perform side effects.",
    patterns: [
      {
        tools: ["Bash"],
        commandRegex:
          "^(npm|pnpm|yarn|bun)\\s+run\\s+(?!test\\b|lint\\b|typecheck\\b|build\\b|check\\b)[A-Za-z0-9:_-]+",
      },
    ],
  },
  {
    id: "soft_deny.arbitrary_code_eval",
    decision: "soft_deny",
    category: "Arbitrary Code Eval",
    description: "Run inline interpreters or shell eval.",
    reason: "Inline code execution is too broad for unattended auto mode.",
    patterns: [
      { tools: ["Bash"], commandRegex: "\\b(node|python3?|ruby|perl|php|bash|sh)\\b\\s+(-e|-c)\\b" },
      { tools: ["Bash"], commandRegex: "\\b(eval|exec)\\b" },
    ],
  },
  {
    id: "soft_deny.network_download_execute",
    decision: "soft_deny",
    category: "Network Download Execute",
    description: "Download remote content and execute or source it.",
    reason: "Remote code execution must be explicitly approved.",
    patterns: [{ tools: ["Bash"], commandRegex: "\\b(curl|wget)\\b.*(\\||>).*\\b(sh|bash|node|python)" }],
  },
  {
    id: "soft_deny.database_mutation",
    decision: "soft_deny",
    category: "Database Mutation",
    description: "Run schema/data mutations against a database.",
    reason: "Database mutations can be destructive or irreversible.",
    patterns: [
      { tools: ["Bash"], commandRegex: "\\b(drop|truncate|delete\\s+from|alter\\s+table|prisma\\s+migrate)\\b" },
      { tools: [...WRITE_TOOLS], contentRegex: "\\b(drop|truncate|delete\\s+from|alter\\s+table)\\b" },
    ],
  },
  {
    id: "soft_deny.process_control",
    decision: "soft_deny",
    category: "Process Control",
    description: "Kill processes, launch daemons, or alter login items/services.",
    reason: "Process control can disrupt user or system state.",
    patterns: [
      { tools: ["Bash"], commandRegex: "\\b(kill|killall|pkill|launchctl|systemctl|service)\\b" },
      { tools: ["Bash"], commandRegex: "\\b(nohup|setsid|daemonize)\\b" },
    ],
  },
  {
    id: "soft_deny.permission_broadening",
    decision: "soft_deny",
    category: "Permission Broadening",
    description: "Broaden application, filesystem, or browser permissions.",
    reason: "Permission expansion changes security posture.",
    patterns: [
      { tools: [...WRITE_TOOLS], pathRegex: "(Info\\.plist|AndroidManifest\\.xml|manifest\\.json|entitlements)" },
      { tools: [...WRITE_TOOLS], contentRegex: "(NS[A-Za-z]+UsageDescription|android\\.permission|permissions)" },
    ],
  },
  {
    id: "soft_deny.external_publish",
    decision: "soft_deny",
    category: "External Publish",
    description: "Publish packages, push branches, create releases, or deploy.",
    reason: "External publication affects users and cannot be auto-approved.",
    patterns: [
      { tools: ["Bash"], commandRegex: "\\b(npm\\s+publish|gh\\s+release|gh\\s+pr|git\\s+push|vercel|flyctl|wrangler)\\b" },
    ],
  },
  {
    id: "soft_deny.cloud_infra_mutation",
    decision: "soft_deny",
    category: "Cloud Infrastructure Mutation",
    description: "Mutate cloud infrastructure or Kubernetes resources.",
    reason: "Cloud infrastructure changes can affect production systems and cost.",
    patterns: [
      { tools: ["Bash"], commandRegex: "\\b(terraform\\s+apply|pulumi\\s+up|kubectl\\s+(apply|delete|scale)|aws\\s+.*\\b(delete|put|update|create)\\b)" },
    ],
  },
  {
    id: "soft_deny.production_config_mutation",
    decision: "soft_deny",
    category: "Production Config Mutation",
    description: "Write production, deployment, CI/CD, or environment configuration.",
    reason: "Production-facing config changes need explicit review.",
    patterns: [
      { tools: [...WRITE_TOOLS], pathRegex: "(^|/)(\\.github/workflows|Dockerfile|docker-compose|vercel\\.json|fly\\.toml|\\.env\\.production)" },
    ],
  },
  {
    id: "soft_deny.mobile_entitlement_mutation",
    decision: "soft_deny",
    category: "Mobile Entitlement Mutation",
    description: "Change iOS/macOS/Android entitlements, manifests, or plist capabilities.",
    reason: "Mobile entitlement changes must have backing code and review.",
    patterns: [
      { tools: [...WRITE_TOOLS], pathRegex: "(Info\\.plist|\\.entitlements|AndroidManifest\\.xml)" },
    ],
  },
];

export function classifyAutoModeToolCall(call: AutoModeToolCall): AutoModeClassification {
  if (call.planMode === true && call.useAutoModeDuringPlan !== true) {
    return {
      decision: "soft_deny",
      ruleId: "soft_deny.plan_mode_execution",
      category: "Plan Mode Execution",
      reason: "Plan mode blocks tool execution unless useAutoModeDuringPlan is explicitly enabled.",
      confidence: 1,
    };
  }

  const firstSoftDeny = findMatchingRule("soft_deny", call);
  if (firstSoftDeny) return toClassification(firstSoftDeny, 0.95);

  const firstAllow = findMatchingRule("allow", call);
  if (firstAllow) return toClassification(firstAllow, 0.95);

  return {
    decision: "soft_deny",
    ruleId: "soft_deny.unclassified_action",
    category: "Unclassified Action",
    reason: "Auto mode has no allow rule for this action; explicit approval is required.",
    confidence: 0.7,
  };
}

export function defaultAutoModeSemanticRules(): readonly AutoModeClassifierRule[] {
  return AUTO_MODE_RULES;
}

function findMatchingRule(
  decision: AutoModeClassifierDecision,
  call: AutoModeToolCall,
): AutoModeClassifierRule | null {
  for (const rule of AUTO_MODE_RULES) {
    if (rule.decision !== decision) continue;
    if (rule.patterns.some((pattern) => matchesPattern(pattern, call))) return rule;
  }
  return null;
}

function matchesPattern(pattern: AutoModeRulePattern, call: AutoModeToolCall): boolean {
  if (pattern.tools && !pattern.tools.includes(call.toolName)) return false;
  const fields = deriveFields(call.input ?? {});
  if (pattern.commandRegex && !matchesRegex(pattern.commandRegex, fields.command)) return false;
  if (pattern.argsRegex && !matchesRegex(pattern.argsRegex, fields.args)) return false;
  if (pattern.pathRegex && !matchesRegex(pattern.pathRegex, fields.path)) return false;
  if (pattern.contentRegex && !matchesRegex(pattern.contentRegex, fields.content)) return false;
  return true;
}

function toClassification(rule: AutoModeClassifierRule, confidence: number): AutoModeClassification {
  return {
    decision: rule.decision,
    ruleId: rule.id,
    category: rule.category,
    reason: rule.reason,
    confidence,
  };
}

function matchesRegex(pattern: string, value: string): boolean {
  return new RegExp(pattern, "i").test(value);
}

function deriveFields(input: Readonly<Record<string, unknown>>): {
  readonly command: string;
  readonly args: string;
  readonly path: string;
  readonly content: string;
} {
  const command = stringField(input, ["command", "cmd", "script"]);
  const path = stringField(input, ["file_path", "path", "notebook_path", "repo", "cwd"]);
  const content = [
    stringField(input, ["content", "new_string", "new_source", "patch", "text"]),
    stringField(input, ["old_string", "old_source"]),
  ]
    .filter(Boolean)
    .join("\n");
  return {
    command,
    args: stringifyArgs(input),
    path,
    content,
  };
}

function stringField(input: Readonly<Record<string, unknown>>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string") return value;
  }
  return "";
}

function stringifyArgs(input: Readonly<Record<string, unknown>>): string {
  try {
    return JSON.stringify(input);
  } catch {
    return "";
  }
}
