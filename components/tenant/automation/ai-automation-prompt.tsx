/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

/**
 * "Describe it" row for the automation create form (#AI builder).
 *
 * The AI fills the same form state a human would; nothing is saved here. The
 * plan summary lists every proposed action because the form only edits the
 * first one's config, and a hidden second action would otherwise be a surprise.
 */
import { useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import type { AiAutomationPlan } from '@/lib/automation/ai-recipe';

export default function AiAutomationPrompt({ onPlan }: { onPlan: (plan: AiAutomationPlan) => void }) {
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [plan, setPlan] = useState<AiAutomationPlan | null>(null);

  const ask = async () => {
    const q = prompt.trim();
    if (!q) return;
    setBusy(true);
    try {
      const res = await fetchJsonOrThrow<{ data: AiAutomationPlan }>('/api/tenant/automations/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q }),
      });
      setPlan(res.data);
      if (res.data.ai) {
        onPlan(res.data);
        setNote(`AI filled: ${res.data.trigger_type} → ${res.data.actions.map((a) => a.type).join(', ')}`);
      } else {
        setNote('AI is unavailable right now — fill the form yourself.');
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'AI request failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-violet-200 dark:border-violet-900/50 bg-violet-50/40 dark:bg-violet-950/10 p-3 space-y-2">
      <label htmlFor="auto-ai-prompt" className="block text-xs font-medium text-muted-foreground">
        Describe it (AI fills the form)
      </label>
      <div className="flex gap-2">
        <input
          id="auto-ai-prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void ask(); } }}
          placeholder="e.g. When a deal is won, email the contact and create a follow-up task"
          className="flex-1 px-3 py-2 rounded-lg border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-violet-500"
        />
        <button type="button" onClick={() => { void ask(); }} disabled={busy || !prompt.trim()}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-50">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          {busy ? 'Thinking…' : 'Fill'}
        </button>
      </div>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {plan?.ai && (
        <ul className="text-xs text-muted-foreground space-y-0.5">
          {plan.actions.map((action, i) => (
            <li key={`${action.type}-${i}`}>
              {i + 1}. <span className="font-medium text-foreground">{action.type}</span>
              {Object.keys(action.config).length > 0 && ` (${Object.keys(action.config).join(', ')})`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
