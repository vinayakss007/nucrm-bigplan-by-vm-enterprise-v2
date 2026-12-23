/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useState } from 'react';
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, RotateCcw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import type { WidgetProps, DashboardLayoutItem } from '@/types/dashboard';
import { LazyWidget } from './widget-wrapper';
import { getWidget } from './widget-registry';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { cn } from '@/lib/utils';
import { useAbFlag } from '@/components/shared/ab-flags-provider';
import { focusOrderClass } from '@/lib/dashboard/focus-order';
import type { ComponentType } from 'react';

const StatsContactsWidget = dynamic(() => import('./widgets/stats-contacts-widget'), { ssr: false });
const StatsPipelineWidget = dynamic(() => import('./widgets/stats-pipeline-widget'), { ssr: false });
const StatsRevenueWidget = dynamic(() => import('./widgets/stats-revenue-widget'), { ssr: false });
const StatsTasksWidget = dynamic(() => import('./widgets/stats-tasks-widget'), { ssr: false });
const ActivityFeedWidget = dynamic(() => import('./widgets/activity-feed-widget'), { ssr: false });
const TasksWidget = dynamic(() => import('./widgets/tasks-widget'), { ssr: false });
const DealsClosingWidget = dynamic(() => import('./widgets/deals-closing-widget'), { ssr: false });
const ContactsRecentWidget = dynamic(() => import('./widgets/contacts-recent-widget'), { ssr: false });
const LeadsPipelineWidget = dynamic(() => import('./widgets/leads-pipeline-widget'), { ssr: false });
const TicketsWidget = dynamic(() => import('./widgets/tickets-widget'), { ssr: false });
const InvoicesWidget = dynamic(() => import('./widgets/invoices-widget'), { ssr: false });
const FollowUpsWidget = dynamic(() => import('./widgets/follow-ups-widget'), { ssr: false });
const NotificationsWidget = dynamic(() => import('./widgets/notifications-widget'), { ssr: false });

const WIDGET_MAP: Record<string, ComponentType<WidgetProps>> = {
  'stats-contacts': StatsContactsWidget,
  'stats-pipeline': StatsPipelineWidget,
  'stats-revenue': StatsRevenueWidget,
  'stats-tasks': StatsTasksWidget,
  'activity-feed': ActivityFeedWidget,
  'tasks-list': TasksWidget,
  'deals-closing': DealsClosingWidget,
  'contacts-recent': ContactsRecentWidget,
  'leads-pipeline': LeadsPipelineWidget,
  'tickets-widget': TicketsWidget,
  'invoices-widget': InvoicesWidget,
  'follow-ups-list': FollowUpsWidget,
  'notifications-list': NotificationsWidget,
};

// Spans only apply from md up: below that the grid is a single column, and a
// col-span-2 there creates an IMPLICIT second column (overflowing the phone
// while squeezing the neighbour to a sliver). Row spans likewise only matter
// once there is more than one column.
const SIZE_CLASSES: Record<string, string> = {
  '1x1': '',
  '2x1': 'md:col-span-2',
  '1x2': 'md:row-span-2',
  '2x2': 'md:col-span-2 md:row-span-2',
};

interface WidgetGridProps {
  layout: DashboardLayoutItem[]
  tenantId: string
  userId: string
  isAdmin: boolean
}

/** Positions are dense and ordered: the API stores them and the grid sorts by them. */
function normalize(layout: DashboardLayoutItem[]): DashboardLayoutItem[] {
  return [...layout]
    .sort((a, b) => a.position - b.position)
    .map((item, index) => ({ ...item, position: index }));
}

function moveItem(items: DashboardLayoutItem[], from: number, to: number): DashboardLayoutItem[] {
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (!moved) return items;
  next.splice(to, 0, moved);
  return next.map((item, index) => ({ ...item, position: index }));
}

function SortableWidget({
  item, editing, onHide, focusClass, children,
}: {
  item: DashboardLayoutItem
  editing: boolean
  onHide: (widget: string) => void
  focusClass?: string
  children: React.ReactNode
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.widget, disabled: !editing });
  const widget = getWidget(item.widget);

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(SIZE_CLASSES[item.size] ?? SIZE_CLASSES['1x1'], focusClass, 'h-full', isDragging && 'opacity-60 z-10')}
    >
      {editing && (
        <div className="flex items-center justify-between px-2 py-1 mb-1 rounded-t-lg bg-muted text-xs">
          <button
            type="button"
            className="cursor-grab touch-none p-1"
            aria-label={`Move ${widget?.name ?? item.widget}`}
            {...attributes}
            {...listeners}
          >
            <GripVertical className="w-4 h-4" />
          </button>
          <button
            type="button"
            className="p-1 text-muted-foreground hover:text-red-600"
            aria-label={`Hide ${widget?.name ?? item.widget}`}
            onClick={() => onHide(item.widget)}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {children}
    </div>
  );
}

export function WidgetGrid({ layout, tenantId, userId, isAdmin }: WidgetGridProps) {
  // #4773: the layout API already stores positions per user; this is the UI
  // that spends it. Nothing is written until the user drags, hides or adds.
  const [items, setItems] = useState<DashboardLayoutItem[]>(() => normalize(layout));
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  // A/B (#4994): A is the stored order at every width; B re-orders phones only.
  const focus = useAbFlag('ui-dashboard-focus');

  useEffect(() => { setItems(normalize(layout)); }, [layout]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const persist = async (next: DashboardLayoutItem[]) => {
    const previous = items;
    setItems(next);
    setSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/dashboard/layout', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layout: next.map((item, index) => ({ ...item, position: index })) }),
      });
    } catch {
      setItems(previous);
      toast.error('Dashboard layout could not be saved');
    } finally {
      setSaving(false);
    }
  };

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = items.findIndex((i) => i.widget === active.id);
    const to = items.findIndex((i) => i.widget === over.id);
    if (from < 0 || to < 0) return;
    void persist(moveItem(items, from, to));
  };

  const hide = (widget: string) => {
    void persist(items.filter((i) => i.widget !== widget).map((item, index) => ({ ...item, position: index })));
  };

  const add = (widget: string) => {
    const config = getWidget(widget);
    if (!config) return;
    void persist([
      ...items,
      { widget, position: items.length, size: config.defaultSize },
    ]);
  };

  const reset = async () => {
    try {
      const res = await fetchJsonOrThrow<{ layout: DashboardLayoutItem[] }>('/api/tenant/dashboard/layout', { method: 'POST' });
      setItems(normalize(res.layout ?? []));
    } catch {
      toast.error('Dashboard layout could not be reset');
    }
  };

  const available = useMemo(
    () => Object.keys(WIDGET_MAP).filter((id) => !items.some((i) => i.widget === id)),
    [items],
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-end gap-2">
        {editing && available.length > 0 && (
          <select
            aria-label="Add widget"
            value=""
            onChange={(e) => { if (e.target.value) add(e.target.value); }}
            className="px-2.5 py-1.5 rounded-lg border border-border bg-card text-xs"
          >
            <option value="">Add widget…</option>
            {available.map((id) => (
              <option key={id} value={id}>{getWidget(id)?.name ?? id}</option>
            ))}
          </select>
        )}
        {editing && (
          <button
            type="button"
            onClick={() => void reset()}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-border text-xs hover:bg-accent"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
        )}
        <button
          type="button"
          onClick={() => setEditing((e) => !e)}
          disabled={saving}
          className={cn(
            'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
            editing ? 'bg-violet-600 text-white hover:bg-violet-700' : 'border border-border hover:bg-accent',
          )}
        >
          {editing ? 'Done' : 'Customize'}
        </button>
      </div>

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={items.map((i) => i.widget)} strategy={rectSortingStrategy}>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 auto-rows-[minmax(120px,auto)]">
            {items.map((item) => {
              const Component = WIDGET_MAP[item.widget];
              const widget = getWidget(item.widget);
              if (!Component || !widget) return null;

              return (
                <SortableWidget key={item.widget} item={item} editing={editing} onHide={hide} focusClass={focusOrderClass(item.widget, focus)}>
                  <LazyWidget
                    widget={widget}
                    size={item.size}
                    tenantId={tenantId}
                    userId={userId}
                    isAdmin={isAdmin}
                    config={item.config}
                  >
                    {(props) => <Component {...props} />}
                  </LazyWidget>
                </SortableWidget>
              );
            })}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  );
}
