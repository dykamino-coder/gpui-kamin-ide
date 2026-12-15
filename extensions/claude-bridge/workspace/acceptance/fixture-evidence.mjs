import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

// Snapshot the reviewed fields before any async assertion starts. Failed and
// pending cases keep the entire group incomplete, including cases with no IDs.
export function fixtureEvidence(test, cases) {
  const entries = Object.entries(cases)
  assert.ok(entries.length)
  const states = new Map(entries.map(([name]) => [name, 'pending']))
  const checks = entries.flatMap(([, { ids, assertion }]) => ids.map(id => ({
    id: 'capability:' + id, status: 'PASS', test: 'test/' + test + '.smoke.mjs', assertion,
  })))
  assert.equal(new Set(checks.map(check => check.id)).size, checks.length, 'Duplicate capability')
  return {
    async prove(name, assertions) {
      assert.ok(states.has(name), 'Unknown evidence case')
      assert.equal(states.get(name), 'pending', 'Duplicate evidence case')
      assert.equal(typeof assertions, 'function', 'Executed assertions require a callback')
      states.set(name, 'started')
      await assertions()
      states.set(name, 'passed')
    },
    finish() {
      assert.ok([...states.values()].every(s => s === 'passed'), 'Missing or failed assertions, evidence incomplete')
      return checks.map(check => ({ ...check }))
    },
  }
}

export async function writeFixture(t, browser, group, data) {
  const report = {
    ...data, upstream: 'synthetic', candidateImageTested: false, platform: process.platform,
    browserVersion: browser.version(), source: process.env.BRIDGEWEB_ACC_SOURCE ?? null,
    sourceDirty: process.env.BRIDGEWEB_ACC_SOURCE_DIRTY !== '0', run: process.env.BRIDGEWEB_ACC_RUN,
  }
  t.diagnostic(JSON.stringify(report))
  if (process.env.BRIDGEWEB_ACC_CONTAINER === '1') {
    await writeFile('/reports/' + group + '-checks.json', JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  }
}
