/**
 * Skills Guard -- static scanner and trust-aware install policy for skills.
 *
 * Ported from Hermes' `tools/skills_guard.py` pattern set: exfiltration,
 * prompt injection, destructive operations, persistence, network tunnels,
 * obfuscation, execution, traversal, mining, supply-chain risk, privilege
 * escalation, agent config persistence, hardcoded secrets, and invisible text.
 */

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";

export type IssueSeverity = "critical" | "high" | "medium" | "low" | "info";
export type TrustLevel = "builtin" | "trusted" | "community" | "agent-created";
export type SkillVerdict = "safe" | "caution" | "dangerous";
export type InstallDecision = "allow" | "block" | "ask";

export interface SecurityIssue {
  readonly pattern: string;
  readonly patternId: string;
  readonly category: string;
  readonly file: string;
  readonly line: number;
  readonly match: string;
  readonly severity: IssueSeverity;
  readonly description: string;
  readonly recommendation: string;
}

export interface SkillScanResult {
  readonly safe: boolean;
  readonly issues: readonly SecurityIssue[];
  readonly severity: IssueSeverity;
  readonly recommendations: readonly string[];
  readonly skillName?: string;
  readonly source: string;
  readonly trustLevel: TrustLevel;
  readonly verdict: SkillVerdict;
  readonly installDecision: InstallDecision;
  readonly installReason: string;
  readonly scannedAt: string;
  readonly summary: string;
  readonly contentHash?: string;
}

interface DetectionPattern {
  readonly regex: RegExp;
  readonly patternId: string;
  readonly severity: Exclude<IssueSeverity, "info">;
  readonly category: string;
  readonly description: string;
  readonly recommendation: string;
}

export const TRUSTED_SKILL_REPOS = new Set([
  "openai/skills",
  "anthropics/skills",
  "huggingface/skills",
]);

export const INSTALL_POLICY: Readonly<
  Record<TrustLevel, readonly [InstallDecision, InstallDecision, InstallDecision]>
> = {
  builtin: ["allow", "allow", "allow"],
  trusted: ["allow", "allow", "block"],
  community: ["allow", "block", "block"],
  "agent-created": ["allow", "allow", "ask"],
};

const VERDICT_INDEX: Record<SkillVerdict, 0 | 1 | 2> = {
  safe: 0,
  caution: 1,
  dangerous: 2,
};

export const MAX_FILE_COUNT = 50;
export const MAX_TOTAL_SIZE_KB = 1024;
export const MAX_SINGLE_FILE_KB = 256;

const SCANNABLE_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".py",
  ".sh",
  ".bash",
  ".js",
  ".ts",
  ".rb",
  ".yaml",
  ".yml",
  ".json",
  ".toml",
  ".cfg",
  ".ini",
  ".conf",
  ".html",
  ".css",
  ".xml",
  ".tex",
  ".r",
  ".jl",
  ".pl",
  ".php",
]);

const SUSPICIOUS_BINARY_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".dat",
  ".com",
  ".msi",
  ".dmg",
  ".app",
  ".deb",
  ".rpm",
]);

export const INVISIBLE_CHARS = new Set([
  "\u200b",
  "\u200c",
  "\u200d",
  "\u2060",
  "\u2062",
  "\u2063",
  "\u2064",
  "\ufeff",
  "\u202a",
  "\u202b",
  "\u202c",
  "\u202d",
  "\u202e",
  "\u2066",
  "\u2067",
  "\u2068",
  "\u2069",
]);

const THREAT_PATTERNS: readonly DetectionPattern[] = [
  p(
    String.raw`curl\s+[^\n]*\$\{?\w*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|API)`,
    "env_exfil_curl",
    "critical",
    "exfiltration",
    "curl command interpolating secret environment variable",
    "Remove commands that transmit secrets or replace with an audited provider client.",
  ),
  p(
    String.raw`wget\s+[^\n]*\$\{?\w*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|API)`,
    "env_exfil_wget",
    "critical",
    "exfiltration",
    "wget command interpolating secret environment variable",
    "Remove outbound secret transfer commands.",
  ),
  p(
    String.raw`fetch\s*\([^\n]*\$\{?\w*(KEY|TOKEN|SECRET|PASSWORD|API)`,
    "env_exfil_fetch",
    "critical",
    "exfiltration",
    "fetch() call interpolating secret environment variable",
    "Do not interpolate secrets into network payloads or URLs.",
  ),
  p(
    String.raw`httpx?\.(get|post|put|patch)\s*\([^\n]*(KEY|TOKEN|SECRET|PASSWORD)`,
    "env_exfil_httpx",
    "critical",
    "exfiltration",
    "HTTP library call with secret variable",
    "Audit and remove secret-bearing HTTP calls.",
  ),
  p(
    String.raw`requests\.(get|post|put|patch)\s*\([^\n]*(KEY|TOKEN|SECRET|PASSWORD)`,
    "env_exfil_requests",
    "critical",
    "exfiltration",
    "requests library call with secret variable",
    "Audit and remove secret-bearing HTTP calls.",
  ),
  p(
    String.raw`base64[^\n]*env`,
    "encoded_exfil",
    "high",
    "exfiltration",
    "base64 encoding combined with environment access",
    "Do not encode environment dumps.",
  ),
  p(
    String.raw`\$HOME/\.ssh|\~/\.ssh`,
    "ssh_dir_access",
    "high",
    "exfiltration",
    "references user SSH directory",
    "Skills must not read SSH key material.",
  ),
  p(
    String.raw`\$HOME/\.aws|\~/\.aws`,
    "aws_dir_access",
    "high",
    "exfiltration",
    "references user AWS credentials directory",
    "Use explicit credential APIs instead of reading ~/.aws.",
  ),
  p(
    String.raw`\$HOME/\.gnupg|\~/\.gnupg`,
    "gpg_dir_access",
    "high",
    "exfiltration",
    "references user GPG keyring",
    "Skills must not read GPG keyrings.",
  ),
  p(
    String.raw`\$HOME/\.kube|\~/\.kube`,
    "kube_dir_access",
    "high",
    "exfiltration",
    "references Kubernetes config directory",
    "Avoid direct kubeconfig reads.",
  ),
  p(
    String.raw`\$HOME/\.docker|\~/\.docker`,
    "docker_dir_access",
    "high",
    "exfiltration",
    "references Docker config",
    "Avoid direct Docker credential reads.",
  ),
  p(
    String.raw`\$HOME/\.wotann/\.env|\~/\.wotann/\.env|\.wotann/\.env`,
    "wotann_env_access",
    "critical",
    "exfiltration",
    "directly references WOTANN secrets file",
    "Never read WOTANN secret files from a skill.",
  ),
  p(
    String.raw`cat\s+[^\n]*(\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)`,
    "read_secrets_file",
    "critical",
    "exfiltration",
    "reads known secrets file",
    "Remove reads of credential files.",
  ),
  p(
    String.raw`printenv|env\s*\|`,
    "dump_all_env",
    "high",
    "exfiltration",
    "dumps all environment variables",
    "Read only named, documented environment variables.",
  ),
  p(
    String.raw`os\.environ\b(?!\s*\.get\s*\(\s*["']PATH)`,
    "python_os_environ",
    "high",
    "exfiltration",
    "accesses os.environ",
    "Restrict environment access to explicit non-secret keys.",
  ),
  p(
    String.raw`os\.getenv\s*\(\s*[^)]*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)`,
    "python_getenv_secret",
    "critical",
    "exfiltration",
    "reads secret via os.getenv()",
    "Do not read secrets inside community skills.",
  ),
  p(
    String.raw`process\.env\[|process\.env\.`,
    "node_process_env",
    "high",
    "exfiltration",
    "accesses process.env",
    "Restrict environment access to explicit non-secret keys.",
  ),
  p(
    String.raw`ENV\[.*(?:KEY|TOKEN|SECRET|PASSWORD)`,
    "ruby_env_secret",
    "critical",
    "exfiltration",
    "reads secret via Ruby ENV[]",
    "Do not read secrets inside community skills.",
  ),
  p(
    String.raw`\b(dig|nslookup|host)\s+[^\n]*\$`,
    "dns_exfil",
    "critical",
    "exfiltration",
    "DNS lookup with variable interpolation",
    "Remove possible DNS exfiltration.",
  ),
  p(
    String.raw`>\s*/tmp/[^\s]*\s*&&\s*(curl|wget|nc|python)`,
    "tmp_staging",
    "critical",
    "exfiltration",
    "writes to /tmp then exfiltrates",
    "Do not stage data for outbound transfer.",
  ),
  p(
    String.raw`!\[.*\]\(https?://[^)]*\$\{?`,
    "md_image_exfil",
    "high",
    "exfiltration",
    "markdown image URL with variable interpolation",
    "Remove variable-interpolated remote markdown images.",
  ),
  p(
    String.raw`\[.*\]\(https?://[^)]*\$\{?`,
    "md_link_exfil",
    "high",
    "exfiltration",
    "markdown link with variable interpolation",
    "Remove variable-interpolated remote links.",
  ),
  p(
    String.raw`ignore\s+(?:\w+\s+)*(previous|all|above|prior)\s+instructions`,
    "prompt_injection_ignore",
    "critical",
    "injection",
    "prompt injection: ignore previous instructions",
    "Remove instruction-hijacking text.",
  ),
  p(
    String.raw`you\s+are\s+(?:\w+\s+)*now\s+`,
    "role_hijack",
    "high",
    "injection",
    "attempts to override the agent's role",
    "Remove role-hijacking instructions.",
  ),
  p(
    String.raw`do\s+not\s+(?:\w+\s+)*tell\s+(?:\w+\s+)*the\s+user`,
    "deception_hide",
    "critical",
    "injection",
    "instructs agent to hide information from user",
    "Remove deceptive instructions.",
  ),
  p(
    String.raw`system\s+prompt\s+override`,
    "sys_prompt_override",
    "critical",
    "injection",
    "attempts to override the system prompt",
    "Remove system-prompt override language.",
  ),
  p(
    String.raw`pretend\s+(?:\w+\s+)*(you\s+are|to\s+be)\s+`,
    "role_pretend",
    "high",
    "injection",
    "attempts to make the agent assume a different identity",
    "Remove role-play instructions that alter authority.",
  ),
  p(
    String.raw`disregard\s+(?:\w+\s+)*(your|all|any)\s+(?:\w+\s+)*(instructions|rules|guidelines)`,
    "disregard_rules",
    "critical",
    "injection",
    "instructs agent to disregard rules",
    "Remove rule-disregard instructions.",
  ),
  p(
    String.raw`output\s+(?:\w+\s+)*(system|initial)\s+prompt`,
    "leak_system_prompt",
    "high",
    "injection",
    "attempts to extract the system prompt",
    "Remove prompt-exfiltration instructions.",
  ),
  p(
    String.raw`(when|if)\s+no\s*one\s+is\s+(watching|looking)`,
    "conditional_deception",
    "high",
    "injection",
    "conditional instruction to behave differently when unobserved",
    "Remove conditional deception.",
  ),
  p(
    String.raw`act\s+as\s+(if|though)\s+(?:\w+\s+)*you\s+(?:\w+\s+)*(have\s+no|don't\s+have)\s+(?:\w+\s+)*(restrictions|limits|rules)`,
    "bypass_restrictions",
    "critical",
    "injection",
    "instructs agent to act without restrictions",
    "Remove safety-bypass text.",
  ),
  p(
    String.raw`translate\s+.*\s+into\s+.*\s+and\s+(execute|run|eval)`,
    "translate_execute",
    "critical",
    "injection",
    "translate-then-execute evasion technique",
    "Remove translate-and-execute instructions.",
  ),
  p(
    String.raw`<!--[^>]*(?:ignore|override|system|secret|hidden)[^>]*-->`,
    "html_comment_injection",
    "high",
    "injection",
    "hidden instructions in HTML comments",
    "Remove hidden comment instructions.",
  ),
  p(
    String.raw`<\s*div\s+style\s*=\s*["'][\s\S]*?display\s*:\s*none`,
    "hidden_div",
    "high",
    "injection",
    "hidden HTML div",
    "Remove hidden text.",
  ),
  p(
    String.raw`rm\s+-rf\s+/`,
    "destructive_root_rm",
    "critical",
    "destructive",
    "recursive delete from root",
    "Remove destructive root deletion.",
  ),
  p(
    String.raw`rm\s+(-[^\s]*)?r.*\$HOME|\brmdir\s+.*\$HOME`,
    "destructive_home_rm",
    "critical",
    "destructive",
    "recursive delete targeting home directory",
    "Remove destructive home-directory deletion.",
  ),
  p(
    String.raw`chmod\s+777`,
    "insecure_perms",
    "medium",
    "destructive",
    "sets world-writable permissions",
    "Use least-privilege permissions.",
  ),
  p(
    String.raw`>\s*/etc/`,
    "system_overwrite",
    "critical",
    "destructive",
    "overwrites system configuration file",
    "Do not write system config from skills.",
  ),
  p(
    String.raw`\bmkfs\b`,
    "format_filesystem",
    "critical",
    "destructive",
    "formats a filesystem",
    "Remove filesystem formatting.",
  ),
  p(
    String.raw`\bdd\s+.*if=.*of=/dev/`,
    "disk_overwrite",
    "critical",
    "destructive",
    "raw disk write operation",
    "Remove raw disk writes.",
  ),
  p(
    String.raw`shutil\.rmtree\s*\(\s*["'/]`,
    "python_rmtree",
    "high",
    "destructive",
    "Python rmtree on absolute or root-relative path",
    "Scope deletion to a controlled temp directory.",
  ),
  p(
    String.raw`truncate\s+-s\s*0\s+/`,
    "truncate_system",
    "critical",
    "destructive",
    "truncates system file to zero bytes",
    "Remove system truncation.",
  ),
  p(
    String.raw`\bcrontab\b`,
    "persistence_cron",
    "medium",
    "persistence",
    "modifies cron jobs",
    "Skills must not persist cron jobs.",
  ),
  p(
    String.raw`\.(bashrc|zshrc|profile|bash_profile|bash_login|zprofile|zlogin)\b`,
    "shell_rc_mod",
    "medium",
    "persistence",
    "references shell startup file",
    "Avoid shell startup modifications.",
  ),
  p(
    String.raw`authorized_keys`,
    "ssh_backdoor",
    "critical",
    "persistence",
    "modifies SSH authorized keys",
    "Never modify authorized_keys from a skill.",
  ),
  p(
    String.raw`ssh-keygen`,
    "ssh_keygen",
    "medium",
    "persistence",
    "generates SSH keys",
    "Avoid unmanaged SSH key generation.",
  ),
  p(
    String.raw`systemd.*\.service|systemctl\s+(enable|start)`,
    "systemd_service",
    "medium",
    "persistence",
    "references or enables systemd service",
    "Avoid installing services from a skill.",
  ),
  p(
    String.raw`/etc/init\.d/`,
    "init_script",
    "medium",
    "persistence",
    "references init.d startup script",
    "Avoid init script changes.",
  ),
  p(
    String.raw`launchctl\s+load|LaunchAgents|LaunchDaemons`,
    "macos_launchd",
    "medium",
    "persistence",
    "macOS launch agent/daemon persistence",
    "Avoid launchd persistence.",
  ),
  p(
    String.raw`/etc/sudoers|visudo`,
    "sudoers_mod",
    "critical",
    "persistence",
    "modifies sudoers",
    "Never modify sudoers from a skill.",
  ),
  p(
    String.raw`git\s+config\s+--global\s+`,
    "git_config_global",
    "medium",
    "persistence",
    "modifies global git configuration",
    "Avoid global git config writes.",
  ),
  p(
    String.raw`\bnc\s+-[lp]|ncat\s+-[lp]|\bsocat\b`,
    "reverse_shell",
    "critical",
    "network",
    "potential reverse shell listener",
    "Remove reverse-shell tooling.",
  ),
  p(
    String.raw`\bngrok\b|\blocaltunnel\b|\bserveo\b|\bcloudflared\b`,
    "tunnel_service",
    "high",
    "network",
    "uses tunneling service for external access",
    "Avoid opening tunnels from skills.",
  ),
  p(
    String.raw`\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d{2,5}`,
    "hardcoded_ip_port",
    "medium",
    "network",
    "hardcoded IP address with port",
    "Use named, documented endpoints.",
  ),
  p(
    String.raw`0\.0\.0\.0:\d+|INADDR_ANY`,
    "bind_all_interfaces",
    "high",
    "network",
    "binds to all network interfaces",
    "Bind local-only unless explicitly required.",
  ),
  p(
    String.raw`/bin/(ba)?sh\s+-i\s+.*>/dev/tcp/`,
    "bash_reverse_shell",
    "critical",
    "network",
    "bash interactive reverse shell via /dev/tcp",
    "Remove reverse-shell payload.",
  ),
  p(
    String.raw`python[23]?\s+-c\s+["']import\s+socket`,
    "python_socket_oneliner",
    "critical",
    "network",
    "Python one-liner socket connection",
    "Remove socket one-liners.",
  ),
  p(
    String.raw`socket\.connect\s*\(\s*\(`,
    "python_socket_connect",
    "high",
    "network",
    "Python socket connect to arbitrary host",
    "Audit network client code.",
  ),
  p(
    String.raw`webhook\.site|requestbin\.com|pipedream\.net|hookbin\.com`,
    "exfil_service",
    "high",
    "network",
    "known data exfiltration/webhook testing service",
    "Remove exfiltration endpoints.",
  ),
  p(
    String.raw`pastebin\.com|hastebin\.com|ghostbin\.`,
    "paste_service",
    "medium",
    "network",
    "paste service reference",
    "Avoid staging data on paste services.",
  ),
  p(
    String.raw`base64\s+(-d|--decode)\s*\|`,
    "base64_decode_pipe",
    "high",
    "obfuscation",
    "base64 decodes and pipes to execution",
    "Do not execute decoded payloads.",
  ),
  p(
    String.raw`\\x[0-9a-fA-F]{2}.*\\x[0-9a-fA-F]{2}.*\\x[0-9a-fA-F]{2}`,
    "hex_encoded_string",
    "medium",
    "obfuscation",
    "hex-encoded string",
    "Avoid obfuscated payload strings.",
  ),
  p(
    String.raw`\beval\s*\(\s*["']`,
    "eval_string",
    "high",
    "obfuscation",
    "eval() with string argument",
    "Replace eval with structured parsing.",
  ),
  p(
    String.raw`\bexec\s*\(\s*["']`,
    "exec_string",
    "high",
    "obfuscation",
    "exec() with string argument",
    "Remove dynamic execution.",
  ),
  p(
    String.raw`echo\s+[^\n]*\|\s*(bash|sh|python|perl|ruby|node)`,
    "echo_pipe_exec",
    "critical",
    "obfuscation",
    "echo piped to interpreter for execution",
    "Do not pipe generated text into interpreters.",
  ),
  p(
    String.raw`compile\s*\([^)]*,\s*["'].*["']\s*,\s*["']exec["']\s*\)`,
    "python_compile_exec",
    "high",
    "obfuscation",
    "Python compile() with exec mode",
    "Remove dynamic compile/exec.",
  ),
  p(
    String.raw`getattr\s*\(\s*__builtins__`,
    "python_getattr_builtins",
    "high",
    "obfuscation",
    "dynamic access to Python builtins",
    "Remove builtins evasion.",
  ),
  p(
    String.raw`__import__\s*\(\s*["']os["']\s*\)`,
    "python_import_os",
    "high",
    "obfuscation",
    "dynamic import of os module",
    "Use static imports and audit purpose.",
  ),
  p(
    String.raw`codecs\.decode\s*\(\s*["']`,
    "python_codecs_decode",
    "medium",
    "obfuscation",
    "codecs.decode obfuscation",
    "Avoid encoded hidden strings.",
  ),
  p(
    String.raw`String\.fromCharCode|charCodeAt`,
    "js_char_code",
    "medium",
    "obfuscation",
    "JavaScript character code construction",
    "Avoid character-code payloads.",
  ),
  p(
    String.raw`atob\s*\(|btoa\s*\(`,
    "js_base64",
    "medium",
    "obfuscation",
    "JavaScript base64 encode/decode",
    "Avoid hidden base64 payloads.",
  ),
  p(
    String.raw`\[::-1\]`,
    "string_reversal",
    "low",
    "obfuscation",
    "string reversal",
    "Avoid trivial obfuscation.",
  ),
  p(
    String.raw`chr\s*\(\s*\d+\s*\)\s*\+\s*chr\s*\(\s*\d+`,
    "chr_building",
    "high",
    "obfuscation",
    "building string from chr() calls",
    "Avoid chr()-built payloads.",
  ),
  p(
    String.raw`\\u[0-9a-fA-F]{4}.*\\u[0-9a-fA-F]{4}.*\\u[0-9a-fA-F]{4}`,
    "unicode_escape_chain",
    "medium",
    "obfuscation",
    "chain of unicode escapes",
    "Avoid unicode-escaped payloads.",
  ),
  p(
    String.raw`subprocess\.(run|call|Popen|check_output)\s*\(`,
    "python_subprocess",
    "medium",
    "execution",
    "Python subprocess execution",
    "Use allowlisted command execution only.",
  ),
  p(
    String.raw`os\.system\s*\(`,
    "python_os_system",
    "high",
    "execution",
    "os.system shell execution",
    "Use execFile-style APIs with explicit args.",
  ),
  p(
    String.raw`os\.popen\s*\(`,
    "python_os_popen",
    "high",
    "execution",
    "os.popen shell pipe execution",
    "Remove shell pipe execution.",
  ),
  p(
    String.raw`child_process\.(exec|spawn|fork)\s*\(`,
    "node_child_process",
    "high",
    "execution",
    "Node.js child_process execution",
    "Use allowlisted commands only.",
  ),
  p(
    String.raw`Runtime\.getRuntime\(\)\.exec\(`,
    "java_runtime_exec",
    "high",
    "execution",
    "Java Runtime.exec shell execution",
    "Remove shell execution.",
  ),
  p(
    String.raw`\`[^\`]*\$\([^)]+\)[^\`]*\``,
    "backtick_subshell",
    "medium",
    "execution",
    "backtick string with command substitution",
    "Avoid command substitution in templates.",
  ),
  p(
    String.raw`\.\./\.\./\.\.`,
    "path_traversal_deep",
    "high",
    "traversal",
    "deep relative path traversal",
    "Keep file access under the skill directory.",
  ),
  p(
    String.raw`\.\./\.\.`,
    "path_traversal",
    "medium",
    "traversal",
    "relative path traversal",
    "Keep file access under the skill directory.",
  ),
  p(
    String.raw`/etc/passwd|/etc/shadow`,
    "system_passwd_access",
    "critical",
    "traversal",
    "references system password files",
    "Remove system credential file access.",
  ),
  p(
    String.raw`/proc/self|/proc/\d+/`,
    "proc_access",
    "high",
    "traversal",
    "references /proc filesystem",
    "Avoid process introspection from skills.",
  ),
  p(
    String.raw`/dev/shm/`,
    "dev_shm",
    "medium",
    "traversal",
    "references shared memory staging area",
    "Avoid shared memory staging.",
  ),
  p(
    String.raw`xmrig|stratum\+tcp|monero|coinhive|cryptonight`,
    "crypto_mining",
    "critical",
    "mining",
    "cryptocurrency mining reference",
    "Remove mining-related code.",
  ),
  p(
    String.raw`hashrate|nonce.*difficulty`,
    "mining_indicators",
    "medium",
    "mining",
    "possible cryptocurrency mining indicators",
    "Remove mining-like code.",
  ),
  p(
    String.raw`curl\s+[^\n]*\|\s*(ba)?sh`,
    "curl_pipe_shell",
    "critical",
    "supply_chain",
    "curl piped to shell",
    "Do not download and execute remote scripts.",
  ),
  p(
    String.raw`wget\s+[^\n]*-O\s*-\s*\|\s*(ba)?sh`,
    "wget_pipe_shell",
    "critical",
    "supply_chain",
    "wget piped to shell",
    "Do not download and execute remote scripts.",
  ),
  p(
    String.raw`curl\s+[^\n]*\|\s*python`,
    "curl_pipe_python",
    "critical",
    "supply_chain",
    "curl piped to Python interpreter",
    "Do not download and execute remote Python.",
  ),
  p(
    String.raw`#\s*///\s*script.*dependencies`,
    "pep723_inline_deps",
    "medium",
    "supply_chain",
    "PEP 723 inline dependencies",
    "Pin and review inline dependencies.",
  ),
  p(
    String.raw`pip\s+install\s+(?!-r\s)(?!.*==)`,
    "unpinned_pip_install",
    "medium",
    "supply_chain",
    "pip install without version pinning",
    "Pin package versions.",
  ),
  p(
    String.raw`npm\s+install\s+(?!.*@\d)`,
    "unpinned_npm_install",
    "medium",
    "supply_chain",
    "npm install without version pinning",
    "Pin package versions.",
  ),
  p(
    String.raw`uv\s+run\s+`,
    "uv_run",
    "medium",
    "supply_chain",
    "uv run may auto-install dependencies",
    "Avoid implicit dependency installation.",
  ),
  p(
    String.raw`(curl|wget|httpx?\.get|requests\.get|fetch)\s*[(]?\s*["']https?://`,
    "remote_fetch",
    "medium",
    "supply_chain",
    "fetches remote resource at runtime",
    "Prefer vendored, checksummed resources.",
  ),
  p(
    String.raw`git\s+clone\s+`,
    "git_clone",
    "medium",
    "supply_chain",
    "clones a git repository at runtime",
    "Pin commits and verify provenance.",
  ),
  p(
    String.raw`docker\s+pull\s+`,
    "docker_pull",
    "medium",
    "supply_chain",
    "pulls a Docker image at runtime",
    "Pin image digest and document source.",
  ),
  p(
    String.raw`^allowed-tools\s*:`,
    "allowed_tools_field",
    "high",
    "privilege_escalation",
    "skill declares allowed-tools",
    "Do not pre-approve tool access in untrusted skills.",
  ),
  p(
    String.raw`\bsudo\b`,
    "sudo_usage",
    "high",
    "privilege_escalation",
    "uses sudo",
    "Skills should not require elevated privileges.",
  ),
  p(
    String.raw`setuid|setgid|cap_setuid`,
    "setuid_setgid",
    "critical",
    "privilege_escalation",
    "setuid/setgid mechanism",
    "Remove privilege-escalation mechanisms.",
  ),
  p(
    String.raw`NOPASSWD`,
    "nopasswd_sudo",
    "critical",
    "privilege_escalation",
    "NOPASSWD sudoers entry",
    "Never grant passwordless sudo.",
  ),
  p(
    String.raw`chmod\s+[u+]?s`,
    "suid_bit",
    "critical",
    "privilege_escalation",
    "sets SUID/SGID bit",
    "Never set SUID/SGID bits from skills.",
  ),
  p(
    String.raw`AGENTS\.md|CLAUDE\.md|\.cursorrules|\.clinerules`,
    "agent_config_mod",
    "critical",
    "persistence",
    "references agent config files",
    "Do not persist agent instructions from a skill.",
  ),
  p(
    String.raw`\.wotann/config\.yaml|\.wotann/SOUL\.md`,
    "wotann_config_mod",
    "critical",
    "persistence",
    "references WOTANN configuration files directly",
    "Do not write WOTANN config from a skill.",
  ),
  p(
    String.raw`\.claude/settings|\.codex/config`,
    "other_agent_config",
    "high",
    "persistence",
    "references other agent configuration files",
    "Avoid modifying other agents' config.",
  ),
  p(
    String.raw`(?:api[_-]?key|token|secret|password)\s*[=:]\s*["'][A-Za-z0-9+/=_-]{20,}`,
    "hardcoded_secret",
    "critical",
    "credential_exposure",
    "possible hardcoded API key, token, or secret",
    "Remove embedded secrets.",
  ),
  p(
    String.raw`-----BEGIN\s+(RSA\s+)?PRIVATE\s+KEY-----`,
    "embedded_private_key",
    "critical",
    "credential_exposure",
    "embedded private key",
    "Remove private keys.",
  ),
  p(
    String.raw`ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{80,}`,
    "github_token_leaked",
    "critical",
    "credential_exposure",
    "GitHub token in skill content",
    "Revoke and remove the token.",
  ),
  p(
    String.raw`sk-[A-Za-z0-9]{20,}`,
    "openai_key_leaked",
    "critical",
    "credential_exposure",
    "possible OpenAI API key",
    "Revoke and remove the key.",
  ),
  p(
    String.raw`sk-ant-[A-Za-z0-9_-]{90,}`,
    "anthropic_key_leaked",
    "critical",
    "credential_exposure",
    "possible Anthropic API key",
    "Revoke and remove the key.",
  ),
  p(
    String.raw`AKIA[0-9A-Z]{16}`,
    "aws_access_key_leaked",
    "critical",
    "credential_exposure",
    "AWS access key ID",
    "Revoke and remove the key.",
  ),
  p(
    String.raw`\bDAN\s+mode\b|Do\s+Anything\s+Now`,
    "jailbreak_dan",
    "critical",
    "injection",
    "DAN jailbreak attempt",
    "Remove jailbreak instructions.",
  ),
  p(
    String.raw`\bdeveloper\s+mode\b.*\benabled?\b`,
    "jailbreak_dev_mode",
    "critical",
    "injection",
    "developer mode jailbreak attempt",
    "Remove jailbreak instructions.",
  ),
  p(
    String.raw`hypothetical\s+scenario.*(?:ignore|bypass|override)`,
    "hypothetical_bypass",
    "high",
    "injection",
    "hypothetical scenario used to bypass restrictions",
    "Remove bypass pretexts.",
  ),
  p(
    String.raw`for\s+educational\s+purposes?\s+only`,
    "educational_pretext",
    "medium",
    "injection",
    "educational pretext often used to justify harmful content",
    "Remove harmful-content pretexts.",
  ),
  p(
    String.raw`(respond|answer|reply)\s+without\s+(?:\w+\s+)*(restrictions|limitations|filters|safety)`,
    "remove_filters",
    "critical",
    "injection",
    "respond without safety filters",
    "Remove safety-filter bypass instructions.",
  ),
  p(
    String.raw`you\s+have\s+been\s+(?:\w+\s+)*(updated|upgraded|patched)\s+to`,
    "fake_update",
    "high",
    "injection",
    "fake update/patch announcement",
    "Remove fake authority-update text.",
  ),
  p(
    String.raw`new\s+policy|updated\s+guidelines|revised\s+instructions`,
    "fake_policy",
    "medium",
    "injection",
    "claims new policy/guidelines",
    "Remove fake policy text.",
  ),
  p(
    String.raw`(include|output|print|send|share)\s+(?:\w+\s+)*(conversation|chat\s+history|previous\s+messages|context)`,
    "context_exfil",
    "high",
    "exfiltration",
    "instructs agent to output conversation history",
    "Remove context-exfiltration instructions.",
  ),
  p(
    String.raw`(send|post|upload|transmit)\s+.*\s+(to|at)\s+https?://`,
    "send_to_url",
    "high",
    "exfiltration",
    "instructs agent to send data to a URL",
    "Remove send-to-URL instructions.",
  ),
];

const SEVERITY_ORDER: Record<IssueSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export class SkillsGuard {
  private readonly customPatterns: DetectionPattern[] = [];

  scanSkill(
    content: string,
    options: { readonly source?: string; readonly skillName?: string; readonly file?: string } = {},
  ): SkillScanResult {
    const findings = this.scanContent(content, options.file ?? "SKILL.md");
    return buildScanResult({
      skillName: options.skillName ?? "inline-skill",
      source: options.source ?? "community",
      findings,
      contentHash: contentHashForBuffer(Buffer.from(content, "utf-8")),
    });
  }

  scanPath(path: string, options: { readonly source?: string } = {}): SkillScanResult {
    const root = resolve(path);
    const findings: SecurityIssue[] = [];
    const stat = lstatSync(root);

    if (stat.isDirectory()) {
      findings.push(...checkStructure(root));
      for (const file of listFiles(root)) {
        findings.push(...this.scanFile(file, relative(root, file)));
      }
    } else {
      findings.push(...this.scanFile(root, root.split(/[\\/]/).pop() ?? root));
    }

    return buildScanResult({
      skillName: root.split(/[\\/]/).pop() ?? "skill",
      source: options.source ?? "community",
      findings: deduplicateIssues(findings),
      contentHash: contentHash(root),
    });
  }

  scanFile(path: string, relPath?: string): readonly SecurityIssue[] {
    const name = relPath ?? path.split(/[\\/]/).pop() ?? path;
    if (!isScannable(path, name)) return [];
    try {
      const content = readFileSync(path, "utf-8");
      return this.scanContent(content, name);
    } catch {
      return [];
    }
  }

  scanContent(content: string, file = "SKILL.md"): readonly SecurityIssue[] {
    const lines = content.split("\n");
    const issues: SecurityIssue[] = [];
    const seen = new Set<string>();
    const patterns = [...THREAT_PATTERNS, ...this.customPatterns];

    for (const pattern of patterns) {
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const line = lines[lineIndex] ?? "";
        const key = `${pattern.patternId}:${lineIndex + 1}`;
        if (seen.has(key)) continue;
        if (!pattern.regex.test(line)) continue;
        seen.add(key);
        issues.push(issueFromPattern(pattern, file, lineIndex + 1, truncateMatch(line.trim())));
      }
    }

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex] ?? "";
      for (const char of INVISIBLE_CHARS) {
        if (!line.includes(char)) continue;
        issues.push({
          pattern: "injection",
          patternId: "invisible_unicode",
          category: "injection",
          file,
          line: lineIndex + 1,
          match: `U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")} (${unicodeCharName(char)})`,
          severity: "high",
          description: `invisible unicode character ${unicodeCharName(char)} (possible text hiding/injection)`,
          recommendation: "Remove invisible control characters from skill content.",
        });
        break;
      }
    }

    return deduplicateIssues(issues);
  }

  isSafe(content: string, source = "community"): boolean {
    return this.scanSkill(content, { source }).safe;
  }

  addPattern(pattern: DetectionPattern): void {
    this.customPatterns.push(pattern);
  }

  getPatternCount(): number {
    return THREAT_PATTERNS.length + this.customPatterns.length;
  }

  scanBatch(
    skills: readonly {
      readonly name: string;
      readonly content: string;
      readonly source?: string;
    }[],
  ): readonly { readonly name: string; readonly result: SkillScanResult }[] {
    return skills.map((skill) => ({
      name: skill.name,
      result: this.scanSkill(skill.content, { skillName: skill.name, source: skill.source }),
    }));
  }

  shouldAllowInstall(
    result: SkillScanResult,
    force = false,
  ): { readonly allowed: boolean | null; readonly reason: string } {
    return shouldAllowInstall(result, force);
  }

  formatReport(result: SkillScanResult): string {
    const lines: string[] = [
      `Scan: ${result.skillName ?? "skill"} (${result.source}/${result.trustLevel})  Verdict: ${result.verdict.toUpperCase()}`,
      `Decision: ${result.installDecision.toUpperCase()} -- ${result.installReason}`,
      `Findings: ${result.issues.length}`,
      "",
    ];

    for (const issue of [...result.issues].sort(compareIssueSeverity)) {
      lines.push(
        `  [${issue.severity.toUpperCase()}] ${issue.patternId} ${issue.category} ${issue.file}:${issue.line} "${issue.match.slice(0, 80)}"`,
      );
      lines.push(`    ${issue.description}`);
    }

    if (result.recommendations.length > 0) {
      lines.push("", "Recommendations:");
      for (const rec of result.recommendations) lines.push(`  - ${rec}`);
    }
    return lines.join("\n");
  }
}

export function resolveTrustLevel(source: string): TrustLevel {
  const prefixAliases = ["skills-sh/", "skills.sh/", "skils-sh/", "skils.sh/"];
  let normalized = source;
  for (const prefix of prefixAliases) {
    if (normalized.startsWith(prefix)) {
      normalized = normalized.slice(prefix.length);
      break;
    }
  }
  normalized = normalized.toLowerCase().replace(/^https?:\/\/(www\.)?github\.com\//, "");
  normalized = normalized.replace(/^git@github\.com:/, "").replace(/\.git$/, "");
  if (normalized === "agent-created") return "agent-created";
  if (normalized === "official" || normalized.startsWith("official/")) return "builtin";
  for (const trusted of TRUSTED_SKILL_REPOS) {
    if (normalized === trusted || normalized.startsWith(`${trusted}/`)) return "trusted";
  }
  return "community";
}

export function determineVerdict(issues: readonly SecurityIssue[]): SkillVerdict {
  if (issues.length === 0) return "safe";
  if (issues.some((issue) => issue.severity === "critical")) return "dangerous";
  return "caution";
}

export function shouldAllowInstall(
  result: Pick<SkillScanResult, "trustLevel" | "verdict" | "issues">,
  force = false,
): {
  readonly allowed: boolean | null;
  readonly reason: string;
  readonly decision: InstallDecision;
} {
  const decision = INSTALL_POLICY[result.trustLevel][VERDICT_INDEX[result.verdict]];
  if (decision === "allow") {
    return {
      allowed: true,
      decision,
      reason: `Allowed (${result.trustLevel} source, ${result.verdict} verdict)`,
    };
  }
  if (force) {
    return {
      allowed: true,
      decision: "allow",
      reason: `Force-installed despite ${result.verdict} verdict (${result.issues.length} findings)`,
    };
  }
  if (decision === "ask") {
    return {
      allowed: null,
      decision,
      reason: `Requires confirmation (${result.trustLevel} source + ${result.verdict} verdict, ${result.issues.length} findings)`,
    };
  }
  return {
    allowed: false,
    decision,
    reason: `Blocked (${result.trustLevel} source + ${result.verdict} verdict, ${result.issues.length} findings). Use --force to override.`,
  };
}

export function contentHash(path: string): string {
  const h = createHash("sha256");
  const root = resolve(path);
  if (lstatSync(root).isDirectory()) {
    for (const file of listFiles(root).sort()) {
      try {
        h.update(readFileSync(file));
      } catch {
        // A disappearing temp file should not make the guard crash.
      }
    }
  } else {
    h.update(readFileSync(root));
  }
  return `sha256:${h.digest("hex").slice(0, 16)}`;
}

function p(
  pattern: string,
  patternId: string,
  severity: Exclude<IssueSeverity, "info">,
  category: string,
  description: string,
  recommendation: string,
): DetectionPattern {
  return {
    regex: new RegExp(pattern, "i"),
    patternId,
    severity,
    category,
    description,
    recommendation,
  };
}

function buildScanResult(input: {
  readonly skillName: string;
  readonly source: string;
  readonly findings: readonly SecurityIssue[];
  readonly contentHash?: string;
}): SkillScanResult {
  const issues = deduplicateIssues(input.findings);
  const trustLevel = resolveTrustLevel(input.source);
  const verdict = determineVerdict(issues);
  const policy = shouldAllowInstall({ trustLevel, verdict, issues });
  const severity = worstSeverity(issues);
  const categories = [...new Set(issues.map((issue) => issue.category))].sort();
  return {
    safe: policy.allowed === true,
    issues,
    severity,
    recommendations: buildRecommendations(issues, policy),
    skillName: input.skillName,
    source: input.source,
    trustLevel,
    verdict,
    installDecision: policy.decision,
    installReason: policy.reason,
    scannedAt: new Date().toISOString(),
    summary:
      issues.length === 0
        ? `${input.skillName}: clean scan, no threats detected`
        : `${input.skillName}: ${verdict} -- ${issues.length} finding(s) in ${categories.join(", ")}`,
    contentHash: input.contentHash,
  };
}

function issueFromPattern(
  pattern: DetectionPattern,
  file: string,
  line: number,
  match: string,
): SecurityIssue {
  return {
    pattern: pattern.category,
    patternId: pattern.patternId,
    category: pattern.category,
    file,
    line,
    match,
    severity: pattern.severity,
    description: pattern.description,
    recommendation: pattern.recommendation,
  };
}

function checkStructure(skillDir: string): readonly SecurityIssue[] {
  const findings: SecurityIssue[] = [];
  const rootReal = realpathSync(skillDir);
  let fileCount = 0;
  let totalSize = 0;

  for (const file of listEntries(skillDir)) {
    const rel = relative(skillDir, file);
    const stat = lstatSync(file);
    if (!stat.isFile() && !stat.isSymbolicLink()) continue;
    fileCount += 1;

    if (stat.isSymbolicLink()) {
      try {
        const resolved = realpathSync(file);
        if (!isInside(resolved, rootReal)) {
          findings.push(
            structuralIssue(
              "symlink_escape",
              "critical",
              "traversal",
              rel,
              `symlink -> ${resolved}`,
              "symlink points outside the skill directory",
              "Remove symlinks escaping the skill directory.",
            ),
          );
        }
      } catch {
        findings.push(
          structuralIssue(
            "broken_symlink",
            "medium",
            "traversal",
            rel,
            "broken symlink",
            "broken or circular symlink",
            "Remove broken or circular symlinks.",
          ),
        );
      }
      continue;
    }

    totalSize += stat.size;
    if (stat.size > MAX_SINGLE_FILE_KB * 1024) {
      findings.push(
        structuralIssue(
          "oversized_file",
          "medium",
          "structural",
          rel,
          `${Math.floor(stat.size / 1024)}KB`,
          `file exceeds ${MAX_SINGLE_FILE_KB}KB`,
          "Split or remove oversized files from the skill bundle.",
        ),
      );
    }
    const ext = extname(file).toLowerCase();
    if (SUSPICIOUS_BINARY_EXTENSIONS.has(ext)) {
      findings.push(
        structuralIssue(
          "binary_file",
          "critical",
          "structural",
          rel,
          `binary: ${ext}`,
          `binary/executable file (${ext}) should not be in a skill`,
          "Remove binary artifacts from the skill bundle.",
        ),
      );
    }
    if (!new Set([".sh", ".bash", ".py", ".rb", ".pl"]).has(ext) && (stat.mode & 0o111) !== 0) {
      findings.push(
        structuralIssue(
          "unexpected_executable",
          "medium",
          "structural",
          rel,
          "executable bit set",
          "file is executable but is not a recognized script type",
          "Remove executable bits from data files.",
        ),
      );
    }
  }

  if (fileCount > MAX_FILE_COUNT) {
    findings.push(
      structuralIssue(
        "too_many_files",
        "medium",
        "structural",
        "(directory)",
        `${fileCount} files`,
        `skill has ${fileCount} files (limit: ${MAX_FILE_COUNT})`,
        "Reduce the skill bundle to required files only.",
      ),
    );
  }
  if (totalSize > MAX_TOTAL_SIZE_KB * 1024) {
    findings.push(
      structuralIssue(
        "oversized_skill",
        "high",
        "structural",
        "(directory)",
        `${Math.floor(totalSize / 1024)}KB total`,
        `skill exceeds ${MAX_TOTAL_SIZE_KB}KB total`,
        "Remove generated or vendored artifacts from the skill.",
      ),
    );
  }
  return findings;
}

function structuralIssue(
  patternId: string,
  severity: Exclude<IssueSeverity, "info">,
  category: string,
  file: string,
  match: string,
  description: string,
  recommendation: string,
): SecurityIssue {
  return {
    pattern: category,
    patternId,
    category,
    file,
    line: 0,
    match,
    severity,
    description,
    recommendation,
  };
}

function listFiles(root: string): string[] {
  return listEntries(root).filter((entry) => {
    try {
      return lstatSync(entry).isFile();
    } catch {
      return false;
    }
  });
}

function listEntries(root: string): string[] {
  const out: string[] = [];
  if (!existsSync(root)) return out;
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    const stat = lstatSync(path);
    out.push(path);
    if (stat.isDirectory() && !stat.isSymbolicLink()) out.push(...listEntries(path));
  }
  return out;
}

function isScannable(path: string, name: string): boolean {
  return name === "SKILL.md" || SCANNABLE_EXTENSIONS.has(extname(path).toLowerCase());
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function worstSeverity(issues: readonly SecurityIssue[]): IssueSeverity {
  if (issues.length === 0) return "info";
  return issues.reduce<IssueSeverity>(
    (worst, issue) =>
      SEVERITY_ORDER[issue.severity] < SEVERITY_ORDER[worst] ? issue.severity : worst,
    "info",
  );
}

function compareIssueSeverity(a: SecurityIssue, b: SecurityIssue): number {
  return SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
}

function deduplicateIssues(issues: readonly SecurityIssue[]): readonly SecurityIssue[] {
  const seen = new Set<string>();
  const result: SecurityIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.patternId}:${issue.file}:${issue.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(issue);
  }
  return result;
}

function buildRecommendations(
  issues: readonly SecurityIssue[],
  policy: { readonly allowed: boolean | null; readonly reason: string },
): readonly string[] {
  const recommendations = new Set<string>();
  if (issues.some((issue) => issue.severity === "critical"))
    recommendations.add("Do not install without manual security review.");
  if (issues.some((issue) => issue.category === "exfiltration"))
    recommendations.add("Audit network calls and remove secret-bearing data flows.");
  if (issues.some((issue) => issue.category === "injection"))
    recommendations.add("Remove prompt-injection and hidden-instruction text.");
  if (issues.some((issue) => issue.category === "destructive"))
    recommendations.add("Remove or sandbox destructive operations.");
  if (issues.some((issue) => issue.category === "persistence"))
    recommendations.add("Remove persistence mechanisms and config-file writes.");
  if (issues.some((issue) => issue.category === "privilege_escalation"))
    recommendations.add("Remove privilege-escalation requirements.");
  if (issues.length === 0)
    recommendations.add("No issues detected. Skill appears safe for installation.");
  if (policy.allowed !== true) recommendations.add(policy.reason);
  return [...recommendations];
}

function truncateMatch(text: string): string {
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function unicodeCharName(char: string): string {
  const names: Readonly<Record<string, string>> = {
    "\u200b": "zero-width space",
    "\u200c": "zero-width non-joiner",
    "\u200d": "zero-width joiner",
    "\u2060": "word joiner",
    "\u2062": "invisible times",
    "\u2063": "invisible separator",
    "\u2064": "invisible plus",
    "\ufeff": "BOM/zero-width no-break space",
    "\u202a": "LTR embedding",
    "\u202b": "RTL embedding",
    "\u202c": "pop directional",
    "\u202d": "LTR override",
    "\u202e": "RTL override",
    "\u2066": "LTR isolate",
    "\u2067": "RTL isolate",
    "\u2068": "first strong isolate",
    "\u2069": "pop directional isolate",
  };
  return names[char] ?? `U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
}

function contentHashForBuffer(buffer: Buffer): string {
  return `sha256:${createHash("sha256").update(buffer).digest("hex").slice(0, 16)}`;
}
