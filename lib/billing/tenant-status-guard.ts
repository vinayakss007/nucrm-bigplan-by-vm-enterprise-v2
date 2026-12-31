/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Which `tenants.status` a payment-provider event may write.
 *
 * `suspended` is only ever set by an operator (super admin), and a deleted workspace is
 * tombstoned as `suspended` with `deleted_at`. No billing code sets either. So a billing
 * event (a Stripe renewal, a failed payment, a cancellation's downgrade, a new checkout)
 * must leave them alone: before this guard `invoice.payment_succeeded` wrote
 * `status: 'active'` unconditionally, and every monthly renewal lifted the suspension.
 * `invoice.payment_failed` wrote `past_due` over it, which the next renewal then lifted.
 *
 * `cancelled` is kept as #2303/#1463 had it in `subscription.updated`: a billing event may
 * move it to `past_due`, but must not re-activate it.
 */
export interface TenantStatusState {
  status?: string | null;
  deletedAt?: Date | string | null;
}

const OPERATOR_HELD = new Set(['suspended', 'deleted']);

/** True when billing events must never change this tenant's status. */
export function isOperatorHeld(state: TenantStatusState | null | undefined): boolean {
  if (!state) return false;
  if (state.deletedAt) return true;
  return OPERATOR_HELD.has(String(state.status ?? ''));
}

/**
 * The status a billing event may write, or `undefined` to leave `tenants.status` as it is.
 * An unknown tenant state (no row read) passes the proposal through; the caller's write
 * then reports `unknown_tenant` as before.
 */
export function billingStatusUpdate(
  state: TenantStatusState | null | undefined,
  proposed: string,
): string | undefined {
  if (isOperatorHeld(state)) return undefined;
  if (state?.status === 'cancelled' && proposed === 'active') return undefined;
  return proposed;
}
