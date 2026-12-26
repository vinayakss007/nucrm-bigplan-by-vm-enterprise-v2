/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Booking-link settings (#4628): create/manage public booking links and see
 * the bookings they produced.
 *
 * Server validation is authoritative; this page only keeps the shape obvious
 * (slug preview, weekday window editor) and surfaces the route's errors.
 */
'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Button } from '@/components/ui/button';
import InlineErrorState from '@/components/shared/inline-error-state';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import toast from 'react-hot-toast';
import { CalendarDays, Copy, Link2, Plus, Trash2, Users, ShieldX } from 'lucide-react';

interface BookingLink {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  duration_minutes: number;
  buffer_minutes: number;
  timezone: string;
  availability: { timezone: string; days: Record<string, { start: string; end: string }[]> };
  is_active: boolean;
  host_name: string | null;
  created_at: string;
}

interface BookingRow {
  id: string;
  start_time: string;
  end_time: string;
  status: string;
  guest_name: string;
  guest_email: string;
  guest_timezone: string;
  booking_link: { id: string; title: string | null; slug: string | null } | null;
  contact: { id: string; name: string } | null;
}

const WEEKDAYS = [
  { key: 'mon', label: 'Mon' },
  { key: 'tue', label: 'Tue' },
  { key: 'wed', label: 'Wed' },
  { key: 'thu', label: 'Thu' },
  { key: 'fri', label: 'Fri' },
  { key: 'sat', label: 'Sat' },
  { key: 'sun', label: 'Sun' },
] as const;

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function publicUrl(slug: string): string {
  const base = typeof window === 'undefined' ? '' : window.location.origin;
  return `${base}/book/${slug}`;
}

export default function BookingSettingsPage() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [duration, setDuration] = useState(30);
  const [buffer, setBuffer] = useState(0);
  const [timezone, setTimezone] = useState(browserTimeZone);
  const [days, setDays] = useState<string[]>(['mon', 'tue', 'wed', 'thu', 'fri']);
  const [windowStart, setWindowStart] = useState('09:00');
  const [windowEnd, setWindowEnd] = useState('17:00');

  const linksQuery = useApiQuery<{ data?: BookingLink[] }>(['tenant', 'booking-links'], '/api/tenant/booking-links');
  const links = linksQuery.data?.data ?? [];

  const bookingsQuery = useApiQuery<{ data?: BookingRow[]; total?: number }>(
    ['tenant', 'bookings'],
    '/api/tenant/bookings?limit=25',
  );
  const bookings = bookingsQuery.data?.data ?? [];
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(
    ['tenant', 'me'],
    '/api/tenant/me',
  );
  const isAdmin = meData?.is_admin ?? false;

  const availability = useMemo(() => {
    const map: Record<string, { start: string; end: string }[]> = {};
    for (const day of days) map[day] = [{ start: windowStart, end: windowEnd }];
    return { timezone, days: map };
  }, [days, timezone, windowStart, windowEnd]);

  const createMutation = useMutation({
    mutationFn: () =>
      fetchJsonOrThrow('/api/tenant/booking-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug,
          title,
          duration_minutes: duration,
          buffer_minutes: buffer,
          timezone,
          availability,
        }),
      }),
    onSuccess: () => {
      toast.success('Booking link created');
      setShowForm(false);
      setTitle('');
      setSlug('');
      setSlugTouched(false);
      void queryClient.invalidateQueries({ queryKey: ['tenant', 'booking-links'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const toggleMutation = useMutation({
    mutationFn: (link: BookingLink) =>
      fetchJsonOrThrow(`/api/tenant/booking-links/${link.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !link.is_active }),
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['tenant', 'booking-links'] }),
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => fetchJsonOrThrow(`/api/tenant/booking-links/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Booking link deleted');
      void queryClient.invalidateQueries({ queryKey: ['tenant', 'booking-links'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  async function copyLink(slugValue: string) {
    try {
      await navigator.clipboard.writeText(publicUrl(slugValue));
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy the link');
    }
  }

  const canCreate = title.trim().length > 0 && slug.length >= 2 && days.length > 0 && windowStart < windowEnd;

  if (meLoading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!isAdmin) return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only administrators can manage booking links.</p>
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Booking Links</h1>
          <p className="text-sm text-muted-foreground">
            Share a link and let leads pick a free time themselves. Bookings land on the contact timeline and create a meeting.
          </p>
        </div>
        <Button onClick={() => setShowForm((v) => !v)}>
          <Plus className="w-4 h-4 mr-1" /> New link
        </Button>
      </div>

      {showForm && (
        <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
          <h2 className="text-sm font-bold">New booking link</h2>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="text-sm">
              <span className="block text-xs font-semibold text-muted-foreground mb-1">Title</span>
              <input
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (!slugTouched) setSlug(slugify(e.target.value));
                }}
                placeholder="Intro call"
                maxLength={120}
                className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
              />
            </label>
            <label className="text-sm">
              <span className="block text-xs font-semibold text-muted-foreground mb-1">Public URL</span>
              <div className="flex items-center gap-1">
                <span className="text-xs text-muted-foreground shrink-0">/book/</span>
                <input
                  value={slug}
                  onChange={(e) => { setSlugTouched(true); setSlug(slugify(e.target.value)); }}
                  placeholder="intro-call"
                  maxLength={64}
                  className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
                />
              </div>
            </label>
            <label className="text-sm">
              <span className="block text-xs font-semibold text-muted-foreground mb-1">Duration (minutes)</span>
              <input
                type="number"
                min={5}
                max={480}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
              />
            </label>
            <label className="text-sm">
              <span className="block text-xs font-semibold text-muted-foreground mb-1">Buffer between meetings (minutes)</span>
              <input
                type="number"
                min={0}
                max={120}
                value={buffer}
                onChange={(e) => setBuffer(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
              />
            </label>
            <label className="text-sm sm:col-span-2">
              <span className="block text-xs font-semibold text-muted-foreground mb-1">Timezone (IANA)</span>
              <input
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="America/New_York"
                maxLength={64}
                className="w-full px-3 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-1 focus:ring-violet-500"
              />
            </label>
          </div>

          <div className="space-y-2">
            <span className="block text-xs font-semibold text-muted-foreground">Available days</span>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((d) => {
                const active = days.includes(d.key);
                return (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() => setDays((prev) => (active ? prev.filter((x) => x !== d.key) : [...prev, d.key]))}
                    className={`px-3 py-1.5 rounded-lg border text-sm ${active ? 'bg-violet-600 text-white border-violet-600' : 'border-border hover:bg-accent'}`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2 text-sm">
              <input type="time" value={windowStart} onChange={(e) => setWindowStart(e.target.value)} className="px-2 py-1.5 rounded-lg border border-border bg-background" />
              <span className="text-muted-foreground">to</span>
              <input type="time" value={windowEnd} onChange={(e) => setWindowEnd(e.target.value)} className="px-2 py-1.5 rounded-lg border border-border bg-background" />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={() => createMutation.mutate()} disabled={!canCreate || createMutation.isPending}>
              {createMutation.isPending ? 'Creating…' : 'Create link'}
            </Button>
          </div>
        </div>
      )}

      {linksQuery.isLoading ? (
        <ListSkeleton rows={3} />
      ) : linksQuery.error ? (
        <InlineErrorState message={`Could not load booking links: ${linksQuery.error.message}`} onRetry={() => linksQuery.refetch()} />
      ) : links.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-8 text-center space-y-2">
          <Link2 className="w-8 h-8 mx-auto text-muted-foreground" />
          <p className="text-sm font-medium">No booking links yet</p>
          <p className="text-xs text-muted-foreground">Create one and share its public URL.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {links.map((link) => (
            <div key={link.id} className="rounded-xl border border-border bg-card p-4 flex flex-wrap items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="font-medium truncate">{link.title}</p>
                <p className="text-xs text-muted-foreground truncate">
                  /book/{link.slug} · {link.duration_minutes} min ·{' '}
                  {Object.keys(link.availability?.days ?? {}).join(', ') || 'no days'}
                </p>
              </div>
              <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${link.is_active ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'}`}>
                {link.is_active ? 'active' : 'paused'}
              </span>
              <Button variant="outline" size="sm" onClick={() => copyLink(link.slug)}>
                <Copy className="w-3.5 h-3.5 mr-1" /> Copy
              </Button>
              <Button variant="outline" size="sm" onClick={() => toggleMutation.mutate(link)} disabled={toggleMutation.isPending}>
                {link.is_active ? 'Pause' : 'Activate'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                aria-label={`Delete booking link ${link.title}`}
                onClick={() => {
                  void confirmThen('Delete this booking link? Its public URL stops working.', async () => {
                    await deleteMutation.mutateAsync(link.id);
                  });
                }}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2">
        <h2 className="text-sm font-bold flex items-center gap-2">
          <CalendarDays className="w-4 h-4" /> Recent bookings
        </h2>
        {bookingsQuery.isLoading ? (
          <ListSkeleton rows={2} />
        ) : bookingsQuery.error ? (
          <InlineErrorState message={`Could not load bookings: ${bookingsQuery.error.message}`} onRetry={() => bookingsQuery.refetch()} />
        ) : bookings.length === 0 ? (
          <p className="text-sm text-muted-foreground rounded-xl border border-dashed border-border p-5 text-center">
            No bookings yet. They appear here as soon as someone books a slot.
          </p>
        ) : (
          <div className="rounded-xl border border-border overflow-hidden">
            {bookings.map((booking) => (
              <div key={booking.id} className="p-3 border-b border-border/50 last:border-0 flex flex-wrap items-center gap-3 text-sm">
                <Users className="w-4 h-4 text-muted-foreground shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate">{booking.guest_name}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {booking.guest_email} · {booking.booking_link?.title ?? 'booking link'}
                  </p>
                </div>
                <span className="text-xs text-muted-foreground">
                  {new Date(booking.start_time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
