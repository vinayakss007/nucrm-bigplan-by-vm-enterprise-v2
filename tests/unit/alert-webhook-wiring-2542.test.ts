/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

/**
 * #2542 / PP-034: Alertmanager was configured to call a webhook receiver that
 * nothing ran, on an address that did not resolve. These pins make the wiring
 * one fact: the receiver is a compose service, it is reachable in-network, and
 * it is not published to the host.
 */
describe('the Alertmanager webhook receiver actually runs (#2542)', () => {
  const compose = read('deploy/docker-compose.production.yml')
  const alertmanager = read('deploy/monitoring/alertmanager/alertmanager.yml')
  const receiver = read('deploy/monitoring/alert-webhook.py')

  it('is a compose service with the script mounted and a log volume', () => {
    expect(compose).toContain('alert-webhook:')
    expect(compose).toContain('./monitoring/alert-webhook.py:/app/alert-webhook.py:ro')
    expect(compose).toContain('alertwebhooklogs:/var/log/nucrm')
    expect(compose).toContain('alertwebhooklogs:')
  })

  it('is not published to the host', () => {
    const block = compose.slice(compose.indexOf('  alert-webhook:'))
    const nextService = block.indexOf('\n  alertmanager:')
    expect(nextService).toBeGreaterThan(0)
    expect(block.slice(0, nextService)).not.toContain('ports:')
  })

  it('is the receiver Alertmanager dials, in-network', () => {
    expect(alertmanager).not.toContain('host.docker.internal:9095')
    expect(alertmanager.match(/url: "http:\/\/alert-webhook:9095\/webhook"/g)).toHaveLength(2)
  })

  it('writes to a configurable log path inside its volume', () => {
    expect(receiver).toContain('os.environ.get("ALERT_LOG_FILE"')
    expect(compose).toContain('ALERT_LOG_FILE=/var/log/nucrm/alerts.jsonl')
  })

  it('can page Slack when the owner configures it, without failing the webhook', () => {
    expect(receiver).toContain('def forward_to_slack')
    expect(receiver).toContain('urllib.request')
    const block = compose.slice(compose.indexOf('  alert-webhook:'))
    const nextService = block.indexOf('\n  alertmanager:')
    expect(block.slice(0, nextService)).toContain('SLACK_WEBHOOK_URL=${SLACK_WEBHOOK_URL:-}')
  })
})
