/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/** Build memory: `npm run build` `Running TypeScript` needs >Node ~2GB; Docker ARG can't be empty. */
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

describe('Docker build NODE_OPTIONS', () => {
  const df = readFileSync('Dockerfile', 'utf8')

  it('ARG NODE_OPTIONS defaults to `--max-old-space-size=8192`, not empty', () => {
    expect(df).toContain('ARG NODE_OPTIONS="--max-old-space-size=8192"')
    expect(df).not.toMatch(/ARG NODE_OPTIONS=""/)
  })

  it('builder passes NODE_OPTIONS into `npm run build`, CI uses 8192', () => {
    expect(df).toContain('NODE_OPTIONS="$NODE_OPTIONS"')
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
    expect(ci).toContain('--max-old-space-size=8192')
  })

  it('runner `ENV NODE_OPTIONS=2048` is runtime, distinct from build `ARG`', () => {
    expect(df).toContain('ENV NODE_OPTIONS="--max-old-space-size=2048"')
  })
})
