/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client'

/**
 * "Start from a recipe" (#4625): the builder's entry point into
 * `FLOW_RECIPES`. Picking one installs it as a DRAFT workflow through the
 * normal create route and navigates to its canvas, so the user inspects and
 * edits it before enabling anything.
 */

import { useState } from 'react'
import { ChevronDown, Loader2, Lock, Sparkles } from 'lucide-react'
import { FLOW_RECIPES, type FlowRecipe } from '@/lib/automation/flow-recipes'
import { useModules } from '@/lib/modules/client-gate'
import { fetchJsonOrThrow } from '@/lib/fetch-json'
import { cn } from '@/lib/utils'
import toast from 'react-hot-toast'

export function WorkflowRecipePicker() {
  const { hasModule, loaded } = useModules()
  const [open, setOpen] = useState(false)
  const [installing, setInstalling] = useState<string | null>(null)

  const install = async (recipe: FlowRecipe) => {
    if (installing) return
    setInstalling(recipe.id)
    try {
      const res = await fetchJsonOrThrow<{ data: { id: string } }>('/api/tenant/workflows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipe: recipe.id }),
      })
      toast.success(`Created draft: ${recipe.name}`)
      // Full navigation is deliberate: the picker is mounted inside the builder
      // canvas, which keys its state off the `id` search param, so a reload is
      // the honest way to switch it to the workflow just created.
      window.location.assign(`/tenant/automation/builder?id=${res.data.id}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not install recipe')
    } finally {
      setInstalling(null)
    }
  }

  return (
    <div className="border-b border-border pb-3 mb-3">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between text-sm font-semibold"
      >
        <span className="flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-violet-500" />
          Start from a recipe
        </span>
        <ChevronDown className={cn('w-4 h-4 transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <ul className="mt-2 space-y-1.5">
          {FLOW_RECIPES.map(recipe => {
            const missing = loaded ? recipe.requiredModules.filter(m => !hasModule(m)) : []
            const locked = missing.length > 0
            return (
              <li key={recipe.id}>
                <button
                  type="button"
                  disabled={locked || installing !== null}
                  onClick={() => void install(recipe)}
                  title={locked ? `Requires module: ${missing.join(', ')}` : recipe.description}
                  className={cn(
                    'w-full text-left rounded-lg border border-border px-2.5 py-2 transition-colors',
                    locked ? 'opacity-50 cursor-not-allowed' : 'hover:bg-accent',
                  )}
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    {locked
                      ? <Lock className="w-3.5 h-3.5 shrink-0" />
                      : installing === recipe.id
                        ? <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                        : <Sparkles className="w-3.5 h-3.5 shrink-0 text-violet-500" />}
                    <span className="truncate">{recipe.name}</span>
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground line-clamp-2">
                    {locked ? `Requires ${missing.join(', ')}` : recipe.description}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
