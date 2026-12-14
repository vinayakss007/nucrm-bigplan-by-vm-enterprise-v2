// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { render } from '@testing-library/react'
import { CheckSquare, Plus } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'
import { BulkActionBar } from '@/components/ui/bulk-action-bar'
import { SequenceBuilder, type Sequence } from '@/components/tenant/sequence-builder'

const LONG_TITLE = 'A'.repeat(120) + '-' + 'B'.repeat(120)

describe('mobile batch 4 (#4439)', () => {
  it('forces 16px form controls on small screens and restores min-width:0', () => {
    const globals = readFileSync('app/globals.css', 'utf8')
    const mobileBlock = globals.slice(globals.indexOf('@media (max-width: 640px)'))
    expect(mobileBlock).toContain('input, select, textarea { font-size: 16px !important; }')
    expect(globals).toContain('input, select, textarea { min-width: 0; }')
  })

  it('caps + wraps BulkActionBar at phone viewport width', () => {
    const { container } = render(
      <BulkActionBar
        selectedCount={4}
        onClear={vi.fn()}
        actions={[
          { label: 'Mark read', icon: CheckSquare, onClick: vi.fn() },
          { label: 'Add tag', icon: Plus, onClick: vi.fn() },
          { label: 'Assign owner', icon: Plus, onClick: vi.fn() },
          { label: 'Export selected', icon: Plus, onClick: vi.fn() },
          { label: 'Delete selected', icon: Plus, variant: 'danger', onClick: vi.fn() },
        ]}
      />,
    )

    const bar = container.querySelector('.fixed')!.firstElementChild!
    expect(bar.classList.contains('flex-wrap')).toBe(true)
    expect(bar.classList.contains('max-w-[calc(100vw-2rem)]')).toBe(true)
    expect(bar.classList.contains('justify-center')).toBe(true)
  })

  it('allows long sequence titles to truncate without squeezing actions', () => {
    const sequence: Sequence = {
      id: 'seq-1',
      name: 'Mobile',
      description: '',
      status: 'draft',
      total_steps: 1,
      total_duration_days: 1,
      steps: [{ id: 'step-1', step_number: 1, type: 'email', subject: LONG_TITLE }],
    }
    const { container } = render(<SequenceBuilder sequence={sequence} onSave={vi.fn(async () => {})} onCancel={vi.fn()} />)

    const titleBlock = [...container.querySelectorAll('.flex-1.min-w-0')].find(el => el.textContent?.includes('Step 1'))
    expect(titleBlock).toBeTruthy()
    const titleRow = titleBlock!.firstElementChild!
    expect(titleRow.classList.contains('min-w-0')).toBe(true)
    const title = [...titleRow.querySelectorAll('span')].find(el => el.textContent === LONG_TITLE)
    expect(title).toBeTruthy()
    expect(title!.classList.contains('truncate')).toBe(true)
    expect(title!.classList.contains('min-w-0')).toBe(true)
    expect(title!.classList.contains('max-w-md')).toBe(true)
  })
})
