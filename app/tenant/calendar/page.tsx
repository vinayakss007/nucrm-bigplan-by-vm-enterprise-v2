/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useMemo, useEffect, type ComponentType } from 'react';
import { useMutation, useQueryClient, useQueries } from '@tanstack/react-query';
import { apiFetcher } from '@/lib/query/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useOpenCreateParam } from '@/hooks/use-open-create-param';
import {
  ChevronLeft, ChevronRight, Plus, Calendar, Clock, CheckSquare,
  Users, TrendingUp, ExternalLink
} from 'lucide-react';
import { cn, localInputToIso, isoToLocalInput } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { ErrorBoundary } from '@/components/ui/error-boundary';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameDay, isToday, addMonths, subMonths, getDay, startOfWeek, endOfWeek, addWeeks, subWeeks, addDays, subDays } from 'date-fns';
import toast from 'react-hot-toast';
import { meetingFormSchema, validateForm } from '@/lib/validation/forms';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
interface CalEvent {
  id: string;
  type: 'meeting' | 'task';
  title: string;
  time?: string;
  date: string;
  color: string;
  icon: ComponentType<{ className?: string }>;
  href?: string;
  contact?: string;
  entity?: Record<string, unknown>;
}

// #1075: month/week/day calendar with date math and a meeting form modal; isolated in an error boundary so a render fault shows a retry fallback.
export default function CalendarPage() {
  return (
    <ErrorBoundary>
      <CalendarInner />
    </ErrorBoundary>
  );
}

interface ListResponse { data?: Record<string, unknown>[] }
function CalendarInner() {
  const _router = useRouter();
  const queryClient = useQueryClient();
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [viewMode, setViewMode] = useState<'month' | 'week' | 'day'>('month');
  const [selectedDay, setSelectedDay] = useState(new Date());
  const [showMeetingForm, setShowMeetingForm] = useState(false);
  const [editingEvent, setEditingEvent] = useState<Record<string, unknown> | null>(null);
  const [mounted, setMounted] = useState(false); // #4115: defer clock-derived rendering to post-mount
  useEffect(() => { setMounted(true); }, []);
  // Open the meeting form when arriving via ⌘K "New Meeting" (?action=create).
  useOpenCreateParam(() => setShowMeetingForm(true));
  // #1328: on-mount reads via TanStack Query. Meetings are keyed on the visible
  // month; tasks/contacts are month-independent lists.
  const monthStart = startOfMonth(currentMonth).toISOString().split('T')[0];
  const monthEnd = endOfMonth(currentMonth).toISOString().split('T')[0];
  const MEETINGS_QUERY = ['tenant', 'meetings', monthStart, monthEnd] as const;
  const results = useQueries({
    queries: [
      { queryKey: MEETINGS_QUERY, queryFn: () => apiFetcher<ListResponse>(`/api/tenant/meetings?start=${monthStart}&end=${monthEnd}`) },
      { queryKey: ['tenant', 'tasks', 'calendar'] as const, queryFn: () => apiFetcher<ListResponse>('/api/tenant/tasks?limit=200') },
      { queryKey: ['tenant', 'contacts', 'calendar'] as const, queryFn: () => apiFetcher<ListResponse>('/api/tenant/contacts?limit=200') },
    ],
  });
  const [meetingsRes, tasksRes, contactsRes] = results;
  const loading = meetingsRes.isLoading || tasksRes.isLoading || contactsRes.isLoading;
  const loadError = results.some(r => r.isError);

  const events: CalEvent[] = useMemo(() => {
    const meetings = meetingsRes.data?.data ?? [];
    const tasks = tasksRes.data?.data ?? [];
    return [
      ...meetings.map((m: Record<string, unknown>): CalEvent => ({
        id: m.id as string, type: 'meeting' as const, title: m.title as string,
        time: ((m.start_time as string) || '')?.split('T')[1]?.slice(0, 5),
        date: m.start_time ? new Date(m.start_time as string).toISOString().split('T')[0] ?? '' : '',
        color: 'bg-violet-500', icon: Calendar,
        contact: m.contact_name as string, entity: m,
      })),
      ...tasks.filter((t: Record<string, unknown>) => t.due_date && !t.completed).map((t: Record<string, unknown>): CalEvent => ({
        id: t.id as string, type: 'task' as const, title: t.title as string,
        date: new Date(t.due_date as string).toISOString().split('T')[0] ?? '',
        color: t.priority === 'high' ? 'bg-red-500' : t.priority === 'medium' ? 'bg-amber-500' : 'bg-slate-400',
        icon: CheckSquare, href: `/tenant/tasks/${t.id}`, entity: t,
        contact: t.contact_name as string,
      })),
    ];
  }, [meetingsRes.data, tasksRes.data]);

  const contacts = useMemo(
    () => (contactsRes.data?.data ?? []) as { id: string; first_name?: string; last_name?: string }[],
    [contactsRes.data],
  );

  // Refresh the current month's data after a meeting is created/updated.
  const reloadEvents = () => queryClient.invalidateQueries({ queryKey: MEETINGS_QUERY });

  const days = eachDayOfInterval({ start: startOfMonth(currentMonth), end: endOfMonth(currentMonth) });
  const startPad = getDay(startOfMonth(currentMonth));
  const selectedEvents = events.filter(e => isSameDay(new Date(e.date), selectedDay));

  // Upcoming events (next 7 days)
  const todayLocal = mounted ? new Date().toLocaleDateString('en-CA') : '';
  const nextWeekLocal = mounted ? new Date(Date.now() + 7 * 86400000).toLocaleDateString('en-CA') : '';
  const upcoming = events.filter(e => e.date && e.date >= todayLocal && e.date <= nextWeekLocal).slice(0, 10);

  // Stats
  const totalTasks = events.filter(e => e.type === 'task').length;
  const totalMeetings = events.filter(e => e.type === 'meeting').length;
  const overdue = events.filter(e => e.type === 'task' && e.date < todayLocal).length;

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold flex items-center gap-2"><Calendar className="w-5 h-5" />Calendar</h1>
          <p className="text-sm text-muted-foreground">Meetings, tasks, and deadlines</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => setShowMeetingForm(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium transition-colors shrink-0">
            <Plus className="w-3.5 h-3.5" />Meeting
          </button>
          <Link href="/tenant/tasks"
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border hover:bg-accent text-xs font-medium transition-colors shrink-0">
            <CheckSquare className="w-3.5 h-3.5" />Tasks
          </Link>
        </div>
      </div>

      {/* View toggle */}
      <div className="flex items-center gap-1 p-1 bg-muted rounded-lg w-fit">
        {(['month', 'week', 'day'] as const).map(v => (
          <button key={v} onClick={() => setViewMode(v)}
            className={cn('px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors',
              viewMode === v ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
            {v}
          </button>
        ))}
      </div>

      {/* Stats strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Tasks Due', value: totalTasks, icon: CheckSquare, color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-950/20' },
          { label: 'Meetings', value: totalMeetings, icon: Calendar, color: 'text-violet-600', bg: 'bg-violet-50 dark:bg-violet-950/20' },
          { label: 'Overdue', value: overdue, icon: TrendingUp, color: overdue > 0 ? 'text-red-600' : 'text-emerald-600', bg: overdue > 0 ? 'bg-red-50 dark:bg-red-950/20' : 'bg-emerald-50 dark:bg-emerald-950/20' },
          { label: 'Upcoming', value: upcoming.length, icon: Users, color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-950/20' },
        ].map(s => (
          <div key={s.label} className="admin-card p-3">
            <div className="flex items-center gap-2">
              <div className={cn('w-8 h-8 rounded-lg flex items-center justify-center', s.bg)}>
                <s.icon className={cn('w-4 h-4', s.color)} />
              </div>
              <div>
                <p className="text-lg font-bold">{s.value}</p>
                <p className="text-[11px] text-muted-foreground">{s.label}</p>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Main layout: Calendar + Sidebar */}
      {loadError && <div role="alert" className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/20 dark:text-amber-300">Calendar data could not be loaded — an empty calendar here would be a lie.</div>}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        {/* Calendar */}
        <div className="xl:col-span-3">
          <div className="bg-card border border-border rounded-xl overflow-x-auto">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between p-3 sm:p-4 border-b border-border gap-2">
              <h2 className="font-semibold text-sm sm:text-base">
                {mounted ? (viewMode === 'day' ? format(currentMonth, 'EEEE, MMMM d, yyyy')
                  : viewMode === 'week' ? `${format(startOfWeek(currentMonth, { weekStartsOn: 0 }), 'MMM d')} - ${format(endOfWeek(currentMonth, { weekStartsOn: 0 }), 'MMM d, yyyy')}`
                  : format(currentMonth, 'MMMM yyyy')) : '\u00A0'}
              </h2>
              <div className="flex gap-1">
                <button onClick={() => {
                  if (viewMode === 'day') setCurrentMonth(subDays(currentMonth, 1));
                  else if (viewMode === 'week') setCurrentMonth(subWeeks(currentMonth, 1));
                  else setCurrentMonth(subMonths(currentMonth, 1));
                }} aria-label={viewMode === 'day' ? 'Previous day' : viewMode === 'week' ? 'Previous week' : 'Previous month'} className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-accent transition-colors"><ChevronLeft className="w-4 h-4" /></button>
                <button onClick={() => setCurrentMonth(new Date())} className="px-3 h-8 text-xs font-medium rounded-lg hover:bg-accent transition-colors">Today</button>
                <button onClick={() => {
                  if (viewMode === 'day') setCurrentMonth(addDays(currentMonth, 1));
                  else if (viewMode === 'week') setCurrentMonth(addWeeks(currentMonth, 1));
                  else setCurrentMonth(addMonths(currentMonth, 1));
                }} aria-label={viewMode === 'day' ? 'Next day' : viewMode === 'week' ? 'Next week' : 'Next month'} className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-accent transition-colors"><ChevronRight className="w-4 h-4" /></button>
              </div>
            </div>
            <div className="grid grid-cols-7 min-w-[560px] border-b border-border">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => <div key={d} className="p-1.5 sm:p-2 text-center text-[11px] sm:text-xs font-semibold text-muted-foreground">{d}</div>)}</div>
            {loading ? (
              <div className="grid grid-cols-7 min-w-[560px]">
                {Array.from({ length: 35 }).map((_, i) => (
                  <div key={i} className="min-h-[60px] sm:min-h-[80px] border-b border-r border-border p-1 sm:p-1.5">
                    <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-muted animate-pulse mb-1" />
                    <div className="space-y-0.5">
                      <div className="h-2.5 sm:h-3 bg-muted rounded animate-pulse" style={{ animationDelay: `${i * 20}ms` }} />
                      <div className="h-2.5 sm:h-3 bg-muted rounded w-2/3 animate-pulse" style={{ animationDelay: `${i * 30}ms` }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : viewMode === 'week' ? (
              <div className="grid grid-cols-7 min-w-[560px]">
                {Array.from({ length: 7 }).map((_, i) => {
                  const day = addDays(startOfWeek(currentMonth, { weekStartsOn: 0 }), i);
                  const de = events.filter(e => e.date && isSameDay(new Date(e.date), day));
                  const sel = isSameDay(day, selectedDay);
                  return (
                    <div key={i} onClick={() => setSelectedDay(day)}
                      className={cn('min-h-[120px] sm:min-h-[200px] border-r border-border p-1 sm:p-1.5 cursor-pointer transition-colors hover:bg-accent/50', sel && 'bg-violet-50 dark:bg-violet-950/20')}>
                      <button type="button" aria-label={`Select day ${format(day, 'EEEE, MMMM d')}`} onClick={(ev) => { ev.stopPropagation(); setSelectedDay(day); }} className={cn('w-6 h-6 sm:w-7 sm:h-7 flex items-center justify-center rounded-full text-xs sm:text-sm font-medium mb-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500', mounted && isToday(day) ? 'bg-violet-600 text-white' : sel ? 'text-violet-600 font-bold' : '')}>{format(day, 'd')}</button>
                      <div className="space-y-0.5">{de.slice(0, 4).map(e => (
                        <button type="button" key={e.id} aria-label={`Edit ${e.type}: ${e.title}`} onClick={(ev) => { ev.stopPropagation(); setEditingEvent(e.entity ?? null); setShowMeetingForm(true); }}
                          className={cn('text-[8px] sm:text-[10px] font-medium px-1 py-0.5 rounded text-white truncate flex items-center gap-0.5 cursor-pointer hover:opacity-80 transition-opacity text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white', e.color)}>
                          <e.icon className="w-2 h-2 shrink-0" />
                          {e.time && <span className="opacity-75 hidden sm:inline">{e.time} </span>}{e.title}
                        </button>
                      ))}{de.length > 4 && <div className="text-[8px] sm:text-[10px] text-muted-foreground">+{de.length - 4} more</div>}</div>
                    </div>
                  );
                })}
              </div>
            ) : viewMode === 'day' ? (
              <div className="p-3 sm:p-4 space-y-0 min-h-[200px] sm:min-h-[300px]">
                {(() => {
                  const day = currentMonth;
                  const de = events.filter(e => e.date && isSameDay(new Date(e.date), day));
                  const hours = Array.from({ length: 11 }, (_, i) => i + 8); // 8am-6pm
                  return (
                    <div className="space-y-0">
                      {hours.map(h => {
                        const hourStr = `${h.toString().padStart(2, '0')}`;
                        const hourEvents = de.filter(e => e.time && e.time.startsWith(hourStr));
                        const hasEvent = hourEvents.length > 0;
                        return (
                          <div key={h} className={cn('flex items-stretch border-b border-border min-h-[40px]', hasEvent && 'bg-violet-50 dark:bg-violet-950/10')}>
                            <div className="w-14 sm:w-16 shrink-0 px-2 py-2 text-[11px] sm:text-xs text-muted-foreground font-medium border-r border-border">
                              {h > 12 ? `${h - 12} PM` : h === 12 ? '12 PM' : `${h} AM`}
                            </div>
                            <div className="flex-1 px-2 py-1 flex flex-wrap gap-1 items-center">
                              {hourEvents.map(e => (
                                <button type="button" key={e.id} aria-label={`Edit ${e.type}: ${e.title}`} onClick={() => { setEditingEvent(e.entity ?? null); setShowMeetingForm(true); }}
                                  className={cn('text-[10px] sm:text-xs font-medium px-2 py-1 rounded text-white cursor-pointer hover:opacity-80 transition-opacity flex items-center gap-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white', e.color)}>
                                  <e.icon className="w-2.5 h-2.5 shrink-0" />
                                  <span className="truncate max-w-[120px] sm:max-w-[200px]">{e.title}</span>
                                  {e.contact && <span className="opacity-70 hidden sm:inline">- {e.contact}</span>}
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            ) : (
              // Month view
              <div className="grid grid-cols-7 min-w-[560px]">
                {Array.from({ length: startPad }).map((_, i) => <div key={`p${i}`} className="min-h-[60px] sm:min-h-[80px] border-b border-r border-border bg-muted/10" />)}
                {days.map(day => {
                  const de = events.filter(e => isSameDay(new Date(e.date), day));
                  const sel = isSameDay(day, selectedDay);
                  return (
                    <div key={day.toISOString()} onClick={() => setSelectedDay(day)}
                      className={cn('min-h-[60px] sm:min-h-[80px] border-b border-r border-border p-1 sm:p-1.5 cursor-pointer transition-colors hover:bg-accent/50', sel && 'bg-violet-50 dark:bg-violet-950/20')}>
                      <button type="button" aria-label={`Select day ${format(day, 'EEEE, MMMM d')}`} onClick={(ev) => { ev.stopPropagation(); setSelectedDay(day); }} className={cn('w-6 h-6 sm:w-7 sm:h-7 flex items-center justify-center rounded-full text-xs sm:text-sm font-medium mb-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500', mounted && isToday(day) ? 'bg-violet-600 text-white' : sel ? 'text-violet-600 font-bold' : '')}>{format(day, 'd')}</button>
                      <div className="space-y-0.5">{de.slice(0, 2).map(e => (
                        <button type="button" key={e.id} aria-label={`Edit ${e.type}: ${e.title}`} onClick={(ev) => { ev.stopPropagation(); setEditingEvent(e.entity ?? null); setShowMeetingForm(true); }}
                          className={cn('text-[8px] sm:text-[10px] font-medium px-1 py-0.5 rounded text-white truncate flex items-center gap-0.5 cursor-pointer hover:opacity-80 transition-opacity text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white', e.color)}>
                          <e.icon className="w-2 h-2 shrink-0" />
                          {e.time && <span className="opacity-75 hidden sm:inline">{e.time} </span>}{e.title}
                        </button>
                      ))}{de.length > 2 && <div className="text-[8px] sm:text-[10px] text-muted-foreground">+{de.length - 2}</div>}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right sidebar - hidden on mobile, shown on xl */}
        <div className="hidden xl:block space-y-4">
          {/* Selected day events */}
          <div className="bg-card border border-border rounded-xl overflow-hidden">
            <div className="p-3 border-b border-border">
              <h3 className="font-semibold text-sm">{format(selectedDay, 'EEEE, MMM d')}</h3>
              <p className="text-xs text-muted-foreground">{loadError ? 'Events could not be loaded.' : `${selectedEvents.length} event${selectedEvents.length !== 1 ? 's' : ''}`}</p>
            </div>
            <div className="p-2 space-y-1.5 max-h-[300px] overflow-y-auto">
              {!selectedEvents.length ? (
                <div className="text-center py-6">
                  <Calendar className="w-6 h-6 text-muted-foreground/30 mx-auto mb-1.5" />
                  <p className={`text-xs ${loadError ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`} role={loadError ? 'alert' : undefined}>{loadError ? 'Events could not be loaded.' : 'No events'}</p>
                </div>
              ) : selectedEvents.map(e => (
                <div key={e.id} className="group">
                  {e.href ? (
                    <Link href={e.href}
                      className="flex items-start gap-2 p-2.5 rounded-lg border border-border hover:bg-accent/50 transition-colors cursor-pointer">
                      <div className={cn('w-2 h-2 rounded-full mt-1.5 shrink-0', e.color)} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <e.icon className="w-3 h-3 text-muted-foreground shrink-0" />
                          <p className="text-xs font-medium truncate">{e.title}</p>
                        </div>
                        {e.time && <p className="text-[11px] text-muted-foreground mt-0.5"><Clock className="w-2.5 h-2.5 inline mr-0.5" />{e.time}</p>}
                        {e.contact && <p className="text-[11px] text-muted-foreground">{e.contact}</p>}
                        <div className="hidden group-hover:flex items-center gap-1 mt-1 text-[11px] text-violet-600 font-medium">
                          <ExternalLink className="w-2.5 h-2.5" />Open {e.type}
                        </div>
                      </div>
                    </Link>
                  ) : (
                    <div className="flex items-start gap-2 p-2.5 rounded-lg border border-border hover:bg-accent/50 transition-colors">
                      <div className={cn('w-2 h-2 rounded-full mt-1.5 shrink-0', e.color)} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <e.icon className="w-3 h-3 text-muted-foreground shrink-0" />
                          <p className="text-xs font-medium truncate">{e.title}</p>
                        </div>
                        {e.time && <p className="text-[11px] text-muted-foreground mt-0.5"><Clock className="w-2.5 h-2.5 inline mr-0.5" />{e.time}</p>}
                        {e.contact && <p className="text-[11px] text-muted-foreground">{e.contact}</p>}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Upcoming events */}
          <div className="bg-card border border-border rounded-xl overflow-hidden">
            <div className="p-3 border-b border-border">
              <h3 className="font-semibold text-sm">Next 7 Days</h3>
            </div>
            <div className="p-2 space-y-1.5 max-h-[250px] overflow-y-auto">
              {!upcoming.length ? (
                <div className="text-center py-6 text-xs text-muted-foreground">Nothing upcoming</div>
              ) : upcoming.map(e => (
                <div key={e.id}>
                  {e.href ? (
                    <Link href={e.href}
                      className="flex items-start gap-2 p-2 rounded-lg hover:bg-accent/50 transition-colors cursor-pointer">
                      <div className={cn('w-1.5 h-1.5 rounded-full mt-1 shrink-0', e.color)} />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium truncate">{e.title}</p>
                        <p className="text-[11px] text-muted-foreground">{format(new Date(e.date), 'MMM d')}{e.time ? ` at ${e.time}` : ''}</p>
                      </div>
                    </Link>
                  ) : (
                    <div className="flex items-start gap-2 p-2 rounded-lg hover:bg-accent/50 transition-colors">
                      <div className={cn('w-1.5 h-1.5 rounded-full mt-1 shrink-0', e.color)} />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium truncate">{e.title}</p>
                        <p className="text-[11px] text-muted-foreground">{format(new Date(e.date), 'MMM d')}{e.time ? ` at ${e.time}` : ''}</p>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Mobile events section - shown below calendar on small screens */}
      <div className="xl:hidden space-y-4">
        {/* Selected day events */}
        <div className="bg-card border border-border rounded-xl overflow-hidden">
          <div className="p-3 border-b border-border">
            <h3 className="font-semibold text-sm">{format(selectedDay, 'EEEE, MMM d')}</h3>
            <p className="text-xs text-muted-foreground">{loadError ? 'Events could not be loaded.' : `${selectedEvents.length} event${selectedEvents.length !== 1 ? 's' : ''}`}</p>
          </div>
          <div className="p-2 space-y-1.5">
            {!selectedEvents.length ? (
              <div className="text-center py-6">
                <Calendar className="w-6 h-6 text-muted-foreground/30 mx-auto mb-1.5" />
                <p className={`text-xs ${loadError ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`} role={loadError ? 'alert' : undefined}>{loadError ? 'Events could not be loaded.' : 'No events'}</p>
              </div>
            ) : selectedEvents.map(e => (
              <div key={e.id} className="group">
                {e.href ? (
                  <Link href={e.href}
                    className="flex items-start gap-2 p-2.5 rounded-lg border border-border hover:bg-accent/50 transition-colors cursor-pointer">
                    <div className={cn('w-2 h-2 rounded-full mt-1.5 shrink-0', e.color)} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <e.icon className="w-3 h-3 text-muted-foreground shrink-0" />
                        <p className="text-xs font-medium truncate">{e.title}</p>
                      </div>
                      {e.time && <p className="text-[11px] text-muted-foreground mt-0.5"><Clock className="w-2.5 h-2.5 inline mr-0.5" />{e.time}</p>}
                      {e.contact && <p className="text-[11px] text-muted-foreground">{e.contact}</p>}
                    </div>
                  </Link>
                ) : (
                  <div className="flex items-start gap-2 p-2.5 rounded-lg border border-border hover:bg-accent/50 transition-colors">
                    <div className={cn('w-2 h-2 rounded-full mt-1.5 shrink-0', e.color)} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <e.icon className="w-3 h-3 text-muted-foreground shrink-0" />
                        <p className="text-xs font-medium truncate">{e.title}</p>
                      </div>
                      {e.time && <p className="text-[11px] text-muted-foreground mt-0.5"><Clock className="w-2.5 h-2.5 inline mr-0.5" />{e.time}</p>}
                      {e.contact && <p className="text-[11px] text-muted-foreground">{e.contact}</p>}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Upcoming events */}
        <div className="bg-card border border-border rounded-xl overflow-hidden">
          <div className="p-3 border-b border-border">
            <h3 className="font-semibold text-sm">Next 7 Days</h3>
          </div>
          <div className="p-2 space-y-1.5">
            {!upcoming.length ? (
              <div className="text-center py-6 text-xs text-muted-foreground">Nothing upcoming</div>
            ) : upcoming.map(e => (
              <div key={e.id}>
                {e.href ? (
                  <Link href={e.href}
                    className="flex items-start gap-2 p-2 rounded-lg hover:bg-accent/50 transition-colors cursor-pointer">
                    <div className={cn('w-1.5 h-1.5 rounded-full mt-1 shrink-0', e.color)} />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium truncate">{e.title}</p>
                      <p className="text-[11px] text-muted-foreground">{format(new Date(e.date), 'MMM d')}{e.time ? ` at ${e.time}` : ''}</p>
                    </div>
                  </Link>
                ) : (
                  <div className="flex items-start gap-2 p-2 rounded-lg hover:bg-accent/50 transition-colors">
                    <div className={cn('w-1.5 h-1.5 rounded-full mt-1 shrink-0', e.color)} />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium truncate">{e.title}</p>
                      <p className="text-[11px] text-muted-foreground">{format(new Date(e.date), 'MMM d')}{e.time ? ` at ${e.time}` : ''}</p>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Meeting form modal */}
      {showMeetingForm && <MeetingForm contacts={contacts} editEvent={editingEvent} onSaved={() => { setShowMeetingForm(false); setEditingEvent(null); reloadEvents(); }} onClose={() => { setShowMeetingForm(false); setEditingEvent(null); }} />}
    </div>
  );
}

function MeetingForm({ contacts, editEvent, onSaved, onClose }: {
  contacts: { id: string; first_name?: string; last_name?: string }[];
  editEvent: Record<string, unknown> | null;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState({
    title: (editEvent?.title as string) || '',
    // Stored instants are UTC ISO; the input wants local wall time. Slicing
    // the ISO string showed UTC clock time in a local input (and fed the
    // raw local string back on save, which the schema rejects).
    start_time: isoToLocalInput(editEvent?.start_time as string | undefined),
    end_time: isoToLocalInput(editEvent?.end_time as string | undefined),
    location: (editEvent?.location as string) || '',
    meeting_url: (editEvent?.meeting_url as string) || '',
    contact_id: (editEvent?.contact_id as string) || '',
    description: (editEvent?.description as string) || '',
  });
  const inp = "w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500";

  const saveMutation = useMutation({
    mutationFn: async () => {
      const url = editEvent ? `/api/tenant/meetings/${editEvent.id}` : '/api/tenant/meetings';
      const method = editEvent ? 'PATCH' : 'POST';
      await fetchJsonOrThrow(url, {
        method, headers: { 'Content-Type': 'application/json' },
        // Convert datetime-local wall times to strict ISO for the schema.
        body: JSON.stringify({ ...form, start_time: localInputToIso(form.start_time), contact_id: form.contact_id || null, end_time: localInputToIso(form.end_time) ?? new Date(new Date(form.start_time).getTime() + 3600000).toISOString() }),
      });
    },
    onSuccess: () => { toast.success(editEvent ? 'Meeting updated' : 'Meeting scheduled'); onSaved(); },
    onError: (e: Error) => toast.error(e.message || 'Failed'),
  });
  const saving = saveMutation.isPending;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateForm(meetingFormSchema, {
      title: form.title,
      start_time: form.start_time,
      end_time: form.end_time,
      contact_id: form.contact_id,
    });
    if (!validation.success) {
      const firstError =
        validation.errors._form ||
        Object.values(validation.errors)[0] ||
        'Please check the form and try again.';
      toast.error(firstError);
      return;
    }
    saveMutation.mutate();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md p-0 gap-0">
        <DialogHeader className="p-5 border-b">
          <DialogTitle className="font-semibold">{editEvent ? 'Edit Meeting' : 'Schedule Meeting'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="p-5 space-y-4">
          <div><label htmlFor="cal-title" className="block text-xs font-medium text-muted-foreground mb-1">Title *</label><input id="cal-title" required value={form.title} onChange={e => setForm(p => ({ ...p, title: e.target.value }))} className={inp} placeholder="Discovery call, Demo..." /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label htmlFor="cal-start" className="block text-xs font-medium text-muted-foreground mb-1">Start *</label><input id="cal-start" required type="datetime-local" value={form.start_time} onChange={e => setForm(p => ({ ...p, start_time: e.target.value }))} className={inp} /></div>
            <div><label htmlFor="cal-end" className="block text-xs font-medium text-muted-foreground mb-1">End</label><input id="cal-end" type="datetime-local" value={form.end_time} onChange={e => setForm(p => ({ ...p, end_time: e.target.value }))} className={inp} /></div>
          </div>
          <div><label htmlFor="cal-contact" className="block text-xs font-medium text-muted-foreground mb-1">Contact</label>
            <select id="cal-contact" value={form.contact_id} onChange={e => setForm(p => ({ ...p, contact_id: e.target.value }))} className={inp}><option value="">No contact</option>{contacts.map(c => <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>)}</select>
          </div>
          <div><label htmlFor="cal-location" className="block text-xs font-medium text-muted-foreground mb-1">Location</label><input id="cal-location" value={form.location} onChange={e => setForm(p => ({ ...p, location: e.target.value }))} className={inp} placeholder="Office, Room 3B..." /></div>
          <div><label htmlFor="cal-meeting-url" className="block text-xs font-medium text-muted-foreground mb-1">Meeting URL</label><input id="cal-meeting-url" value={form.meeting_url} onChange={e => setForm(p => ({ ...p, meeting_url: e.target.value }))} className={inp} placeholder="https://meet.google.com/..." /></div>
          <div><label htmlFor="cal-description" className="block text-xs font-medium text-muted-foreground mb-1">Description</label><textarea id="cal-description" value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} className={inp} rows={2} placeholder="Meeting agenda..." /></div>
          <div className="flex gap-3"><button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-accent">Cancel</button><button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50">{saving ? 'Saving...' : 'Schedule'}</button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
