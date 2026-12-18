/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * The API root behind a configured base URL.
 *
 * The gateway only speaks chat completions, but provider docs hand out the
 * Responses API endpoint (`https://api.subq.ai/v1/responses`). An operator
 * pasting that URL into the base-URL field must not produce
 * `…/v1/responses/chat/completions`, so a trailing `/responses` is stripped
 * back to its API root before the known suffixes are resolved.
 */
function apiRoot(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (base.endsWith('/responses')) return base.slice(0, -'/responses'.length);
  return base;
}

/** Build an OpenAI-compatible chat URL without duplicating `/v1` or `/vN`. */
export function openAIChatCompletionsUrl(baseUrl: string): string {
  const base = apiRoot(baseUrl);
  if (base.endsWith('/chat/completions')) return base;
  if (/\/v\d+$/.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

/** Build an OpenAI-compatible audio-transcriptions URL without duplicating `/v1` or `/vN`. */
export function openAIAudioTranscriptionsUrl(baseUrl: string): string {
  const base = apiRoot(baseUrl);
  if (base.endsWith('/audio/transcriptions')) return base;
  if (base.endsWith('/chat/completions')) {
    return `${base.slice(0, -'/chat/completions'.length)}/audio/transcriptions`;
  }
  if (/\/v\d+$/.test(base)) return `${base}/audio/transcriptions`;
  return `${base}/v1/audio/transcriptions`;
}

/** Build an OpenAI-compatible models URL without duplicating `/v1` or `/vN`. */
export function openAIModelsUrl(baseUrl: string): string {
  const base = apiRoot(baseUrl);
  if (base.endsWith('/models')) return base;
  if (base.endsWith('/chat/completions')) {
    return `${base.slice(0, -'/chat/completions'.length)}/models`;
  }
  if (/\/v\d+$/.test(base)) return `${base}/models`;
  return `${base}/v1/models`;
}
