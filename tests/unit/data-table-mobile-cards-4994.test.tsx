// @vitest-environment jsdom
/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4994 A/B: `ui-mobile-table-cards`.
 *
 * A is the table every list page renders today. B adds one card per row below
 * `md` while keeping the table from `md` up. These assertions pin that A is
 * untouched when the flag is off and that B is purely additive when it is on
 * (the table still renders; jsdom does not apply the media query).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { AbFlagsProvider } from '@/components/shared/ab-flags-provider'
import { DataTable, type ColumnDef } from '@/components/ui/data-table'

interface Person {
  id: string
  name: string
  age: number
}

const PEOPLE: Person[] = [
  { id: 'p1', name: 'Charlie', age: 30 },
  { id: 'p2', name: 'Alice', age: 25 },
]

const columns: ColumnDef<Person, Person>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'age', header: 'Age' },
]

// @tanstack/react-virtual builds a ResizeObserver on mount, and jsdom has none.
beforeAll(() => {
  const g = globalThis as typeof globalThis & { ResizeObserver?: typeof ResizeObserver }
  if (!g.ResizeObserver) {
    class Obs {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    g.ResizeObserver = Obs as unknown as typeof ResizeObserver
  }
})

const mount = (flags: Record<string, boolean>) =>
  render(
    <AbFlagsProvider flags={flags}>
      <DataTable columns={columns} data={PEOPLE} />
    </AbFlagsProvider>
  )

describe('A/B: mobile table cards (#4994)', () => {
  it('renders only the table when the flag is off', () => {
    mount({})
    expect(screen.getAllByText('Charlie')).toHaveLength(1)
    expect(screen.getAllByText('Age')).toHaveLength(1) // the header only
  })

  it('adds one card per row when the flag is on, keeping the table', () => {
    mount({ 'ui-mobile-table-cards': true })
    expect(screen.getAllByText('Charlie')).toHaveLength(2) // card + table cell
    expect(screen.getAllByText('Age')).toHaveLength(1 + PEOPLE.length) // header + one label per card
  })
})
