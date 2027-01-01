/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import type { ContactTask } from './contact-detail-types';

// UX audit (flow ★1): moved out of contact-detail-client.tsx so the deal page
// can create a task in place too. It used to link to /tenant/tasks?deal=<id>,
// a parameter that page never read, so the user landed on the unfiltered list.

export interface TaskRelation {
  contact_id?: string | null;
  deal_id?: string | null;
}

export interface TeamMemberOption {
  user_id: string;
  full_name: string | null;
}

/** The relation ids a new task is linked to; blank ids are dropped. */
export function taskRelationFields(relation: TaskRelation): TaskRelation {
  const out: TaskRelation = {};
  if (relation.contact_id) out.contact_id = relation.contact_id;
  if (relation.deal_id) out.deal_id = relation.deal_id;
  return out;
}

const EMPTY = { title: '', priority: 'medium', due_date: '', assigned_to: '' };

// ── QuickAdd: Task inline ──────────────────────────────────────
export function QuickAddTask({ relation, teamMembers = [], onAdded, label = 'Add Task' }: {
  relation: TaskRelation;
  teamMembers?: TeamMemberOption[];
  onAdded: (task: ContactTask) => void;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true);
    try {
      const data = await fetchJsonOrThrow<{ data: ContactTask }>('/api/tenant/tasks', {
        method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ ...form, ...taskRelationFields(relation) }),
      });
      toast.success('Task created'); setOpen(false); setForm(EMPTY); onAdded(data.data);
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Failed to create task'); }
    setSaving(false);
  };
  return (
    <div>
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-violet-600 transition-colors py-1">
        <Plus className="w-3.5 h-3.5" />{label}
      </button>
      {open && (
        <form onSubmit={save} className="mt-2 p-3 rounded-xl border border-border bg-card space-y-2.5">
          <input value={form.title} onChange={e=>setForm(f=>({...f,title:e.target.value}))} required placeholder="Task title..." aria-label="Task title" className={inp} autoFocus />
          <div className="grid grid-cols-2 gap-2">
            <select value={form.priority} onChange={e=>setForm(f=>({...f,priority:e.target.value}))} aria-label="Priority" className={inp}>
              <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
            </select>
            <input type="date" value={form.due_date} onChange={e=>setForm(f=>({...f,due_date:e.target.value}))} aria-label="Due date" className={inp} />
          </div>
          {teamMembers.length > 0 && (
            <select value={form.assigned_to} onChange={e=>setForm(f=>({...f,assigned_to:e.target.value}))} aria-label="Assign to" className={inp}>
              <option value="">Assign to...</option>
              {teamMembers.map((m) => <option key={m.user_id} value={m.user_id}>{m.full_name}</option>)}
            </select>
          )}
          <div className="flex gap-2">
            <button type="submit" disabled={saving} className="flex-1 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-50 transition-colors">{saving?'Saving...':'Create Task'}</button>
            <button type="button" onClick={() => setOpen(false)} className="px-3 py-1.5 rounded-lg border border-border hover:bg-accent text-xs transition-colors">Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
