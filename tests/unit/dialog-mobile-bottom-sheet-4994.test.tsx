// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { AbFlagsProvider } from '@/components/shared/ab-flags-provider'

function mount(flags: Record<string, boolean>) {
  return render(
    <AbFlagsProvider flags={flags}>
      <Dialog open>
        <DialogContent>
          <DialogTitle>Hello</DialogTitle>
        </DialogContent>
      </Dialog>
    </AbFlagsProvider>
  )
}

describe('A/B: bottom-sheet dialogs on phones (#4994)', () => {
  it('renders the unchanged centred dialog when the flag is off', () => {
    mount({})
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toContain('left-[50%]')
    expect(dialog.className).not.toContain('inset-x-0')
  })

  it('anchors to the bottom on phones and returns to centred from sm: up when the flag is on', () => {
    mount({ 'ui-mobile-bottom-sheet': true })
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toContain('inset-x-0 bottom-0')
    expect(dialog.className).toContain('rounded-t-2xl')
    expect(dialog.className).toContain('sm:left-[50%]')
    expect(dialog.className).toContain('sm:translate-y-[-50%]')
  })
})
