/**
 * Privacy Shield PII scrubber.
 *
 * Every provider identifier passes through PIIRedactor before dispatch.
 * Local inference identifiers are disabled elsewhere in the trust layer
 * and do not receive a privileged PII bypass here.
 */

import { PIIRedactor, type PIIRedactionResult } from "./pii-redactor.js";

export interface PrivacyShieldResult {
  readonly provider: string;
  readonly localProvider: boolean;
  readonly content: string;
  readonly redacted: boolean;
  readonly findings: PIIRedactionResult["findings"];
}

const LOCAL_PROVIDERS = new Set(["ollama", "lmstudio", "llama.cpp", "localai", "jan"]);

export function isLocalInferenceProvider(provider: string): boolean {
  return LOCAL_PROVIDERS.has(provider.trim().toLowerCase());
}

export function scrubPiiForProvider(
  content: string,
  provider: string,
  redactor = new PIIRedactor(),
): PrivacyShieldResult {
  const result = redactor.redact(content);
  return {
    provider,
    localProvider: isLocalInferenceProvider(provider),
    content: result.redactedText,
    redacted: result.totalRedacted > 0,
    findings: result.findings,
  };
}

export function assertCloudPromptScrubbed(content: string, provider: string): PrivacyShieldResult {
  const result = scrubPiiForProvider(content, provider);
  if (result.findings.length > 0 && result.content === content) {
    throw new Error(`Privacy Shield failed to redact ${result.findings.length} PII finding(s)`);
  }
  return result;
}
