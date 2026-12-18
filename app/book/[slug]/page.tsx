/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Public booking page (#4628): /book/[slug].
 *
 * The guest sees the tenant's branding, picks a slot the server computed from
 * the host's real availability, and books it. No session, no ids: every request
 * is addressed by the slug alone. Times are rendered in the visitor's own
 * timezone; the timezone name is sent with the booking so the confirmation
 * email can state the time the guest actually saw.
 */
'use client';

import { use, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, AlertCircle, Loader2, CalendarDays, Clock, Globe2, ShieldCheck } from 'lucide-react';
import InlineErrorState from '@/components/shared/inline-error-state';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { apiFetch } from '@/lib/utils';

interface PublicLink {
  slug: string;
  title: string;
  description: string | null;
  duration_minutes: number;
  timezone: string;
  host_name: string | null;
  seller: { name: string; logo: string | null; primary_color: string };
}

interface Slot {
  start: string;
  end: string;
}

interface AvailabilityResponse {
  link: PublicLink;
  range: { from: string; to: string };
  slots: Slot[];
}

interface LinkResponse {
  link: PublicLink;
}

interface Confirmation {
  id: string;
  title: string;
  start_time: string;
  end_time: string;
  host_name: string | null;
  seller_name: string;
}

function visitorTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function dayKey(date: Date): string {
  return date.toLocaleDateString('en-CA');
}

function dayLabel(date: Date): { weekday: string; day: string } {
  return {
    weekday: date.toLocaleDateString(undefined, { weekday: 'short' }),
    day: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
  };
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

async function getJson<T>(url: string): Promise<T> {
  const res = await apiFetch(url, { cache: 'no-store' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string | { message?: string } };
    const message = typeof body.error === 'string' ? body.error : body.error?.message;
    const err = new Error(message ?? `Request failed (${res.status})`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
  return res.json() as Promise<T>;
}

export default function PublicBookingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const timeZone = visitorTimeZone();
  const [selected, setSelected] = useState<Slot | null>(null);
  const [activeDay, setActiveDay] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', email: '', phone: '', notes: '' });
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  const linkQuery = useQuery<LinkResponse, Error & { status?: number }>({
    queryKey: ['public-booking-link', slug],
    retry: false,
    queryFn: () => getJson<LinkResponse>(`/api/public/booking/${slug}`),
  });

  const availabilityQuery = useQuery<AvailabilityResponse, Error & { status?: number }>({
    queryKey: ['public-booking-availability', slug, timeZone],
    retry: false,
    enabled: Boolean(linkQuery.data),
    queryFn: () => getJson<AvailabilityResponse>(`/api/public/booking/${slug}/availability`),
  });

  const link = linkQuery.data?.link ?? availabilityQuery.data?.link ?? null;

  const days = useMemo(() => {
    const slots = availabilityQuery.data?.slots ?? [];
    const grouped = new Map<string, { date: Date; slots: Slot[] }>();
    for (const slot of slots) {
      const date = new Date(slot.start);
      const key = dayKey(date);
      const entry = grouped.get(key);
      if (entry) entry.slots.push(slot);
      else grouped.set(key, { date, slots: [slot] });
    }
    return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [availabilityQuery.data]);

  const shownDay = days.find(([key]) => key === activeDay) ?? days[0] ?? null;

  async function submit() {
    if (!selected) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await fetchJsonOrThrow<{ booking: Confirmation }>(`/api/public/booking/${slug}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guest_name: form.name,
          guest_email: form.email,
          guest_phone: form.phone || null,
          guest_timezone: timeZone,
          notes: form.notes || null,
          start_time: selected.start,
        }),
      });
      setConfirmation(result.booking);
      setSelected(null);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not complete the booking');
      // A lost race means the slot list on screen is stale.
      void availabilityQuery.refetch();
    } finally {
      setSubmitting(false);
    }
  }

  if (linkQuery.isLoading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <Loader2 className="w-6 h-6 animate-spin text-zinc-400" />
      </div>
    );
  }

  if (!link) {
    const status = linkQuery.error?.status;
    return (
      <div className="min-h-dvh flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 p-4">
        <div className="max-w-md w-full text-center space-y-3">
          <div className="w-16 h-16 mx-auto rounded-full bg-amber-100 dark:bg-amber-950/40 flex items-center justify-center">
            <AlertCircle className="w-7 h-7 text-amber-600" />
          </div>
          <h1 className="text-xl font-bold">{status === 404 ? 'Booking page not found' : 'Booking page unavailable'}</h1>
          <p className="text-sm text-muted-foreground">
            {status === 404
              ? 'This booking link may have been turned off. Please contact the person who sent it to you.'
              : 'The booking page could not be loaded right now. Please try again in a moment.'}
          </p>
        </div>
      </div>
    );
  }

  if (confirmation) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 p-4">
        <div className="max-w-md w-full rounded-2xl border border-border bg-card p-6 space-y-4 text-center">
          <CheckCircle2 className="w-14 h-14 mx-auto text-emerald-500" />
          <h1 className="text-xl font-bold">You&apos;re booked</h1>
          <p className="text-sm text-muted-foreground">
            {confirmation.title} with {confirmation.seller_name}
          </p>
          <p className="text-sm font-medium">
            {new Date(confirmation.start_time).toLocaleString(undefined, {
              dateStyle: 'full',
              timeStyle: 'short',
            })}
          </p>
          <p className="text-xs text-muted-foreground">
            A confirmation email is on its way to the address you entered.
          </p>
        </div>
      </div>
    );
  }

  const color = link.seller.primary_color || '#7c3aed';

  return (
    <div className="min-h-dvh bg-zinc-50 dark:bg-zinc-950">
      <header className="border-b border-border bg-card" style={{ borderTopColor: color, borderTopWidth: 4 }}>
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center gap-3">
          <div
            className="h-8 w-8 rounded-lg flex items-center justify-center text-white font-bold text-sm shrink-0"
            style={{ background: color }}
          >
            {link.seller.name.slice(0, 1).toUpperCase()}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold truncate">{link.seller.name}</p>
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground font-bold">Book a time</p>
          </div>
          <div className="hidden sm:flex items-center gap-1 text-[10px] text-muted-foreground">
            <ShieldCheck className="w-3.5 h-3.5" />
            Secure link
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="max-w-3xl mx-auto px-4 py-6 sm:py-10 space-y-5 focus:outline-none">
        <div className="rounded-2xl border border-border bg-card p-5 sm:p-6 space-y-2">
          <h1 className="text-2xl sm:text-3xl font-bold break-words">{link.title}</h1>
          {link.description && <p className="text-sm text-muted-foreground whitespace-pre-wrap">{link.description}</p>}
          <div className="flex flex-wrap items-center gap-3 pt-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1"><Clock className="w-3.5 h-3.5" />{link.duration_minutes} min</span>
            {link.host_name && <span className="inline-flex items-center gap-1">with {link.host_name}</span>}
            <span className="inline-flex items-center gap-1"><Globe2 className="w-3.5 h-3.5" />Times in {timeZone}</span>
          </div>
        </div>

        {!selected && (
          <div className="rounded-2xl border border-border bg-card p-5 sm:p-6 space-y-4">
            <h2 className="text-xs font-bold uppercase tracking-widest text-muted-foreground flex items-center gap-2">
              <CalendarDays className="w-4 h-4" /> Pick a time
            </h2>

            {availabilityQuery.isLoading && (
              <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin text-zinc-400" /></div>
            )}

            {availabilityQuery.error && (
              <InlineErrorState
                message={`Could not load available times: ${availabilityQuery.error.message}`}
                onRetry={() => availabilityQuery.refetch()}
              />
            )}

            {!availabilityQuery.isLoading && !availabilityQuery.error && days.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-6">
                No open times in the next two weeks. Please contact {link.seller.name} directly.
              </p>
            )}

            {days.length > 0 && (
              <>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {days.map(([key, entry]) => {
                    const label = dayLabel(entry.date);
                    const active = shownDay?.[0] === key;
                    return (
                      <button
                        key={key}
                        onClick={() => setActiveDay(key)}
                        className={`shrink-0 rounded-xl border px-3 py-2 text-center transition-colors ${active ? 'border-transparent text-white' : 'border-border hover:bg-accent'}`}
                        style={active ? { background: color } : undefined}
                      >
                        <span className="block text-[10px] uppercase tracking-wide opacity-80">{label.weekday}</span>
                        <span className="block text-sm font-semibold">{label.day}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {(shownDay?.[1].slots ?? []).map((slot) => (
                    <button
                      key={slot.start}
                      onClick={() => setSelected(slot)}
                      className="rounded-xl border border-border px-3 py-2.5 text-sm font-medium hover:border-violet-400 hover:bg-accent transition-colors"
                    >
                      {timeLabel(slot.start)}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {selected && (
          <div className="rounded-2xl border-2 border-dashed border-border bg-card p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold">Confirm your booking</h2>
                <p className="text-sm text-muted-foreground">
                  {new Date(selected.start).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })}
                </p>
              </div>
              <button onClick={() => { setSelected(null); setSubmitError(null); }} className="text-xs text-muted-foreground underline">
                Change time
              </button>
            </div>

            {submitError && (
              <div className="rounded-lg border border-red-300 bg-red-50 dark:border-red-800/50 dark:bg-red-950/20 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span className="flex-1">{submitError}</span>
              </div>
            )}

            <div className="grid sm:grid-cols-2 gap-3">
              <label className="text-sm">
                <span className="block text-xs font-semibold text-muted-foreground mb-1">Your name</span>
                <input
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
                  maxLength={120}
                />
              </label>
              <label className="text-sm">
                <span className="block text-xs font-semibold text-muted-foreground mb-1">Email</span>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
                  maxLength={254}
                />
              </label>
              <label className="text-sm sm:col-span-2">
                <span className="block text-xs font-semibold text-muted-foreground mb-1">Phone (optional)</span>
                <input
                  value={form.phone}
                  onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
                  maxLength={40}
                />
              </label>
              <label className="text-sm sm:col-span-2">
                <span className="block text-xs font-semibold text-muted-foreground mb-1">Anything to prepare? (optional)</span>
                <textarea
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  rows={3}
                  maxLength={2000}
                  className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
                />
              </label>
            </div>

            <button
              onClick={submit}
              disabled={submitting || !form.name.trim() || !form.email.trim()}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-white font-semibold transition-colors disabled:opacity-50"
              style={{ background: color }}
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              Confirm booking
            </button>
          </div>
        )}

        <p className="text-center text-[10px] text-muted-foreground pt-4">
          Powered by <span className="font-semibold">NuCRM</span>
        </p>
      </main>
    </div>
  );
}
