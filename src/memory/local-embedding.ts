import {
  env as transformersEnv,
  pipeline,
  type AllTasks,
  type DataType,
  type DeviceType,
  type Tensor,
} from "@huggingface/transformers";

import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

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

type FeatureExtractionPipeline = AllTasks["feature-extraction"];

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

const pipelineCache = new Map<string, Promise<FeatureExtractionPipeline>>();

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
    try {
      await this.load();
      return true;
    } catch {
      return false;
    }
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
    const extractor = await this.load();
    const tensor = await extractor(text, {
      pooling: this.options.pooling,
      normalize: this.options.normalize,
    });
    return flattenEmbeddingTensor(tensor);
  }

  async embedBatch(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
    if (texts.length === 0) return [];
    const emptyIndex = texts.findIndex((text) => text.trim().length === 0);
    if (emptyIndex !== -1) {
      throw new Error(`Cannot embed empty text at index ${emptyIndex}.`);
    }
    const extractor = await this.load();
    const tensor = await extractor([...texts], {
      pooling: this.options.pooling,
      normalize: this.options.normalize,
    });
    return flattenEmbeddingBatch(tensor);
  }

  private load(): Promise<FeatureExtractionPipeline> {
    configureTransformersCache(this.options);
    const key = JSON.stringify({
      model: this.options.model,
      cacheDir: this.options.cacheDir,
      localFilesOnly: this.options.localFilesOnly,
      device: this.options.device,
      dtype: this.options.dtype,
      revision: this.options.revision ?? null,
    });
    const existing = pipelineCache.get(key);
    if (existing) return existing;
    const created = pipeline("feature-extraction", this.options.model, {
      cache_dir: this.options.cacheDir,
      local_files_only: this.options.localFilesOnly,
      device: this.options.device,
      dtype: this.options.dtype,
      ...(this.options.revision ? { revision: this.options.revision } : {}),
      ...(this.options.progressCallback
        ? { progress_callback: (progress: unknown) => this.options.progressCallback?.(normalizeProgress(progress)) }
        : {}),
    });
    pipelineCache.set(key, created);
    return created;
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
  pipelineCache.clear();
}

function configureTransformersCache(options: ResolvedLocalEmbeddingOptions): void {
  transformersEnv.cacheDir = options.cacheDir;
  transformersEnv.allowLocalModels = true;
  transformersEnv.allowRemoteModels = !options.localFilesOnly;
  transformersEnv.useFSCache = true;
}

function flattenEmbeddingTensor(tensor: Tensor): readonly number[] {
  const list = tensor.tolist();
  const first = list[0];
  if (Array.isArray(first)) {
    if (Array.isArray(first[0])) {
      throw new Error("Embedding tensor was not pooled; configure pooling before embedding.");
    }
    return toNumberVector(first);
  }
  return toNumberVector(list);
}

function flattenEmbeddingBatch(tensor: Tensor): readonly (readonly number[])[] {
  const list = tensor.tolist();
  if (!Array.isArray(list)) {
    throw new Error("Embedding batch output was not an array.");
  }
  return list.map((item, index) => {
    if (!Array.isArray(item)) {
      throw new Error(`Embedding batch item ${index} was not an array.`);
    }
    if (Array.isArray(item[0])) {
      throw new Error(`Embedding batch item ${index} was not pooled.`);
    }
    return toNumberVector(item);
  });
}

function toNumberVector(values: readonly unknown[]): readonly number[] {
  const vector = values.map((value, index) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`Embedding contained a non-finite value at index ${index}.`);
    }
    return value;
  });
  if (vector.length === 0) {
    throw new Error("Embedding model returned an empty vector.");
  }
  return vector;
}

function vectorNorm(values: readonly number[]): number {
  return Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
}

function normalizeProgress(progress: unknown): LocalEmbeddingProgress {
  if (typeof progress !== "object" || progress === null) return {};
  const record = progress as Record<string, unknown>;
  return {
    ...(typeof record.status === "string" ? { status: record.status } : {}),
    ...(typeof record.file === "string" ? { file: record.file } : {}),
    ...(typeof record.name === "string" ? { name: record.name } : {}),
    ...(typeof record.loaded === "number" ? { loaded: record.loaded } : {}),
    ...(typeof record.total === "number" ? { total: record.total } : {}),
    ...(typeof record.progress === "number" ? { progress: record.progress } : {}),
  };
}
