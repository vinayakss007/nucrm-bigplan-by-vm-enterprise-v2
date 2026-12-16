/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Settings2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { cn } from '@/lib/utils';
import type { WidgetProps, DashboardLayoutItem } from '@/types/dashboard';
import { LazyWidget } from './widget-wrapper';
import { getAllWidgets, getWidget } from './widget-registry';
import { addWidget, hideWidget, reorderLayout } from './layout-edits';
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

const SIZE_CLASSES: Record<string, string> = {
  '1x1': 'col-span-1 row-span-1',
  '2x1': 'col-span-2 row-span-1',
  '1x2': 'col-span-1 row-span-2',
  '2x2': 'col-span-2 row-span-2',
};

interface WidgetGridProps {
  layout: DashboardLayoutItem[]
  tenantId: string
  userId: string
  isAdmin: boolean
}

interface SortableWidgetProps {
  item: DashboardLayoutItem
  editing: boolean
  tenantId: string
  userId: string
  isAdmin: boolean
  onHide: (widgetId: string) => void
}

function SortableWidget({ item, editing, tenantId, userId, isAdmin, onHide }: SortableWidgetProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.widget,
    disabled: !editing,
  });

  const Component = WIDGET_MAP[item.widget];
  const widget = getWidget(item.widget);
  if (!Component || !widget) return null;

  const sizeClass = SIZE_CLASSES[item.size] ?? SIZE_CLASSES['1x1'];

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
      className={cn(sizeClass, 'h-full relative group')}
    >
      {editing && (
        <>
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={`Reorder ${widget.name}`}
            className="absolute top-1.5 right-8 z-20 rounded-md border border-border bg-background/90 p-1 text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing"
          >
            <GripVertical className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onHide(item.widget)}
            aria-label={`Hide ${widget.name}`}
            className="absolute top-1.5 right-1.5 z-20 rounded-md border border-border bg-background/90 p-1 text-muted-foreground hover:text-red-600"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </>
      )}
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
    </div>
  );
}

export function WidgetGrid({ layout: initialLayout, tenantId, userId, isAdmin }: WidgetGridProps) {
  const [layout, setLayout] = useState<DashboardLayoutItem[]>(initialLayout);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const persist = async (next: DashboardLayoutItem[] | null) => {
    if (!next) return;
    const previous = layout;
    setLayout(next);
    setSaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/dashboard/layout', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layout: next }),
      });
    } catch (err) {
      setLayout(previous);
      toast.error(err instanceof Error ? err.message : 'Failed to save dashboard layout');
    } finally {
      setSaving(false);
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    void persist(reorderLayout(layout, String(active.id), String(over.id)));
  };

  const sorted = [...layout].sort((a, b) => a.position - b.position);
  const hidden = getAllWidgets().filter((widget) => !layout.some((item) => item.widget === widget.id) && (isAdmin || !widget.adminOnly));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-end gap-2">
        {editing && hidden.length > 0 && (
          <select
            aria-label="Add widget"
            defaultValue=""
            disabled={saving}
            onChange={(e) => {
              const widget = getWidget(e.target.value);
              if (!widget) return;
              void persist(addWidget(layout, { widget: widget.id, position: layout.length, size: widget.defaultSize }));
              e.currentTarget.value = '';
            }}
            className="px-3 py-1.5 text-sm rounded-md border border-border bg-background focus:outline-none focus:ring-2 focus:ring-violet-500"
          >
            <option value="" disabled>Add widget…</option>
            {hidden.map((widget) => (
              <option key={widget.id} value={widget.id}>{widget.name}</option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={() => setEditing((value) => !value)}
          disabled={saving}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md border border-border hover:bg-secondary disabled:opacity-60"
        >
          <Settings2 className="w-3.5 h-3.5" />
          {editing ? 'Done' : 'Customize'}
        </button>
      </div>

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={sorted.map((item) => item.widget)} strategy={rectSortingStrategy}>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 auto-rows-[minmax(120px,auto)]">
            {sorted.map((item) => (
              <SortableWidget
                key={item.widget}
                item={item}
                editing={editing}
                tenantId={tenantId}
                userId={userId}
                isAdmin={isAdmin}
                onHide={(widgetId) => void persist(hideWidget(layout, widgetId))}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  );
}
