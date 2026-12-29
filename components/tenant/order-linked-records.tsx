/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import Link from 'next/link';

/** Runtime audit G5: an order links back to the quote it came from and on to its invoice. */
export default function OrderLinkedRecords({ quoteId, invoiceId }: { quoteId?: string | null; invoiceId?: string | null }) {
  if (!quoteId && !invoiceId) return null;
  return (
    <div className="admin-card p-4 sm:p-6 space-y-2">
      <p className="text-xs text-muted-foreground">Linked records</p>
      {quoteId && (
        <Link href={`/tenant/quotes/${quoteId}`} className="block text-sm text-violet-600 hover:underline">View source quote</Link>
      )}
      {invoiceId && (
        <Link href={`/tenant/invoices/${invoiceId}`} className="block text-sm text-violet-600 hover:underline">View invoice</Link>
      )}
    </div>
  );
}
