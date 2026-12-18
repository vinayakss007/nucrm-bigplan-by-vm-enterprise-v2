/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Speech-to-text adapter for call recordings (#4765).
 *
 * The recording URL is tenant data, so it is fetched through `safeFetch`
 * (SSRF guard + DNS-rebinding check). The transcription itself goes to the
 * tenant's stored OpenAI-compatible key resolved by `getProviderKey`:
 *
 *   POST {base}/v1/audio/transcriptions   (multipart, Bearer auth)
 *
 * Every failure is a typed result, never a silent empty transcript:
 * the caller can tell "no key" from "recording unreachable" from a provider
 * 5xx, and knows whether a retry can help. Transient failures (timeout,
 * network, 429, 5xx) are retried once inside this module.
 */
import { safeFetch, SsrfBlockedError } from '@/lib/security/ssrf';
import { getProviderKey } from './secrets';
import { openAIAudioTranscriptionsUrl } from './openai-url';

/** Upstream calls never run unbounded (#3046): 30 s per attempt. */
export const STT_TIMEOUT_MS = 30_000;

/** OpenAI's own upload ceiling for audio transcriptions. */
export const STT_MAX_RECORDING_BYTES = 25 * 1024 * 1024;

export type SttErrorCode =
  | 'no_provider_key'
  | 'provider_key_unavailable'
  | 'unsafe_url'
  | 'recording_fetch_failed'
  | 'recording_too_large'
  | 'provider_error'
  | 'timeout'
  | 'empty_transcript';

export interface SttFailure {
  ok: false;
  code: SttErrorCode;
  message: string;
  /** True when calling again later can succeed (timeout, 429, 5xx, network). */
  retryable: boolean;
}

export interface SttSuccess {
  ok: true;
  text: string;
  model: string;
  latencyMs: number;
}

export type SttResult = SttSuccess | SttFailure;

export interface TranscribeRecordingInput {
  tenantId: string;
  userId: string | null;
  recordingUrl: string;
  /** Total attempts for transient failures. Defaults to 2 (one retry). */
  maxAttempts?: number;
}

const EXT_BY_CONTENT_TYPE: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mp4': 'mp4',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
};

const KNOWN_AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'mp4', 'm4a', 'webm', 'ogg', 'flac', 'mpga', 'mpeg']);

function extensionFor(contentType: string, recordingUrl: string): string {
  const fromType = EXT_BY_CONTENT_TYPE[contentType.split(';')[0]!.trim().toLowerCase()];
  if (fromType) return fromType;
  try {
    const last = new URL(recordingUrl).pathname.split('.').pop()?.toLowerCase() ?? '';
    if (KNOWN_AUDIO_EXTENSIONS.has(last)) return last;
  } catch {
    // The URL is validated later by safeFetch; an unparseable one just has no extension.
  }
  return 'mp3';
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

function fetchFailure(err: unknown, target: 'recording' | 'provider'): SttFailure {
  if (err instanceof SsrfBlockedError) {
    return { ok: false, code: 'unsafe_url', message: `${target} URL blocked by SSRF guard: ${err.reason}`, retryable: false };
  }
  if (isAbort(err)) {
    return { ok: false, code: 'timeout', message: `${target} request timed out after ${STT_TIMEOUT_MS / 1000}s`, retryable: true };
  }
  const detail = err instanceof Error ? err.message : String(err);
  return {
    ok: false,
    code: 'recording_fetch_failed',
    message: `${target} request failed: ${detail.slice(0, 300)}`,
    retryable: true,
  };
}

function providerFailure(status: number, body: string): SttFailure {
  const retryable = status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
  const code: SttErrorCode = status === 401 || status === 403 ? 'no_provider_key' : 'provider_error';
  // Never echo the response body beyond a short slice: it can quote the key.
  return {
    ok: false,
    code,
    message: `transcription provider answered ${status}${body ? `: ${body.slice(0, 200)}` : ''}`,
    retryable,
  };
}

async function fetchRecording(recordingUrl: string): Promise<{ ok: true; bytes: ArrayBuffer; contentType: string } | SttFailure> {
  let res: Response;
  try {
    res = await safeFetch(recordingUrl, { signal: AbortSignal.timeout(STT_TIMEOUT_MS) });
  } catch (err) {
    return fetchFailure(err, 'recording');
  }

  if (!res.ok) {
    return {
      ok: false,
      code: 'recording_fetch_failed',
      message: `recording download answered ${res.status}`,
      retryable: res.status === 429 || res.status >= 500,
    };
  }

  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > STT_MAX_RECORDING_BYTES) {
    return {
      ok: false,
      code: 'recording_too_large',
      message: `recording is ${declared} bytes, over the ${STT_MAX_RECORDING_BYTES}-byte transcription limit`,
      retryable: false,
    };
  }

  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > STT_MAX_RECORDING_BYTES) {
    return {
      ok: false,
      code: 'recording_too_large',
      message: `recording is ${bytes.byteLength} bytes, over the ${STT_MAX_RECORDING_BYTES}-byte transcription limit`,
      retryable: false,
    };
  }
  if (bytes.byteLength === 0) {
    return { ok: false, code: 'recording_fetch_failed', message: 'recording download was empty', retryable: true };
  }

  return { ok: true, bytes, contentType: res.headers.get('content-type') ?? 'audio/mpeg' };
}

async function attemptTranscription(input: TranscribeRecordingInput): Promise<SttResult> {
  let key: Awaited<ReturnType<typeof getProviderKey>>;
  try {
    key = await getProviderKey(input.tenantId, 'openai', input.userId ?? undefined);
  } catch (err) {
    return {
      ok: false,
      code: 'provider_key_unavailable',
      message: `stored provider key could not be read: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300),
      retryable: false,
    };
  }
  if (!key?.plaintext) {
    return {
      ok: false,
      code: 'no_provider_key',
      message: 'no OpenAI-compatible API key is configured for this tenant (Settings → AI providers)',
      retryable: false,
    };
  }

  const recording = await fetchRecording(input.recordingUrl);
  if (!recording.ok) return recording;

  const model = key.modelOverride?.trim() || 'whisper-1';
  const baseUrl = key.baseUrl?.trim() || 'https://api.openai.com';
  const url = openAIAudioTranscriptionsUrl(baseUrl);
  const extension = extensionFor(recording.contentType, input.recordingUrl);

  const form = new FormData();
  form.append('file', new Blob([recording.bytes], { type: recording.contentType }), `recording.${extension}`);
  form.append('model', model);
  form.append('response_format', 'json');

  let res: Response;
  try {
    res = await safeFetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key.plaintext}` },
      body: form,
      signal: AbortSignal.timeout(STT_TIMEOUT_MS),
    });
  } catch (err) {
    return fetchFailure(err, 'provider');
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    return providerFailure(res.status, body);
  }

  let payload: { text?: unknown };
  try {
    payload = (await res.json()) as { text?: unknown };
  } catch {
    return { ok: false, code: 'provider_error', message: 'transcription provider returned invalid JSON', retryable: true };
  }

  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  if (!text) {
    return { ok: false, code: 'empty_transcript', message: 'transcription provider returned an empty transcript', retryable: true };
  }

  return { ok: true, text, model, latencyMs: 0 };
}

/**
 * Transcribe one recording URL with the tenant's stored key.
 * Retries transient failures once; always resolves to a typed result.
 */
export async function transcribeRecording(input: TranscribeRecordingInput): Promise<SttResult> {
  const started = Date.now();
  const maxAttempts = Math.max(1, input.maxAttempts ?? 2);
  let last: SttFailure | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const result = await attemptTranscription(input);
    if (result.ok) return { ...result, latencyMs: Date.now() - started };
    last = result;
    if (!result.retryable) return result;
  }

  return last!;
}
