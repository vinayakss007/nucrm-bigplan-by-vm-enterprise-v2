/**
 * Server-side guard for the tenant-wide GDPR erasure (POST /api/tenant/compliance/gdpr {type:'delete'}).
 *
 * The erasure anonymizes every contact/lead/... in the workspace immediately and cannot be undone. Until
 * this guard, ANY admin session or admin API key could trigger it with a one-line POST, and the only
 * confirmation was a client-side dialog that a user preference ("never confirm") skips entirely.
 *
 * Rules (all must hold):
 *  1. interactive session only: an API key can never erase a workspace;
 *  2. the workspace OWNER (or a platform super-admin); when a workspace has no owner on record,
 *     a workspace admin, so the right to erasure can still be exercised;
 *  3. the request carries the typed confirmation phrase, so no click, replay or script runs it by accident.
 */
export const GDPR_ERASURE_CONFIRMATION = 'ERASE ALL PERSONAL DATA';

export type ErasureGuardInput = {
  authMethod?: 'jwt' | 'api_key' | string;
  isSuperAdmin: boolean;
  isAdmin: boolean;
  userId: string;
  ownerId: string | null | undefined;
  confirm: unknown;
};

export type ErasureDecision =
  | { ok: true }
  | { ok: false; status: 400 | 403; code: string; message: string };

export function checkErasureAllowed(i: ErasureGuardInput): ErasureDecision {
  if (i.authMethod === 'api_key') {
    return { ok: false, status: 403, code: 'ERASURE_REQUIRES_SESSION', message: 'Workspace erasure cannot be run with an API key. Sign in as the workspace owner.' };
  }
  const ownerKnown = typeof i.ownerId === 'string' && i.ownerId.length > 0;
  const permitted = i.isSuperAdmin || (ownerKnown ? i.ownerId === i.userId : i.isAdmin);
  if (!permitted) {
    return { ok: false, status: 403, code: 'ERASURE_OWNER_ONLY', message: 'Only the workspace owner can erase the workspace\'s personal data.' };
  }
  if (typeof i.confirm !== 'string' || i.confirm.trim() !== GDPR_ERASURE_CONFIRMATION) {
    return { ok: false, status: 400, code: 'ERASURE_CONFIRMATION_REQUIRED', message: `To erase, send confirm: "${GDPR_ERASURE_CONFIRMATION}".` };
  }
  return { ok: true };
}
