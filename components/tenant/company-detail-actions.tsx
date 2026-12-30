/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { fetchJsonOrThrow, expectedVersion } from '@/lib/fetch-json';
import { showSaveError } from '@/components/shared/record-conflict-toast';

export interface EditableCompany {
  id: string;
  name: string;
  industry?: string | null;
  size?: string | null;
  website?: string | null;
  phone?: string | null;
  address?: string | null;
  notes?: string | null;
  /** Optimistic-lock token sent back on save (H3 audit). */
  updated_at?: string | null;
}

const inp = 'w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40';
const lbl = 'text-xs font-semibold text-muted-foreground block mb-1';

export default function CompanyDetailActions({
  company,
  canEdit,
  canDelete,
}: {
  company: EditableCompany;
  canEdit: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [showEdit, setShowEdit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [form, setForm] = useState({
    name: company.name ?? '',
    industry: company.industry ?? '',
    size: company.size ?? '',
    website: company.website ?? '',
    phone: company.phone ?? '',
    address: company.address ?? '',
    notes: company.notes ?? '',
  });

  const openEdit = () => {
    setForm({
      name: company.name ?? '',
      industry: company.industry ?? '',
      size: company.size ?? '',
      website: company.website ?? '',
      phone: company.phone ?? '',
      address: company.address ?? '',
      notes: company.notes ?? '',
    });
    setShowEdit(true);
  };

  const save = async () => {
    if (!form.name.trim()) {
      toast.error('Company name is required');
      return;
    }
    setSaving(true);
    try {
      await fetchJsonOrThrow(`/api/tenant/companies/${company.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name.trim(),
          industry: form.industry || null,
          size: form.size || null,
          website: form.website || null,
          phone: form.phone || null,
          address: form.address || null,
          notes: form.notes || null,
          ...expectedVersion(company.updated_at),
        }),
      });
      toast.success('Company updated');
      setShowEdit(false);
      router.refresh();
    } catch (err) {
      showSaveError(err, 'Failed to update company');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    await confirmThen(`Delete "${company.name}"? It can be restored from Trash.`, async () => {
      setDeleting(true);
      try {
        await fetchJsonOrThrow(`/api/tenant/companies/${company.id}`, { method: 'DELETE' });
        toast.success('Company deleted');
        router.push('/tenant/companies');
      } catch (err) {
        toast.error(err instanceof Error && err.message ? err.message : 'Failed to delete company');
        setDeleting(false);
      }
    });
  };

  if (!canEdit && !canDelete) return null;

  return (
    <>
      <div className="flex items-center gap-2">
        {canEdit && (
          <Button variant="outline" size="sm" onClick={openEdit}>
            <Pencil className="w-4 h-4 mr-2" /> Edit
          </Button>
        )}
        {canDelete && (
          <Button variant="outline" size="sm" disabled={deleting} onClick={() => void remove()} className="text-red-600">
            <Trash2 className="w-4 h-4 mr-2" /> {deleting ? 'Deleting…' : 'Delete'}
          </Button>
        )}
      </div>

      <Dialog open={showEdit} onOpenChange={(open) => { if (!saving) setShowEdit(open); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit company</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label htmlFor="company-edit-name" className={lbl}>Name *</label>
              <input id="company-edit-name" className={inp} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="company-edit-industry" className={lbl}>Industry</label>
                <input id="company-edit-industry" className={inp} value={form.industry} onChange={(e) => setForm((f) => ({ ...f, industry: e.target.value }))} />
              </div>
              <div>
                <label htmlFor="company-edit-size" className={lbl}>Employees</label>
                <input id="company-edit-size" className={inp} value={form.size} onChange={(e) => setForm((f) => ({ ...f, size: e.target.value }))} />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="company-edit-website" className={lbl}>Website</label>
                <input id="company-edit-website" className={inp} value={form.website} onChange={(e) => setForm((f) => ({ ...f, website: e.target.value }))} />
              </div>
              <div>
                <label htmlFor="company-edit-phone" className={lbl}>Phone</label>
                <input id="company-edit-phone" className={inp} value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} />
              </div>
            </div>
            <div>
              <label htmlFor="company-edit-address" className={lbl}>Address</label>
              <input id="company-edit-address" className={inp} value={form.address} onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))} />
            </div>
            <div>
              <label htmlFor="company-edit-notes" className={lbl}>Notes</label>
              <textarea id="company-edit-notes" rows={3} className={inp} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={saving} onClick={() => setShowEdit(false)}>Cancel</Button>
            <Button size="sm" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
