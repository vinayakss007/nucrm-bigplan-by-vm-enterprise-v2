'use client';
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import toast from 'react-hot-toast';

/**
 * Assign a product template to one tenant (#4987).
 *
 * One home for the tenant picker: the template page renders it inline and the
 * list opens it for a row, instead of a second dead button.
 */
export default function TemplateAssignDialog({ templateId, open, onOpenChange }: {
  templateId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [tenantId, setTenantId] = useState('');

  const assignMutation = useMutation({
    mutationFn: async (targetTenantId: string) => {
      await fetchJsonOrThrow(`/api/superadmin/templates/${templateId}/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenant_id: targetTenantId }),
      });
    },
    onSuccess: () => {
      toast.success('Template assigned to tenant');
      setTenantId('');
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(e.message || 'Failed to assign template'),
  });

  if (!open) return null;

  const assign = () => {
    if (tenantId.trim()) assignMutation.mutate(tenantId.trim());
  };

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 flex gap-2">
      <input
        type="text"
        value={tenantId}
        onChange={(e) => setTenantId(e.target.value)}
        placeholder="Tenant ID"
        aria-label="Tenant ID to assign this template to"
        className="flex-1 px-3 py-2 rounded-lg border border-white/10 bg-white/5 text-white text-sm focus:outline-none focus:ring-1 focus:ring-violet-500"
      />
      <button
        onClick={assign}
        disabled={assignMutation.isPending}
        className="px-4 py-2 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 transition-colors disabled:opacity-50"
      >
        Assign
      </button>
    </div>
  );
}
