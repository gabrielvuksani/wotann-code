import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

type DataType = string;
type DeviceType = string;

export const DEFAULT_LOCAL_EMBEDDING_MODEL = "Xenova/bge-small-en-v1.5";
export const DEFAULT_LOCAL_EMBEDDING_DIMENSIONS = 384;
export const DEFAULT_LOCAL_EMBEDDING_CACHE_DIR = "models/embeddings";
export const DEFAULT_LOCAL_EMBEDDING_POOLING = "mean";
export const DEFAULT_LOCAL_EMBEDDING_DEVICE: DeviceType = "cpu";

export type LocalEmbeddingPooling = "mean" | "cls" | "first_token" | "eos" | "last_token";

export interface LocalEmbeddingOptions {
  readonly model?: string;
  readonly cacheDir?: string;
  readonly localFilesOnly?: boolean;
  readonly device?: DeviceType;
  readonly dtype?: DataType | Record<string, DataType>;
  readonly pooling?: LocalEmbeddingPooling;
  readonly normalize?: boolean;
  readonly revision?: string;
  readonly progressCallback?: (progress: LocalEmbeddingProgress) => void;
}

export interface LocalEmbeddingProgress {
  readonly status?: string;
  readonly file?: string;
  readonly name?: string;
  readonly loaded?: number;
  readonly total?: number;
  readonly progress?: number;
}

export interface LocalEmbeddingMetadata {
  readonly model: string;
  readonly cacheDir: string;
  readonly localFilesOnly: boolean;
  readonly device: DeviceType;
  readonly dtype: DataType | Record<string, DataType>;
  readonly pooling: LocalEmbeddingPooling;
  readonly normalize: boolean;
  readonly dimensions: number;
}

export interface LocalEmbeddingWarmupResult extends LocalEmbeddingMetadata {
  readonly norm: number;
  readonly elapsedMs: number;
}

interface ResolvedLocalEmbeddingOptions {
  readonly model: string;
  readonly cacheDir: string;
  readonly localFilesOnly: boolean;
  readonly device: DeviceType;
  readonly dtype: DataType | Record<string, DataType>;
  readonly pooling: LocalEmbeddingPooling;
  readonly normalize: boolean;
  readonly revision?: string;
  readonly progressCallback?: (progress: LocalEmbeddingProgress) => void;
}

export function resolveLocalEmbeddingOptions(
  options: LocalEmbeddingOptions = {},
): ResolvedLocalEmbeddingOptions {
  return {
    model: options.model ?? process.env.WOTANN_LOCAL_EMBEDDING_MODEL ?? DEFAULT_LOCAL_EMBEDDING_MODEL,
    cacheDir:
      options.cacheDir ??
      process.env.WOTANN_LOCAL_EMBEDDING_CACHE_DIR ??
      resolveWotannHomeSubdir(...DEFAULT_LOCAL_EMBEDDING_CACHE_DIR.split("/")),
    localFilesOnly: options.localFilesOnly ?? process.env.WOTANN_LOCAL_EMBEDDINGS_OFFLINE === "1",
    device: options.device ?? DEFAULT_LOCAL_EMBEDDING_DEVICE,
    dtype: options.dtype ?? "q8",
    pooling: options.pooling ?? DEFAULT_LOCAL_EMBEDDING_POOLING,
    normalize: options.normalize ?? true,
    ...(options.revision ? { revision: options.revision } : {}),
    ...(options.progressCallback ? { progressCallback: options.progressCallback } : {}),
  };
}

export function createLocalEmbeddingMetadata(
  options: LocalEmbeddingOptions = {},
): LocalEmbeddingMetadata {
  const resolved = resolveLocalEmbeddingOptions(options);
  return {
    model: resolved.model,
    cacheDir: resolved.cacheDir,
    localFilesOnly: resolved.localFilesOnly,
    device: resolved.device,
    dtype: resolved.dtype,
    pooling: resolved.pooling,
    normalize: resolved.normalize,
    dimensions: DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  };
}

export class LocalEmbeddingModel {
  private readonly options: ResolvedLocalEmbeddingOptions;

  constructor(options: LocalEmbeddingOptions = {}) {
    this.options = resolveLocalEmbeddingOptions(options);
  }

  metadata(): LocalEmbeddingMetadata {
    return createLocalEmbeddingMetadata(this.options);
  }

  async ready(): Promise<boolean> {
    return false;
  }

  async warmup(text = "WOTANN local embeddings are available offline."): Promise<LocalEmbeddingWarmupResult> {
    const start = Date.now();
    const vector = await this.embed(text);
    return {
      ...this.metadata(),
      norm: vectorNorm(vector),
      elapsedMs: Date.now() - start,
    };
  }

  async embed(text: string): Promise<readonly number[]> {
    if (text.trim().length === 0) {
      throw new Error("Cannot embed empty text.");
    }
    throw new Error("Local embedding models are disabled in the WOTANN trust layer.");
  }

  async embedBatch(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
    if (texts.length === 0) return [];
    const emptyIndex = texts.findIndex((text) => text.trim().length === 0);
    if (emptyIndex !== -1) {
      throw new Error(`Cannot embed empty text at index ${emptyIndex}.`);
    }
    throw new Error("Local embedding models are disabled in the WOTANN trust layer.");
  }
}

export function createLocalEmbeddingModel(options: LocalEmbeddingOptions = {}): LocalEmbeddingModel {
  return new LocalEmbeddingModel(options);
}

export function createLocalEmbedder(
  options: LocalEmbeddingOptions = {},
): (text: string) => Promise<readonly number[]> {
  const model = createLocalEmbeddingModel(options);
  return (text: string) => model.embed(text);
}

export function clearLocalEmbeddingPipelineCache(): void {
  // Compatibility no-op until the subtraction milestone removes this module.
}

function vectorNorm(values: readonly number[]): number {
  return Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
}
