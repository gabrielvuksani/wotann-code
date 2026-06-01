/**
 * Disabled local-model auto-update compatibility surface.
 *
 * WOTANN is a BYO remote-subscription/API-key trust layer. It never
 * recommends, downloads, or runs local inference models. These exports
 * remain only so older callers fail closed during the subtraction cycle.
 */

// ── Types ──────────────────────────────────────────────

interface ModelUpdate {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly size: string;
  readonly description: string;
  readonly isNew: boolean;
  readonly discoveredAt: number;
}

// ── Main Check Function ────────────────────────────────

/**
 * Run a full update check. Called by KAIROS heartbeat.
 * Returns new models/updates discovered since last check.
 */
export async function checkForUpdates(): Promise<{
  readonly newModels: readonly ModelUpdate[];
  readonly cached: boolean;
}> {
  return { newModels: [], cached: false };
}

/**
 * Get the recommended models list for the UI.
 */
export function getRecommendedModels(): readonly string[] {
  return [];
}

/**
 * Local-model downloads are disabled.
 */
export async function pullModel(_modelName: string): Promise<{ success: boolean; error?: string }> {
  return {
    success: false,
    error: "Local model downloads are disabled in the WOTANN trust layer.",
  };
}
