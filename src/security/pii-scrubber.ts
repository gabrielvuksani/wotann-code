/**
 * Privacy Shield PII scrubber.
 *
 * Local providers receive the original prompt. Cloud/unknown providers pass
 * through PIIRedactor before the call leaves the machine.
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
  if (isLocalInferenceProvider(provider)) {
    return {
      provider,
      localProvider: true,
      content,
      redacted: false,
      findings: [],
    };
  }

  const result = redactor.redact(content);
  return {
    provider,
    localProvider: false,
    content: result.redactedText,
    redacted: result.totalRedacted > 0,
    findings: result.findings,
  };
}

export function assertCloudPromptScrubbed(content: string, provider: string): PrivacyShieldResult {
  const result = scrubPiiForProvider(content, provider);
  if (!result.localProvider && result.findings.length > 0 && result.content === content) {
    throw new Error(`Privacy Shield failed to redact ${result.findings.length} PII finding(s)`);
  }
  return result;
}
