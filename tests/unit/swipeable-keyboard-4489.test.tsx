// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Swipeable } from '@/components/ui/swipeable'

const edit = vi.fn()

function mount() {
  return render(
    <Swipeable rightActions={[{ label: 'Edit', color: 'text-white', bg: 'bg-violet-500', onClick: edit }]}>
      <div>card</div>
    </Swipeable>
  )
}

describe('swipe actions are keyboard operable (#4489)', () => {
  it('renders each action as a named button, not a clickable div', () => {
    mount()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
  })

  it('reveals the rail while the action has focus and hides it after', () => {
    mount()
    const button = screen.getByRole('button', { name: 'Edit' })
    const rail = button.parentElement as HTMLElement
    // Nothing is swiped: the rail is closed and zero-width.
    expect(rail.style.width).toBe('0px')
    fireEvent.focus(button)
    expect(rail.style.width).toBe('80px')
    fireEvent.blur(button)
    expect(rail.style.width).toBe('0px')
  })

  it('still runs the action on click', () => {
    edit.mockClear()
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(edit).toHaveBeenCalledTimes(1)
  })
})
