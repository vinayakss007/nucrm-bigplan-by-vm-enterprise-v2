/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, memo, useMemo } from 'react';
import useSWR from 'swr';
import {
  DndContext, DragOverlay, closestCorners, KeyboardSensor,
  PointerSensor, TouchSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent
} from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  GripVertical, ArrowLeft, CheckSquare, User, Calendar, LinkIcon
} from 'lucide-react';
import { cn, formatRelativeTime } from '@/lib/utils';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import Link from 'next/link';

interface Task {
  id: string;
  title: string;
  description: string | null;
  priority: string;
  status: string;
  dueDate: string | null;
  due_date: string | null;
  assignedTo: string | null;
  assignee_name: string | null;
  contactId: string | null;
  firstName: string | null;
  lastName: string | null;
  first_name: string | null;
  last_name: string | null;
  created_at: string;
}

interface Column {
  id: string;
  name: string;
  color: string;
}

const COLUMNS: Column[] = [
  { id: 'pending', name: 'Pending', color: 'bg-slate-400' },
  { id: 'in_progress', name: 'In Progress', color: 'bg-blue-400' },
  { id: 'on_hold', name: 'On Hold', color: 'bg-amber-400' },
  { id: 'deferred', name: 'Deferred', color: 'bg-purple-400' },
  { id: 'completed', name: 'Completed', color: 'bg-emerald-400' },
  { id: 'cancelled', name: 'Cancelled', color: 'bg-red-400' },
];

const PRIORITY_COLORS: Record<string, string> = {
  urgent: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  high: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400',
  medium: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  low: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
};

const TaskCard = memo(function TaskCard({ task, isDragging }: { task: Task; isDragging?: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: task.id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const dueDate = task.dueDate || task.due_date;
  // #4227 hydration: `new Date()` in render differs server vs client. Render
  // overdue=false on first paint, compute after mount so SSR HTML === hydration.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => { setNow(Date.now()); }, []);
  const isOverdue = dueDate && now !== null ? new Date(dueDate).getTime() < now : false;
  const contactName = [task.firstName || task.first_name, task.lastName || task.last_name].filter(Boolean).join(' ') || null;
  const assigneeName = task.assignee_name || null;

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      className={cn(
        'admin-card p-3 cursor-grab active:cursor-grabbing group hover:border-violet-300 transition-all',
        isDragging && 'opacity-50 shadow-lg rotate-2'
      )}
    >
      <div className="flex items-start gap-2 mb-2">
        <button {...listeners} className="mt-0.5 p-0.5 -ml-1 text-muted-foreground touch-manipulation max-md:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 transition-opacity cursor-grab" aria-label="Drag to reorder">
          <GripVertical className="w-3 h-3" />
        </button>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium line-clamp-2">{task.title}</p>
          <span className={cn('inline-block mt-1 text-[11px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full', PRIORITY_COLORS[task.priority] || PRIORITY_COLORS['medium'])}>
            {task.priority}
          </span>
        </div>
      </div>

      <div className="space-y-1 text-xs text-muted-foreground">
        {dueDate && (
          <p className={cn('flex items-center gap-1', isOverdue && task.status !== 'completed' && 'text-red-500 font-medium')}>
            <Calendar className="w-3 h-3" /> {now !== null ? formatRelativeTime(dueDate) : '—'}
          </p>
        )}
        {assigneeName && (
          <p className="flex items-center gap-1">
            <User className="w-3 h-3" /> {assigneeName}
          </p>
        )}
        {contactName && (
          <p className="flex items-center gap-1">
            <LinkIcon className="w-3 h-3" /> {contactName}
          </p>
        )}
      </div>
    </div>
  );
});

const TaskColumn = memo(function TaskColumn({ column, tasks }: { column: Column; tasks: Task[] }) {
  return (
    <div className="flex-shrink-0 w-72">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <div className={cn('w-3 h-3 rounded-full', column.color)} />
          <span className="text-sm font-semibold">{column.name}</span>
          <span className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded-full">{tasks.length}</span>
        </div>
      </div>

      <div className="space-y-2 min-h-[200px]">
        <SortableContext items={tasks.map(t => t.id)} strategy={verticalListSortingStrategy}>
          {tasks.map(task => (
            <TaskCard key={task.id} task={task} />
          ))}
        </SortableContext>

        {tasks.length === 0 && (
          <div className="h-32 border-2 border-dashed border-border rounded-lg flex items-center justify-center text-muted-foreground text-xs">
            No tasks
          </div>
        )}
      </div>
    </div>
  );
});

export default function TasksKanbanPage() {
  const [activeId, setActiveId] = useState<string | null>(null);
  const { data: res, isLoading, mutate, error: tasksErr } = useSWR('/api/tenant/tasks');
  const [tasks, setTasks] = useState<Task[]>([]);
  const loading = isLoading && tasks.length === 0;
  // #2849: this read answered nothing, which is not the same as the workspace
  // having no tasks. SWR's error is an Error OBJECT — inlining it as a React
  // child is the crash `leaderboards-client.tsx:54-56` records, so derive a
  // string here and hand the board a failure state instead of empty columns.
  const tasksUnread = tasksErr ? (tasksErr instanceof Error ? tasksErr.message : String(tasksErr)) : null;
  // #2872: SWR keeps `data` when a revalidation of a read that already succeeded fails, and both
  // the stat row and the board below keyed off the flag alone. handleDragEnd PATCHes, then calls
  // `mutate()` on success — so a refused revalidation replaced a board the operator had just moved
  // a card on with an outage card, and dashed four counts it could still make. A list that never
  // answered is `failed`; a list that answered and then refused is `stale`, and stays on screen.
  const failed = Boolean(tasksErr) && !res;
  const stale = Boolean(tasksErr) && Boolean(res);

  useEffect(() => {
    if (res?.data) {
      setTasks(res.data as Task[]);
    }
  }, [res]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor)
  );

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(event.active.id as string);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveId(null);

    if (!over) return;

    const activeTask = tasks.find(t => t.id === active.id);
    if (!activeTask) return;

    let newStatus = over.id as string;

    // If dropped on another task, use that task's status
    const overTask = tasks.find(t => t.id === over.id);
    if (overTask) {
      newStatus = overTask.status;
    }

    // Check if it's a valid column status
    const validStatuses = COLUMNS.map(c => c.id);
    if (!validStatuses.includes(newStatus)) return;

    if (activeTask.status === newStatus) return;

    // Optimistic update
    setTasks(prev => prev.map(t => t.id === activeTask.id ? { ...t, status: newStatus } : t));

    try {
      await fetchJsonOrThrow(`/api/tenant/tasks/${activeTask.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });

      toast.success(`Task moved to ${COLUMNS.find(c => c.id === newStatus)?.name}`);
      mutate();
    } catch (err) {
      setTasks(prev => prev.map(t => t.id === activeTask.id ? { ...t, status: activeTask.status } : t));
      toast.error(err instanceof Error ? err.message : 'Failed to update task');
    }
  };

  const tasksByStatus = useMemo(() => {
    const map: Record<string, Task[]> = {};
    for (const col of COLUMNS) map[col.id] = tasks.filter(t => t.status === col.id);
    return map;
  }, [tasks]);
  const activeTask = activeId ? tasks.find(t => t.id === activeId) : null;

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Link href="/tenant/tasks" aria-label="Back to tasks" className="text-muted-foreground hover:text-foreground transition-colors">
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <h1 className="text-lg sm:text-xl font-bold flex items-center gap-2">
              <CheckSquare className="w-5 h-5 text-violet-600" />
              Task Board
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-muted-foreground">Drag tasks between columns to update status</p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/tenant/tasks"
            className="flex items-center gap-1.5 px-3 py-2 border border-border rounded-lg hover:bg-accent text-xs sm:text-sm font-medium"
          >
            List View
          </Link>
          <Link
            href="/tenant/tasks?create=1"
            className="flex items-center gap-1.5 px-3 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700 text-xs sm:text-sm font-medium"
          >
            + New Task
          </Link>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {COLUMNS.map(col => (
          <div key={col.id} className="admin-card p-3">
            <div className="flex items-center gap-2">
              <div className={cn('w-3 h-3 rounded-full', col.color)} />
              <p className="text-xs text-muted-foreground">{col.name}</p>
            </div>
            <p className="text-lg font-bold mt-1">{failed ? '—' : tasksByStatus[col.id]?.length || 0}</p>
          </div>
        ))}
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh, so the columns below are the last read (${tasksUnread}). A card you just moved may not be where the server has it.`}
          onRetry={() => void mutate()}
        />
      )}

      {/* Kanban Board */}
      {failed ? (
        <InlineErrorState
          message={`The task list did not load (${tasksUnread}). "No tasks" would mean this workspace has none — this means the request never answered.`}
          onRetry={() => void mutate()}
        />
      ) : loading ? (
        <div className="flex items-center justify-center h-48">
          <div className="animate-spin w-6 h-6 border-2 border-violet-600 border-t-transparent rounded-full" />
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCorners}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <DragOverlay>
            {activeTask ? <TaskCard task={activeTask} isDragging /> : null}
          </DragOverlay>

          <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-4 -mx-4 px-4 sm:-mx-0 sm:px-0 scrollbar-thin">
            {COLUMNS.map(column => (
              <TaskColumn
                key={column.id}
                column={column}
                tasks={tasksByStatus[column.id] || []}
              />
            ))}
          </div>
        </DndContext>
      )}
    </div>
  );
}
