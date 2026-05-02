/**
 * security-recon — curated catalog of OPEN-SOURCE security recon tools.
 *
 * Read-only metadata. WOTANN does NOT bundle, execute, or wrap any of the
 * underlying tools — the catalog only helps a user discover the existence
 * of legitimate, defender-side recon tooling.
 *
 * Strict scope:
 *   - Only tools whose primary use case is INFORMATION GATHERING /
 *     RECONNAISSANCE / DEFENSIVE-SECURITY-AUDITS.
 *   - Exploits, payload generators, RAT/C2 frameworks, and active-attack
 *     toolkits are intentionally excluded.
 *
 * License attribution stays with upstream.
 */
export type ReconCategory =
  | "subdomain-enum"
  | "username-osint"
  | "metadata"
  | "wifi-passive"
  | "knowledge"
  | "catalog";

export interface SecurityReconEntry {
  readonly id: string;
  readonly repoUrl: string;
  readonly category: ReconCategory;
  readonly novelPattern: string;
  readonly licenseSpdx: string;
}

export const SECURITY_RECON: readonly SecurityReconEntry[] = [
  {
    id: "awesome-hacking",
    repoUrl: "https://github.com/Hack-with-Github/Awesome-Hacking",
    category: "catalog",
    novelPattern: "Curated index of legitimate security learning resources",
    licenseSpdx: "CC-BY-4.0",
  },
  {
    id: "book-of-secret-knowledge",
    repoUrl: "https://github.com/trimstray/the-book-of-secret-knowledge",
    category: "knowledge",
    novelPattern: "Sysadmin / DFIR / OSINT one-page handbook",
    licenseSpdx: "CC-BY-NC-4.0",
  },
  {
    id: "hackingtool-recon-only",
    repoUrl: "https://github.com/Z4nzu/hackingtool",
    category: "knowledge",
    novelPattern: "Recon CATEGORIES indexed (we cite the recon-only sub-list)",
    licenseSpdx: "MIT",
  },
  {
    id: "maigret",
    repoUrl: "https://github.com/soxoj/maigret",
    category: "username-osint",
    novelPattern: "Username search across 3000+ sites with profile parsing",
    licenseSpdx: "MIT",
  },
  {
    id: "openscreen",
    repoUrl: "https://github.com/siddharthvaddem/openscreen",
    category: "metadata",
    novelPattern: "User-controlled screen capture for own-device recordings",
    licenseSpdx: "MIT",
  },
];

export function findReconTool(id: string): SecurityReconEntry | null {
  for (const t of SECURITY_RECON) {
    if (t.id === id) return t;
  }
  return null;
}

export function reconByCategory(category: ReconCategory): readonly SecurityReconEntry[] {
  const out: SecurityReconEntry[] = [];
  for (const t of SECURITY_RECON) {
    if (t.category === category) out.push(t);
  }
  return out;
}

export const SECURITY_RECON_COUNT: number = SECURITY_RECON.length;
