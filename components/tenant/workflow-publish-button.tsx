/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client'

import { useState } from 'react'
import { Loader2, Upload } from 'lucide-react'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/button'
import { fetchJsonOrThrow } from '@/lib/fetch-json'

/**
 * Publishes the current canvas (#4758): freezes it into the workflow's
 * published snapshot and activates the workflow. Extracted from the builder so
 * its size ratchet keeps room.
 */
export function WorkflowPublishButton({ workflowId }: { workflowId?: string }) {
  const [publishing, setPublishing] = useState(false)

  const publish = async () => {
    if (!workflowId) {
      toast.error('Save the workflow first')
      return
    }
    setPublishing(true)
    try {
      const data = await fetchJsonOrThrow<{ data: { version: number } }>(
        `/api/tenant/workflows/${workflowId}/publish`,
        { method: 'POST' },
      )
      toast.success(`Published version ${data.data.version}`)
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to publish workflow')
    } finally {
      setPublishing(false)
    }
  }

  return (
    <Button variant="outline" size="sm" onClick={publish} disabled={publishing || !workflowId}>
      {publishing ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Upload className="w-4 h-4 mr-1" />}
      Publish
    </Button>
  )
}
