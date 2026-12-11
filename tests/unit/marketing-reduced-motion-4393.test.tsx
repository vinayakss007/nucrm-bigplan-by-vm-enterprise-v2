// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MagneticButton, TiltCard } from '@/components/marketing/reveal'

const stubMatchMedia = (matches: boolean) => {
  window.matchMedia = (() => ({ matches })) as typeof window.matchMedia
}

afterEach(() => {
  cleanup()
})

describe('marketing pointer motion respects prefers-reduced-motion (#4393)', () => {
  it('does not pull a MagneticButton toward the cursor for reduced-motion users', async () => {
    stubMatchMedia(true)
    const { container } = render(
      <MagneticButton>
        <button type="button">Start free</button>
      </MagneticButton>,
    )
    const wrapper = container.firstElementChild as HTMLElement
    const resting = wrapper.style.transform

    fireEvent.mouseMove(wrapper, { clientX: 120, clientY: 60 })
    // Give any rAF-scheduled offset a chance to land, then assert nothing moved.
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(wrapper.style.transform).toBe(resting)
  })

  it('still pulls a MagneticButton toward the cursor when reduced motion is off', async () => {
    stubMatchMedia(false)
    const { container } = render(
      <MagneticButton>
        <button type="button">Start free</button>
      </MagneticButton>,
    )
    const wrapper = container.firstElementChild as HTMLElement
    const resting = wrapper.style.transform

    fireEvent.mouseMove(wrapper, { clientX: 120, clientY: 60 })

    await waitFor(() => expect(wrapper.style.transform).not.toBe(resting))
    expect(wrapper.style.transform).toMatch(/translate\(-?[\d.]+px, -?[\d.]+px\)/)
  })

  it('does not tilt a TiltCard for reduced-motion users', async () => {
    stubMatchMedia(true)
    const { container } = render(<TiltCard glare={false}>Card body</TiltCard>)
    const card = container.querySelector('.mk-tilt') as HTMLElement
    // jsdom reports a 0x0 rect, which would make the tilt angle Infinity and
    // CSSOM would drop the whole transform — give the handler a real box.
    card.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0 }) as DOMRect
    expect(card.style.transform).toBe('')

    fireEvent.mouseMove(card, { clientX: 50, clientY: 50 })
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(card.style.transform).toBe('')
  })

  it('still tilts a TiltCard when reduced motion is off', async () => {
    stubMatchMedia(false)
    const { container } = render(<TiltCard glare={false}>Card body</TiltCard>)
    const card = container.querySelector('.mk-tilt') as HTMLElement
    card.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0 }) as DOMRect

    fireEvent.mouseMove(card, { clientX: 50, clientY: 50 })

    await waitFor(() => expect(card.style.transform).toContain('perspective(800px)'))
  })
})
