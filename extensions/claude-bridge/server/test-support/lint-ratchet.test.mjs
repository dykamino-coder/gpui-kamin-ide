import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { checkBaseline } from './lint-ratchet.mjs'

const require = createRequire(import.meta.url)
const cli = path.join(path.dirname(require.resolve('eslint/package.json')), 'bin/eslint.js')
const config = fileURLToPath(new URL('../eslint.config.mjs', import.meta.url))
const any = '@typescript-eslint/no-explicit-any'
const unused = '@typescript-eslint/no-unused-vars'

test('baseline accepts initial adoption and reductions, but rejects growth or transferred debt', () => {
  const previous = { 'a.ts': { [any]: { count: 2 }, [unused]: { count: 1 } } }
  assert.deepEqual(checkBaseline(previous, null), [])
  assert.deepEqual(checkBaseline({ 'a.ts': { [any]: { count: 1 } } }, previous), [])
  assert.deepEqual(checkBaseline({}, previous), [])
  assert.equal(checkBaseline({ 'a.ts': { [any]: { count: 3 } } }, previous).length, 1)
  assert.equal(checkBaseline({ 'b.ts': { [any]: { count: 1 } } }, previous).length, 1)
  assert.equal(checkBaseline({ 'a.ts': { 'no-empty': { count: 1 } } }, previous).length, 1)
  assert.equal(checkBaseline({ 'a.ts': { [any]: { count: 0 } } }, null).length, 1)
  assert.equal(checkBaseline({ 'a.ts': { 'no-undef': { count: 1 } } }, null).length, 1)
})

test('the CLI checks the committed baseline from a nested server directory', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'bridge-lint-baseline-'))
  const cwd = path.join(root, 'extensions/claude-bridge/server')
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stdout + result.stderr)
  }
  try {
    mkdirSync(path.join(cwd, 'test-support'), { recursive: true })
    const script = path.join(cwd, 'test-support/lint-ratchet.mjs')
    copyFileSync(fileURLToPath(new URL('./lint-ratchet.mjs', import.meta.url)), script)
    const baseline = path.join(cwd, 'eslint-suppressions.json')
    writeFileSync(baseline, JSON.stringify({ 'a.ts': { [any]: { count: 1 } } }))
    git('init', '-b', 'main')
    git('add', '.')
    git('-c', 'user.name=Lint test', '-c', 'user.email=lint@example.invalid', 'commit', '-m', 'seed')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const run = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' })
    assert.equal(run().status, 0)
    writeFileSync(baseline, JSON.stringify({ 'a.ts': { [any]: { count: 2 } } }))
    const result = run()
    assert.equal(result.status, 1)
    assert.match(result.stderr, /grew from 1 to 2/)
    writeFileSync(baseline, '{}')
    assert.equal(run().status, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ESLint enforces file counts, permits commented blocks, and prunes stale suppressions', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bridge-lint-ratchet-'))
  const run = (...args) =>
    spawnSync(process.execPath, [cli, '--config', config, '.', ...args], { cwd, encoding: 'utf8' })
  try {
    const source = path.join(cwd, 'sample.ts')
    writeFileSync(source, 'export const value: any = 1\nconst unused = 2\nif (value) {}\n')
    assert.equal(run().status, 1)
    const seed = run('--suppress-rule', any, '--suppress-rule', unused, '--suppress-rule', 'no-empty')
    assert.equal(seed.status, 0, seed.stdout + seed.stderr)
    const baseline = path.join(cwd, 'eslint-suppressions.json')
    assert.deepEqual(JSON.parse(readFileSync(baseline, 'utf8')), {
      'sample.ts': { [any]: { count: 1 }, [unused]: { count: 1 }, 'no-empty': { count: 1 } },
    })
    assert.equal(run().status, 0)
    writeFileSync(source, 'export const value: any = 1\nexport const extra: any = 2\nconst unused = 2\nif (value) {}\n')
    assert.equal(run().status, 1)
    writeFileSync(source, 'export const value = 1\nif (value) { /* intentional */ }\n')
    assert.equal(run().status, 2)
    const pruned = run('--prune-suppressions')
    assert.equal(pruned.status, 0, pruned.stdout + pruned.stderr)
    assert.deepEqual(JSON.parse(readFileSync(baseline, 'utf8')), {})
    assert.equal(run().status, 0)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
