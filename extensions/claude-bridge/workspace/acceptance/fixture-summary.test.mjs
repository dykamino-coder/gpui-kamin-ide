import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixtureIndex } from './fixture-summary.mjs'
import { fixtureEvidence } from './fixture-evidence.mjs'

// Schema validation only. None of these records leave the unit test.
const env = { BRIDGEWEB_ACC_SOURCE: 'a'.repeat(40), BRIDGEWEB_ACC_RUN: 'unit', BRIDGEWEB_ACC_SOURCE_DIRTY: '0' }
const groups = {
  files: 'files', preview: 'preview', interaction: 'interaction', terminal: 'terminal', catalog: 'catalog', hooks: 'hooks',
  plugins: 'plugins', agents: 'agents', attachments: 'attachments', 'console-flow': 'console-flow',
  preferences: 'preferences', 'task-history': 'task-history',
  'session-events': 'session-events', elicitation: 'elicitation', resync: 'resync', 'draft-contract': 'draft-contract', 'queue-dismiss': 'queue-dismiss', 'history-pages': 'history-pages',
  'model-labels': 'model-labels', 'chat-images': 'chat-images',
  'core-tool': 'core-tools', 'mcp-browser': 'mcp-browser', lsp: 'lsp', monitor: 'monitors',
  'session-restart': 'session-restart', 'session-delete': 'composer-drafts',
}
const supported = new Set([...Object.keys(groups), 'missing'].map(name => 'capability:api:' + name))
function sample() {
  return Object.fromEntries(Object.entries(groups).map(([group, file]) => [group, {
    run: 'unit', source: env.BRIDGEWEB_ACC_SOURCE, sourceDirty: false,
    browserVersion: 'unit', platform: 'linux', upstream: 'synthetic', candidateImageTested: false,
    checks: [{ id: 'capability:api:' + group, test: 'test/' + file + '.smoke.mjs', status: 'PASS', assertion: 'unit' }],
  }]))
}

test('fixture coverage records only executed checks and keeps its synthetic scope', () => {
  const summary = fixtureIndex(sample(), supported, env)
  assert.equal(summary.checks.length, Object.keys(groups).length)
  assert.deepEqual(summary.remaining, ['capability:api:missing'])
  assert.equal(summary.schemaVersion, undefined)
  assert.equal(summary.candidateImageTested, false)
})

test('fixture coverage rejects stale, mixed, missing, duplicate and invalid results', () => {
  assert.throws(() => fixtureIndex({}, supported, env))
  for (const mutate of [
    r => r.run = 'other', r => r.source = 'b'.repeat(40), r => r.sourceDirty = true,
    r => r.browserVersion = 'other', r => r.candidateImageTested = true, r => r.upstream = 'live',
    r => r.checks = [], r => r.checks.push(r.checks[0]), r => r.checks[0].id = 'unknown',
    r => r.checks[0].status = 'SKIP', r => r.checks[0].test = 'other', r => r.checks[0].assertion = '',
  ]) {
    const reports = sample()
    mutate(reports.monitor)
    assert.throws(() => fixtureIndex(reports, supported, env))
  }
})

test('collector rejects overlapping cases before running any assertions', () => {
  const entry = { ids: ['api:one'], assertion: 'unit' }
  assert.throws(() => fixtureEvidence('unit', { first: entry, second: entry }), /Duplicate/)
})
