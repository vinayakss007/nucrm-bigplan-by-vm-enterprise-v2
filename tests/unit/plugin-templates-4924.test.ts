/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PLUGIN_TEMPLATES } from '@/lib/plugins/templates'
import type { PluginAuthType } from '@/lib/plugins/types'

const AUTH_TYPES: PluginAuthType[] = [
  'bearer',
  'basic',
  'api_key_header',
  'api_key_query',
  'oauth2_client_credentials',
  'oauth2_authorization_code',
  'none',
]

describe('plugin template catalogue (#4924)', () => {
  it('has unique ids and https base URLs', () => {
    const ids = PLUGIN_TEMPLATES.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const template of PLUGIN_TEMPLATES) {
      expect(template.baseUrl, template.id).toMatch(/^https:\/\//)
    }
  })

  it('offers at least one action per template, with unique action ids', () => {
    for (const template of PLUGIN_TEMPLATES) {
      expect(template.actions.length, template.id).toBeGreaterThan(0)
      const ids = template.actions.map((a) => a.id)
      expect(new Set(ids).size, template.id).toBe(ids.length)
    }
  })

  it('uses declared auth types and covers the connectors the suite advertises', () => {
    for (const template of PLUGIN_TEMPLATES) {
      expect(AUTH_TYPES, `${template.id}:${template.authType}`).toContain(template.authType)
    }
    expect(PLUGIN_TEMPLATES.map((t) => t.id)).toEqual(
      expect.arrayContaining(['generic-rest', 'hubspot', 'slack', 'airtable', 'notion', 'google-sheets', 'resend', 'zendesk'])
    )
  })

  it('the page reads the catalogue instead of carrying literals', () => {
    const page = readFileSync('app/tenant/plugins/page.tsx', 'utf8')
    expect(page).toContain("from '@/lib/plugins/templates'")
    expect(page).not.toContain('stripe-style')
  })
})
