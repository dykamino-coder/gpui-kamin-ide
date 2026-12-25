import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

// This indexes synthetic browser checks only. A real image and live upstream
// require separate evidence. Never promote a smoke pass into a live result.
export const fixtureGroups = Object.freeze({
  'message-display': 'message-display', 'sdk-drafts': 'sdk-engines', 'sdk-progress': 'sdk-engines',
  files: 'files', preview: 'preview', interaction: 'interaction', terminal: 'terminal', catalog: 'catalog', hooks: 'hooks',
  plugins: 'plugins', agents: 'agents', attachments: 'attachments', 'console-flow': 'console-flow',
  preferences: 'preferences', 'task-history': 'task-history',
  'session-events': 'session-events', elicitation: 'elicitation', resync: 'resync', 'draft-contract': 'draft-contract', 'queue-dismiss': 'queue-dismiss', 'history-pages': 'history-pages',
  'model-labels': 'model-labels', 'chat-images': 'chat-images',
  'core-tool': 'core-tools', lsp: 'lsp', 'mcp-browser': 'mcp-browser', monitor: 'monitors',
  'session-delete': 'composer-drafts', 'session-restart': 'session-restart',
})

export function fixtureIndex(reports, supported, env) {
  const { BRIDGEWEB_ACC_SOURCE: source, BRIDGEWEB_ACC_RUN: run } = env
  const sourceDirty = env.BRIDGEWEB_ACC_SOURCE_DIRTY !== '0'
  assert.ok(/^[a-f0-9]{40}$/.test(source) && run, 'Missing fixture identity')
  const browserVersion = reports.lsp?.browserVersion
  assert.ok(typeof browserVersion === 'string' && browserVersion.trim(), 'Missing browser version')
  const seen = new Set()
  const checks = []
  for (const [group, test] of Object.entries(fixtureGroups)) {
    const report = reports[group]
    assert.ok(report && report.source === source && report.sourceDirty === sourceDirty && report.run === run,
      'Missing or stale fixture group: ' + group)
    assert.ok(report.platform === 'linux' && report.browserVersion === browserVersion &&
      report.upstream === 'synthetic' && report.candidateImageTested === false, 'Mixed fixture environments')
    assert.ok(Array.isArray(report.checks) && report.checks.length, 'Empty fixture group')
    for (const check of report.checks) {
      assert.ok(supported.has(check.id) && !seen.has(check.id), 'Unknown or duplicate fixture ID in ' + group + ': ' + check.id)
      assert.ok(check.status === 'PASS' && check.test === 'test/' + test + '.smoke.mjs' &&
        typeof check.assertion === 'string' && check.assertion.trim(), 'Invalid fixture result')
      seen.add(check.id)
      checks.push({ id: check.id, test: check.test, assertion: check.assertion, status: check.status })
    }
  }
  return { kind: 'partial-browser-coverage', upstream: 'synthetic', candidateImageTested: false,
    platform: 'linux', browserVersion, source, sourceDirty, run, checks,
    remaining: [...supported].filter(id => !seen.has(id)).sort() }
}

export async function summarizeFixtures(directory) {
  const reports = {}
  for (const group of Object.keys(fixtureGroups)) {
    reports[group] = JSON.parse(await readFile(path.join(directory, group + '-checks.json'), 'utf8'))
  }
  const supported = new Set()
  for (const kind of ['api', 'invoke', 'event', 'route', 'send', 'tool', 'handler', 'forward']) {
    const rows = JSON.parse(await readFile(new URL('../capabilities/' + kind + '.json', import.meta.url), 'utf8'))
    for (const row of rows) if (row.status === 'supported-in-browser-host') supported.add('capability:' + row.id)
  }
  return fixtureIndex(reports, supported, process.env)
}
