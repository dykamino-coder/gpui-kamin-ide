import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WorkspaceSessionState } from '../src/session-state.js'

test('snapshot recovery isolates bad rows and protects readable data from invalid writes', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-recovery-'))
  t.after(() => fs.rmSync(directory, { recursive: true }))
  const reports: string[] = []
  const store = new WorkspaceSessionState(directory, '/workspace', 'ws://bridge', 'synthetic', message => reports.push(message))
  const tabs = ['claude', 'codex', 'antigravity'].map((engine, i) => ({ id: engine, engine, cwd: '/workspace', label: `#${i + 1}`, createdAt: '2026-12-04T00:00:00Z' }))
  await store.save(tabs, 'claude')
  const file = path.join(directory, 'workspace-sessions.json')
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...disk, active: 'missing', tabs: [tabs[0], { ...tabs[1], cwd: 42 }, tabs[0], tabs[2]] }))
  assert.deepEqual(store.load(), { active: 'claude', tabs: [tabs[0], tabs[2]] })
  assert.match(reports.join('\n'), /codex/)
  assert.match(reports.join('\n'), /duplicate|Duplicate/)
  assert.deepEqual(structuredClone(store.recovery), { skipped: 2, reasons: { 'invalid session record': 1, 'duplicate ID': 1 }, drafts: {},
    notices: ['Active session unavailable; selected first readable session'] })
  store.recordSkippedSession('claude', 'Unavailable session engine')
  assert.equal(store.recovery.skipped, 3)
  assert.equal(store.recovery.reasons['Unavailable session engine'], 1)
  const before = fs.readFileSync(file, 'utf8')
  for (const invalid of [[{ ...tabs[0], cwd: 42 }], Array(501).fill(tabs[0]), [{ ...tabs[0], sessionTitle: 'x'.repeat(65537) }]]) {
    assert.throws(() => store.save(invalid as any, 'claude'))
    assert.equal(fs.readFileSync(file, 'utf8'), before)
  }
  await store.save(tabs, 'claude')
  fs.writeFileSync(file, '{')
  assert.deepEqual(store.load(), { active: 'claude', tabs })
  assert.match(reports.join('\n'), /recover|backup/i)
  assert.equal(store.recovery.skipped, 0)
  assert.match(store.recovery.notices.join('\n'), /Cannot read.*Recovered sessions/s)
})
