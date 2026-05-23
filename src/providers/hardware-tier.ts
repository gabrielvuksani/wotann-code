/**
 * Hardware-tier model selection for local providers (Ollama/LM Studio).
 *
 * Service manifests can declare `compatibility.gpuBackends`; this module
 * ranks manifests against detected hardware without hardcoding a provider.
 */

import os from "node:os";

export type GpuBackend = "apple" | "amd" | "arc" | "intel" | "nvidia" | "multigpu" | "cpu";

export interface HardwareProfile {
  readonly gpuBackends: readonly GpuBackend[];
  readonly memoryGb: number;
  readonly cpuCores: number;
}

export interface HardwareAwareModel {
  readonly id: string;
  readonly provider: string;
  readonly minMemoryGb?: number;
  readonly compatibility?: {
    readonly gpuBackends?: readonly GpuBackend[];
  };
}

export interface HardwareSelection {
  readonly model: HardwareAwareModel;
  readonly score: number;
  readonly reasons: readonly string[];
}

const BACKEND_WEIGHT: Readonly<Record<GpuBackend, number>> = {
  multigpu: 100,
  nvidia: 90,
  apple: 85,
  amd: 80,
  arc: 75,
  intel: 55,
  cpu: 25,
};

export function detectHardwareProfile(): HardwareProfile {
  return {
    gpuBackends: detectGpuBackends(),
    memoryGb: Math.max(1, Math.floor(os.totalmem() / 1024 ** 3)),
    cpuCores: Math.max(1, os.cpus().length),
  };
}

export function selectBestHardwareModel(
  models: readonly HardwareAwareModel[],
  profile: HardwareProfile = detectHardwareProfile(),
): HardwareSelection | null {
  const ranked = models
    .map((model) => scoreHardwareModel(model, profile))
    .filter((selection): selection is HardwareSelection => selection !== null)
    .sort((a, b) => b.score - a.score || a.model.id.localeCompare(b.model.id));
  return ranked[0] ?? null;
}

export function scoreHardwareModel(
  model: HardwareAwareModel,
  profile: HardwareProfile,
): HardwareSelection | null {
  if (model.minMemoryGb && profile.memoryGb < model.minMemoryGb) return null;
  const supported = model.compatibility?.gpuBackends ?? ["cpu"];
  const matched = supported.filter((backend) => profile.gpuBackends.includes(backend));
  if (matched.length === 0) return null;
  const backendScore = Math.max(...matched.map((backend) => BACKEND_WEIGHT[backend]));
  const memoryHeadroom = model.minMemoryGb ? Math.min(20, profile.memoryGb - model.minMemoryGb) : 0;
  const cpuBonus = Math.min(10, profile.cpuCores);
  return {
    model,
    score: backendScore + memoryHeadroom + cpuBonus,
    reasons: [
      `matched ${matched.join(", ")}`,
      `memory ${profile.memoryGb}GB${model.minMemoryGb ? ` >= ${model.minMemoryGb}GB` : ""}`,
      `${profile.cpuCores} CPU cores`,
    ],
  };
}

function detectGpuBackends(): readonly GpuBackend[] {
  if (process.platform === "darwin" && os.arch() === "arm64") return ["apple", "cpu"];
  if (process.platform === "win32") return ["nvidia", "amd", "intel", "cpu"];
  if (process.platform === "linux") return ["nvidia", "amd", "intel", "cpu"];
  return ["cpu"];
}
