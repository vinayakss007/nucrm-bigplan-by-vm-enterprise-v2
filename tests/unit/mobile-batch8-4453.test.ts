/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1
const sliceBetween = (source: string, from: string, to: string) =>
  source.slice(source.indexOf(from), source.indexOf(to))

describe('mobile batch 8 (#4453)', () => {
  it('overlays workflow-builder panels below md instead of crushing the canvas', () => {
    const source = read('components/tenant/workflow-builder.tsx')

    // Relative container so the absolute panels anchor to the builder area.
    expect(source).toContain('flex flex-1 overflow-hidden relative')

    const palette = sliceBetween(source, '{/* Palette Sidebar */}', '{/* Canvas */}')
    expect(palette).not.toBe('')
    expect(palette).toContain('max-w-[70vw]')
    expect(palette).toContain('max-md:absolute max-md:left-0')
    expect(palette).toContain('max-md:shadow-xl')

    // Node-config panel mirrors it on the right edge.
    expect(source).toContain('max-w-[85vw]')
    expect(source).toContain('max-md:absolute max-md:right-0')

    // Canvas can actually shrink at phone widths.
    const canvas = sliceBetween(source, '{/* Canvas */}', '<ReactFlow')
    expect(canvas).toContain('flex-1 min-w-0')
  })

  it('stacks the email builder below lg instead of a crushing three-column row', () => {
    const source = read('components/tenant/email-builder/email-builder.tsx')

    expect(source).toContain('flex flex-col lg:flex-row gap-4 min-h-[500px]')
    expect(source).toContain('w-full lg:w-44 shrink-0')
    expect(source).toContain('w-full lg:w-56 shrink-0')
    // Canvas padding relaxes on phones.
    expect(source).toContain('min-h-[400px] p-4 sm:p-6')
  })

  it('scrolls deal detail tabs and keeps the deal title from pushing actions off-screen', () => {
    const source = read('components/tenant/deal-detail-client.tsx')

    const header = sliceBetween(source, '{/* Header */}', '{/* Stats */}')
    expect(header).toContain('flex items-center gap-4 min-w-0')
    expect(header).toContain('<h1 className="text-xl font-bold break-words min-w-0">{deal.title}</h1>')

    const tabs = sliceBetween(source, '{/* Tabs */}', '{/* Tab Content */}')
    expect(tabs).not.toBe('')
    expect(tabs).toContain('border-b border-border overflow-x-auto')
    expect(count(tabs, 'shrink-0 whitespace-nowrap')).toBe(1)
  })

  it('wraps lead/project/task detail titles inside min-w-0 containers', () => {
    expect(read('components/tenant/lead-detail-client.tsx')).toContain(
      '<h1 className="text-2xl font-bold break-words min-w-0">{lead.first_name} {lead.last_name}</h1>',
    )

    const project = read('components/tenant/project-detail-client.tsx')
    expect(project).toContain('<div className="space-y-2 min-w-0">')
    expect(project).toContain('<h1 className="text-2xl font-bold break-words">{project.name}</h1>')

    const task = read('components/tenant/task-detail-client.tsx')
    expect(task).toContain('<div className="min-w-0">')
    expect(task).toContain("cn('text-xl font-bold break-words'")
  })
})
