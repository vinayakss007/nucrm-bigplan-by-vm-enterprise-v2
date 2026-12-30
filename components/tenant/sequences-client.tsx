/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
"use client"

import { useState } from 'react'
import { Plus, Mail, Pause, Play, Trash2, Users, TrendingUp, Edit } from 'lucide-react'
import { confirmThen } from '@/components/ui/confirm-dialog'
import { fetchJsonSafe, fetchJsonOrThrow } from '@/lib/fetch-json'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { SequenceBuilder, type Sequence } from './sequence-builder'
import { AppErrorBoundary } from '@/components/shared/error-boundary'
import { AlertTriangle } from 'lucide-react'
import toast from 'react-hot-toast'
import type { SendWindow } from '@/lib/cron/send-window'

interface SequenceListItem {
  id: string
  name: string
  description: string | null
  status: string
  created_at?: string | Date
  updated_at?: string | Date | null
  tenant_id?: string
  total_steps?: number
  total_duration_days?: number
  enrollment_count?: number
  active_count?: number
  metadata?: { send_window?: SendWindow | null } | null
}

interface EnrollmentSummary {
  id: string
  [key: string]: unknown
}

interface SequencesClientProps {
  sequences: SequenceListItem[]
  recentEnrollments: EnrollmentSummary[]
  permissions: { canView: boolean; canManage: boolean }
  tenantId: string
  userId: string
  _tenantId?: string
  _userId?: string
}

const STATUS_CONFIG = {
  draft: { label: 'Draft', color: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
  active: { label: 'Active', color: 'bg-green-100 text-green-700 dark:bg-green-900/20 dark:text-green-400' },
  paused: { label: 'Paused', color: 'bg-amber-100 text-amber-700 dark:bg-amber-900/20 dark:text-amber-400' },
  archived: { label: 'Archived', color: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400' },
}

export default function SequencesClient({ sequences, permissions, _tenantId, _userId }: SequencesClientProps) {
  const [showBuilder, setShowBuilder] = useState(false)
  const [editingSequence, setEditingSequence] = useState<SequenceListItem | null>(null)
  const [sequencesList, setSequencesList] = useState(sequences)
  const [loadError, setLoadError] = useState(false)

  const handleSaveSequence = async (sequenceData: Partial<Sequence>) => {
    const url = editingSequence 
      ? `/api/tenant/sequences/${editingSequence.id}`
      : '/api/tenant/sequences'
    
    const method = editingSequence ? 'PATCH' : 'POST'
    
    await fetchJsonOrThrow(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sequenceData),
    })
    
    // Reload sequences — a refused refresh must not wipe the list into
    // "No sequences yet" right after a successful save.
    const reloaded = await fetchJsonSafe<{ data?: SequenceListItem[] }>('/api/tenant/sequences')
    if (reloaded.status === 'aborted') return
    if (reloaded.status === 'ok') {
      setSequencesList(reloaded.data.data || [])
      setLoadError(false)
    } else {
      setLoadError(true)
      toast.error(reloaded.message || 'Failed to load sequences')
    }
    setShowBuilder(false)
    setEditingSequence(null)
  }

  const handleToggleStatus = async (sequenceId: string, currentStatus: string) => {
    const newStatus = currentStatus === 'active' ? 'paused' : 'active'
    
    try {
      await fetchJsonOrThrow(`/api/tenant/sequences/${sequenceId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update status')
      return
    }
    
    toast.success(`Sequence ${newStatus}`)
    setSequencesList(prev => prev.map(s => 
      s.id === sequenceId ? { ...s, status: newStatus } : s
    ))
  }

  const handleDeleteSequence = async (sequenceId: string) => {
    await confirmThen('Delete this sequence? This cannot be undone.', async () => {
      try {
        await fetchJsonOrThrow(`/api/tenant/sequences/${sequenceId}`, {
          method: 'DELETE',
        })
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to delete')
        return
      }
      
      toast.success('Sequence deleted')
      setSequencesList(prev => prev.filter(s => s.id !== sequenceId))
    })
  }

  if (showBuilder || editingSequence) {
    const closeBuilder = () => {
      setShowBuilder(false)
      setEditingSequence(null)
    }
    // #1075: isolate the complex sequence builder (DnD, dynamic steps). If it
    // throws, degrade to an in-place message with a way back to the list
    // instead of letting the crash bubble up to the route error.tsx and blank
    // the whole sequences page.
    return (
      <AppErrorBoundary
        fallback={
          <div className="flex flex-col items-center justify-center min-h-[400px] p-8 text-center">
            <div className="w-14 h-14 rounded-full bg-red-100 dark:bg-red-900/20 flex items-center justify-center mb-4">
              <AlertTriangle className="w-7 h-7 text-red-600" />
            </div>
            <h2 className="text-lg font-bold mb-1">The sequence builder hit a problem</h2>
            <p className="text-sm text-muted-foreground max-w-sm mb-4">
              Your other sequences are unaffected. Go back to the list and try again.
            </p>
            <Button onClick={closeBuilder}>Back to sequences</Button>
          </div>
        }
      >
        <SequenceBuilder
          sequence={editingSequence ? {
            id: editingSequence.id,
            name: editingSequence.name,
            description: editingSequence.description ?? '',
            status: (editingSequence.status as Sequence['status']),
            total_steps: editingSequence.total_steps ?? 0,
            total_duration_days: editingSequence.total_duration_days ?? 0,
            send_window: editingSequence.metadata?.send_window ?? undefined,
          } : undefined}
          onSave={handleSaveSequence}
          onCancel={closeBuilder}
        />
      </AppErrorBoundary>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold">Email Sequences</h1>
          <p className="text-sm text-muted-foreground">
            Automated drip campaigns for lead nurturing
          </p>
        </div>
        {permissions.canManage && (
          <Button onClick={() => setShowBuilder(true)}>
            <Plus className="w-4 h-4 mr-2" />
            New Sequence
          </Button>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="admin-card p-5">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs text-muted-foreground">Total Sequences</p>
            <Mail className="w-4 h-4 text-muted-foreground" />
          </div>
          <p className="text-2xl font-bold">{sequencesList.length}</p>
        </div>
        <div className="admin-card p-5">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs text-muted-foreground">Active Sequences</p>
            <Play className="w-4 h-4 text-green-600" />
          </div>
          <p className="text-2xl font-bold text-green-600">
            {sequencesList.filter(s => s.status === 'active').length}
          </p>
        </div>
        <div className="admin-card p-5">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs text-muted-foreground">Total Enrollments</p>
            <Users className="w-4 h-4 text-violet-600" />
          </div>
          <p className="text-2xl font-bold text-violet-600">
            {sequencesList.reduce((sum, s) => sum + (Number(s.enrollment_count) || 0), 0)}
          </p>
        </div>
      </div>

      {/* Sequences List */}
      <div className="space-y-3">
        {loadError && (
          <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/20 dark:text-amber-300">
            Could not load sequences, so the list below may be incomplete. Reload the page to try again.
          </div>
        )}
        {sequencesList.length === 0 ? (
          <div className="admin-card p-6 sm:p-12 text-center" role={loadError ? 'alert' : undefined}>
            <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mx-auto mb-4">
              <Mail className="w-8 h-8 text-muted-foreground" />
            </div>
            <h4 className="text-sm font-semibold mb-1">{loadError ? 'Sequences could not be loaded.' : 'No sequences yet'}</h4>
            <p className="text-sm text-muted-foreground mb-4">
              Create your first email sequence to start nurturing leads automatically
            </p>
            {permissions.canManage && (
              <Button onClick={() => setShowBuilder(true)}>
                <Plus className="w-4 h-4 mr-2" />
                Create Sequence
              </Button>
            )}
          </div>
        ) : (
          sequencesList.map((sequence) => {
            const statusCfg = STATUS_CONFIG[sequence.status as keyof typeof STATUS_CONFIG]
            
            return (
              <div key={sequence.id} className="admin-card p-5">
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-2">
                      <h3 className="font-semibold">{sequence.name}</h3>
                      <Badge className={cn('text-xs', statusCfg.color)}>
                        {statusCfg.label}
                      </Badge>
                    </div>
                    {sequence.description && (
                      <p className="text-sm text-muted-foreground mb-3">
                        {sequence.description}
                      </p>
                    )}
                    <div className="flex items-center gap-4 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <Mail className="w-3 h-3" />
                        {sequence.total_steps} steps
                      </span>
                      <span className="flex items-center gap-1">
                        <TrendingUp className="w-3 h-3" />
                        {sequence.total_duration_days} days
                      </span>
                      <span className="flex items-center gap-1">
                        <Users className="w-3 h-3" />
                        {sequence.enrollment_count} enrolled
                      </span>
                    </div>
                  </div>
                  
                  <div className="flex items-center gap-2">
                    {permissions.canManage && sequence.status !== 'archived' && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleToggleStatus(sequence.id, sequence.status)}
                      >
                        {sequence.status === 'active' ? (
                          <Pause className="w-3.5 h-3.5 mr-1.5" />
                        ) : (
                          <Play className="w-3.5 h-3.5 mr-1.5" />
                        )}
                        {sequence.status === 'active' ? 'Pause' : 'Resume'}
                      </Button>
                    )}
                    {permissions.canManage && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setEditingSequence(sequence)}
                        >
                          <Edit className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleDeleteSequence(sequence.id)}
                          className="text-red-600 hover:text-red-700"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
