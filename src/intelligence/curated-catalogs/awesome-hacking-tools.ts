/**
 * awesome-hacking-tools — RECON-FRIENDLY metadata index.
 *
 * Strict scope: this file lists ONLY tool categories that are
 * information-gathering, OSINT, or DEFENSIVE-side audits. Exploits,
 * payload generators, RAT/C2 frameworks, and post-exploitation tooling
 * are intentionally omitted.
 *
 * The list is derived from the "Awesome-Hacking" curated category index
 * (https://github.com/Hack-with-Github/Awesome-Hacking, CC-BY-4.0). We
 * cite — we do NOT vendor or wrap the underlying tools. Each entry
 * names a public CATEGORY and one or two well-known representative
 * projects (also recon-only).
 *
 * Pure metadata. No exploit code anywhere in WOTANN.
 */
export type ReconScope = "osint" | "defense" | "audit-passive";

export interface AwesomeHackingEntry {
  readonly id: string;
  readonly category: string;
  readonly scope: ReconScope;
  readonly representativeRepos: readonly string[];
  readonly notes: string;
}

export const AWESOME_HACKING_TOOLS: readonly AwesomeHackingEntry[] = [
  {
    id: "osint-username",
    category: "Username OSINT",
    scope: "osint",
    representativeRepos: ["https://github.com/soxoj/maigret"],
    notes: "Search public usernames across known sites. Read-only.",
  },
  {
    id: "osint-domain",
    category: "Domain / DNS reconnaissance",
    scope: "osint",
    representativeRepos: [
      "https://github.com/projectdiscovery/subfinder",
      "https://github.com/owasp-amass/amass",
    ],
    notes: "Passive subdomain enumeration via public CT logs.",
  },
  {
    id: "osint-metadata",
    category: "Document & image metadata",
    scope: "osint",
    representativeRepos: ["https://github.com/owasp-amass/amass"],
    notes: "EXIF / metadata extraction from publicly hosted assets.",
  },
  {
    id: "audit-tls",
    category: "TLS / certificate audit",
    scope: "audit-passive",
    representativeRepos: ["https://github.com/drwetter/testssl.sh"],
    notes: "Local TLS posture probe of YOUR OWN endpoints.",
  },
  {
    id: "audit-headers",
    category: "HTTP security-header audit",
    scope: "audit-passive",
    representativeRepos: ["https://github.com/Yelp/detect-secrets"],
    notes: "Audit response headers and JS bundles for security misconfig.",
  },
  {
    id: "defense-iocs",
    category: "IOC / threat-feed lookup",
    scope: "defense",
    representativeRepos: ["https://github.com/MISP/MISP"],
    notes: "Read-only IOC lookup against public threat feeds.",
  },
  {
    id: "defense-monitoring",
    category: "Log / SIEM monitoring",
    scope: "defense",
    representativeRepos: ["https://github.com/ossec/ossec-hids"],
    notes: "Defender-side host monitoring & log alerting.",
  },
  {
    id: "knowledge-handbook",
    category: "Sysadmin / DFIR / OSINT handbook",
    scope: "defense",
    representativeRepos: ["https://github.com/trimstray/the-book-of-secret-knowledge"],
    notes: "Curated learning index — no executables.",
  },
];

export function findAwesomeHackingEntry(id: string): AwesomeHackingEntry | null {
  for (const e of AWESOME_HACKING_TOOLS) {
    if (e.id === id) return e;
  }
  return null;
}

export function entriesByScope(scope: ReconScope): readonly AwesomeHackingEntry[] {
  const out: AwesomeHackingEntry[] = [];
  for (const e of AWESOME_HACKING_TOOLS) {
    if (e.scope === scope) out.push(e);
  }
  return out;
}

export const AWESOME_HACKING_COUNT: number = AWESOME_HACKING_TOOLS.length;
