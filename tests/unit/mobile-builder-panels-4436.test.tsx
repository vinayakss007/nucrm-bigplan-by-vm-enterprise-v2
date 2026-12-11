// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('@/lib/fetch-json', () => ({ fetchJsonOrThrow: vi.fn(async () => ({})), fetchJsonSafe: vi.fn(async () => ({ status: 'error' })) }))
vi.mock('@/components/tenant/use-undo-redo', () => ({
  useUndoRedo: () => ({ canUndo: false, canRedo: false, pushState: vi.fn(), undo: vi.fn(), redo: vi.fn(), reset: vi.fn() }),
}))
vi.mock('@/lib/client-logger', () => ({ clientLogError: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@xyflow/react', () => ({
  ReactFlow: ({ onNodeClick }: { onNodeClick?: (event: unknown, node: { id: string }) => void }) => (
    <button type="button" data-testid="node-click" onClick={() => onNodeClick?.(null, { id: 'n1' })}>node</button>
  ),
  Background: () => null,
  Controls: () => null,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Position: { Bottom: 'bottom', Top: 'top', Left: 'left', Right: 'right' },
  BackgroundVariant: { Dots: 'dots' },
  useNodesState: () => [[], vi.fn(), vi.fn()],
  useEdgesState: () => [[], vi.fn(), vi.fn()],
}))

import WorkflowBuilder from '@/components/tenant/workflow-builder'
import EmailBuilder from '@/components/tenant/email-builder/email-builder'
import { createBlock } from '@/components/tenant/email-builder/blocks'

describe('mobile builder panels (#4436)', () => {
  it('workflow palette + config become overlays and canvas remains shrinkable below lg', () => {
    const { container } = render(<WorkflowBuilder />)
    const root = container.querySelector('.flex.flex-1.overflow-hidden')
    expect(root).not.toBeNull()
    expect(root!.classList.contains('min-w-0')).toBe(true)

    const palette = [...root!.children].find(el => el.textContent?.includes('Node Palette'))
    expect(palette).toBeTruthy()
    expect(palette!.classList.contains('absolute')).toBe(true)
    expect(palette!.classList.contains('shadow-xl')).toBe(true)
    expect(palette!.classList.contains('lg:static')).toBe(true)

    const canvas = palette!.nextElementSibling
    expect(canvas).not.toBeNull()
    expect(canvas!.classList.contains('min-w-0')).toBe(true)

    fireEvent.click(container.querySelector('[data-testid="node-click"]')!)
    const panel = [...root!.children].find(el => el.textContent?.includes('Node Config'))
    expect(panel).toBeTruthy()
    expect(panel!.classList.contains('absolute')).toBe(true)
    expect(panel!.classList.contains('shadow-xl')).toBe(true)
    expect(panel!.classList.contains('lg:static')).toBe(true)
    expect(panel!.classList.contains('w-72')).toBe(true)
  })

  it('email palette/canvas/properties stack below lg; full width; mobile canvas p-4', () => {
    const block = createBlock('heading')
    const { container } = render(<EmailBuilder initialBlocks={[block]} />)
    const root = container.querySelector('.min-h-\\[500px\\]')
    expect(root).not.toBeNull()
    expect(root!.classList.contains('flex-col')).toBe(true)
    expect(root!.classList.contains('lg:flex-row')).toBe(true)

    const palette = root!.children[0]!
    expect(palette.classList.contains('w-full')).toBe(true)
    expect(palette.classList.contains('lg:w-44')).toBe(true)

    const canvas = root!.children[1]!
    expect(canvas.classList.contains('min-w-0')).toBe(true)
    const canvasSurface = canvas.firstElementChild
    expect(canvasSurface!.classList.contains('p-4')).toBe(true)
    expect(canvasSurface!.classList.contains('lg:p-6')).toBe(true)

    fireEvent.click(canvas.querySelector('.group.relative')!)
    const properties = root!.children[2]!
    expect(properties.classList.contains('w-full')).toBe(true)
    expect(properties.classList.contains('lg:w-56')).toBe(true)
  })
})
