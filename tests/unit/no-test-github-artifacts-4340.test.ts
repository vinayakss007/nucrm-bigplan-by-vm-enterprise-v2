/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #4340 / #2128: automated test runs must never file real GitHub issues.
 * `logError` testMode only diverted the DB row; `forwardToGitHubIssue` passed
 * an explicit `config` when `GITHUB_ISSUES_TOKEN`+repo were set, bypassing
 * `fileErrorIssue`'s test-mode return. `forwardToGitHubIssue` now early-
 * returns in `VITEST==='true'` / `NODE_ENV==='test'`. Full rendered context
 * (merged #4341 + #4348) applies to PRODUCTION logs, not test artifacts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

let githubPosts: string[] = []
const realFetch = globalThis.fetch

beforeEach(() => {
  githubPosts = []
  process.env['GITHUB_ISSUES_TOKEN'] = 'ghp_test_token'
  process.env['GITHUB_ISSUES_REPO'] = 'owner/repo'
  process.env['VITEST'] = 'true'
  globalThis.fetch = vi.fn(async (input: unknown, init?: { method?: string }) => {
    const url = String(input)
    if (url.includes('api.github.com') && (init?.method ?? 'GET') === 'POST') githubPosts.push(url)
    return { ok: true, status: 201, json: async () => ({}), headers: new Map() } as unknown as Response
  }) as typeof fetch
})
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks() })

describe('#4340 no test artifacts to GitHub', () => {
  it('logError in test mode does not create a GitHub issue even with GITHUB_ISSUES_TOKEN + repo', async () => {
    const { logError } = await import('@/lib/errors-server')
    await logError({ error: new Error('real failure'), context: 'test' })
    await new Promise((r) => setTimeout(r, 50))
    const githubIssuePosts = githubPosts.filter((u) => u.includes('/issues'))
    expect(githubIssuePosts).toEqual([])
  })

  it('same in NODE_ENV=test', async () => {
    process.env['VITEST'] = ''
    process.env['NODE_ENV'] = 'test'
    const { logError } = await import('@/lib/errors-server')
    await logError({ error: new Error('boom'), context: 'ctx' })
    expect(githubPosts.filter((u) => u.includes('/issues'))).toEqual([])
  })
})
