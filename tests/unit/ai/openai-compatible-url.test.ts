/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { describe, expect, it } from 'vitest';
import { openAIChatCompletionsUrl, openAIModelsUrl } from '@/lib/ai/gateway';

describe('OpenAI-compatible chat completion URLs', () => {
  it.each([
    ['https://api.example.com', 'https://api.example.com/v1/chat/completions'],
    ['https://api.example.com/', 'https://api.example.com/v1/chat/completions'],
    ['https://api.example.com/v1', 'https://api.example.com/v1/chat/completions'],
    ['https://api.example.com/v1/', 'https://api.example.com/v1/chat/completions'],
    ['https://api.example.com/v4', 'https://api.example.com/v4/chat/completions'],
    ['https://api.z.ai/api/paas/v4', 'https://api.z.ai/api/paas/v4/chat/completions'],
    ['https://api.example.com/v1/chat/completions', 'https://api.example.com/v1/chat/completions'],
    // A base URL copied from the Responses API docs still resolves to chat
    // completions, which is the only shape the gateway speaks.
    ['https://api.subq.ai/v1/responses', 'https://api.subq.ai/v1/chat/completions'],
    ['https://api.subq.ai/v1/responses/', 'https://api.subq.ai/v1/chat/completions'],
    ['https://api.example.com/responses', 'https://api.example.com/v1/chat/completions'],
  ])('%s → %s', (input, expected) => {
    expect(openAIChatCompletionsUrl(input)).toBe(expected);
  });
});

describe('OpenAI-compatible models URLs', () => {
  it.each([
    ['https://api.example.com', 'https://api.example.com/v1/models'],
    ['https://api.example.com/v1/', 'https://api.example.com/v1/models'],
    ['https://api.example.com/v4', 'https://api.example.com/v4/models'],
    ['https://api.z.ai/api/paas/v4', 'https://api.z.ai/api/paas/v4/models'],
    ['https://api.example.com/v1/models', 'https://api.example.com/v1/models'],
    ['https://api.example.com/v1/chat/completions', 'https://api.example.com/v1/models'],
    ['https://api.subq.ai/v1/responses', 'https://api.subq.ai/v1/models'],
  ])('%s → %s', (input, expected) => {
    expect(openAIModelsUrl(input)).toBe(expected);
  });
});
