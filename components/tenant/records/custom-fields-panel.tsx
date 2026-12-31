/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * The record's custom fields (industry template fields and any the admin added
 * in Settings > Custom fields), shown and edited on the contact and deal pages.
 * Before this, no record page showed them at all: a real-estate agent could
 * define "Listing URL" but never fill it in (2026-12-31 multi-user sim).
 *
 * Reads and writes go through /api/tenant/custom-fields, which checks the
 * record's own view/edit permission and scope. Calculated fields are read-only.
 */
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Pencil, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

type Field = { label: string; type: string; options?: unknown; value: unknown; calculated?: boolean };
type ValuesResponse = { fields?: Record<string, Field> };

const inputCls = 'w-full rounded-md border border-border bg-background px-2 py-1 text-sm';

function display(f: Field): string {
  if (f.value === null || f.value === undefined || f.value === '') return '—';
  if (typeof f.value === 'boolean') return f.value ? 'Yes' : 'No';
  if (Array.isArray(f.value)) return f.value.join(', ');
  return String(f.value);
}

function optionsOf(f: Field): string[] {
  return Array.isArray(f.options) ? f.options.filter((o): o is string => typeof o === 'string' && o.trim() !== '') : [];
}

function FieldInput({ id, f, value, onChange }: { id: string; f: Field; value: unknown; onChange: (v: unknown) => void }) {
  const opts = optionsOf(f);
  const str = value === null || value === undefined ? '' : String(value);
  if (f.type === 'boolean') {
    return <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  }
  if ((f.type === 'select' || f.type === 'multiselect') && opts.length > 0) {
    return (
      <select id={id} className={inputCls} value={str} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">—</option>
        {opts.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  const type = f.type === 'number' || f.type === 'currency' ? 'number' : f.type === 'date' ? 'date' : 'text';
  return (
    <input id={id} type={type} className={inputCls} value={str}
      onChange={(e) => onChange(e.target.value === '' ? null : type === 'number' ? Number(e.target.value) : e.target.value)} />
  );
}

export default function CustomFieldsPanel({ entityType, entityId }: { entityType: 'contact' | 'deal' | 'company' | 'lead'; entityId: string }) {
  const [fields, setFields] = useState<Record<string, Field> | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ action: 'values', entityType, entityId });
      const res = await fetchJsonOrThrow<ValuesResponse>(`/api/tenant/custom-fields?${q}`);
      setFields(res.fields ?? {});
    } catch {
      setFields({}); // no permission or no fields: the panel stays out of the way
    }
  }, [entityType, entityId]);

  useEffect(() => { void load(); }, [load]);

  const entries = Object.entries(fields ?? {});
  if (entries.length === 0) return null;

  const startEdit = () => {
    setDraft(Object.fromEntries(entries.filter(([, f]) => !f.calculated).map(([k, f]) => [k, f.value])));
    setEditing(true);
  };

  const save = async () => {
    const changed = Object.fromEntries(Object.entries(draft).filter(([k, v]) => v !== (fields?.[k]?.value ?? null)));
    if (Object.keys(changed).length === 0) { setEditing(false); return; }
    setSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/custom-fields?action=set-bulk', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ entityType, entityId, fields: changed }),
      });
      toast.success('Fields saved');
      setEditing(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save fields');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-card p-5 space-y-3" data-testid="custom-fields-panel">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Fields</h2>
        {!editing && (
          <Button variant="ghost" size="sm" onClick={startEdit} aria-label="Edit fields">
            <Pencil className="w-3.5 h-3.5" />
          </Button>
        )}
      </div>
      <dl className="space-y-2 text-sm">
        {entries.map(([key, f]) => {
          const id = `cf-${entityType}-${key}`;
          return (
            <div key={key} className="flex flex-col gap-1">
              <dt><label htmlFor={id} className="text-xs text-muted-foreground">{f.label}</label></dt>
              <dd>
                {editing && !f.calculated
                  ? <FieldInput id={id} f={f} value={draft[key]} onChange={(v) => setDraft((d) => ({ ...d, [key]: v }))} />
                  : <span className="text-foreground">{display(f)}</span>}
              </dd>
            </div>
          );
        })}
      </dl>
      {editing && (
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)} disabled={saving}>Cancel</Button>
          <Button size="sm" onClick={() => void save()} disabled={saving}>
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />}Save
          </Button>
        </div>
      )}
    </div>
  );
}
