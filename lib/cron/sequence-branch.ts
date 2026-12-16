/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Step-level A/B variants and branch targets for sequences (#4759).
 *
 * Stored on `sequence_steps.metadata`:
 *   ab_variants: [{ key, weight?, subject?, body? }]
 *   goto_step:   number   (jump here instead of currentStep + 1)
 *
 * The variant is chosen deterministically from the enrollment + step ids, so a
 * retried send sticks to the same variant and a report can recompute it.
 */
export interface AbVariant {
  key: string;
  weight?: number;
  subject?: string;
  body?: string;
}

function weightOf(variant: AbVariant): number {
  return variant.weight === undefined ? 1 : Math.max(0, variant.weight);
}

/** FNV-1a 32-bit; stable across processes, unlike Math.random or object order. */
function hash(seed: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    value ^= seed.charCodeAt(i);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value;
}

export function chooseAbVariant(variants: readonly AbVariant[], seed: string): AbVariant | null {
  if (variants.length === 0) return null;
  if (variants.length === 1) return variants[0]!;

  const total = variants.reduce((sum, variant) => sum + weightOf(variant), 0);
  if (total === 0) return variants[0]!;

  let bucket = hash(seed) % total;
  for (const variant of variants) {
    bucket -= weightOf(variant);
    if (bucket < 0) return variant;
  }
  return variants[variants.length - 1]!;
}

/** Validate `metadata.ab_variants`; malformed entries are dropped. */
export function readAbVariants(metadata: unknown): AbVariant[] {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return [];
  const raw = (metadata as Record<string, unknown>)['ab_variants'];
  if (!Array.isArray(raw)) return [];

  const variants: AbVariant[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const key = typeof record['key'] === 'string' ? record['key'].trim() : '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    variants.push({
      key,
      ...(typeof record['weight'] === 'number' ? { weight: record['weight'] } : {}),
      ...(typeof record['subject'] === 'string' ? { subject: record['subject'] } : {}),
      ...(typeof record['body'] === 'string' ? { body: record['body'] } : {}),
    });
  }
  return variants;
}

/** A positive integer branch target, or null. */
export function readGotoStep(metadata: unknown): number | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const raw = (metadata as Record<string, unknown>)['goto_step'];
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : null;
}
