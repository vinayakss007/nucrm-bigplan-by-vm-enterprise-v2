/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */

/**
 * Which keys a PATCH actually changes (#4753).
 *
 * `contact.updated` automation conditions need to know what moved, not the
 * whole row. Values are compared by JSON so array/jsonb columns (`tags`,
 * `customFields`) compare by content instead of by reference, and a key that
 * exists only in the patch counts as changed.
 */
export function changedFieldKeys(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  return Object.keys(after).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}
