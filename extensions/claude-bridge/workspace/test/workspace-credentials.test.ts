import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tokenHash } from '../../server/src/shared/sync-namespace.js'
import { createWorkspaceRedactor, workspaceScope } from '../src/workspace-credentials.js'

test('preserves the sync namespace and the independent local storage scope', () => {
  const token = 'fixture-ключ🔎'
  assert.equal(tokenHash(token), '795fe33564e5168a')
  assert.equal(workspaceScope('/test/проект', 'ws://localhost:3456', token),
    'd3a8a3ed8d150c41f0d3f61937f55c8d55d97cc043ca7affaf4a1b53cb908c13')
})

test('redacts every occurrence in an isolated snapshot including special own properties', () => {
  assert.throws(() => createWorkspaceRedactor(''), /required/)
  const redact = createWorkspaceRedactor('fixture.$')
  const nested = JSON.parse('{"__proto__":{"value":"fixture.$"},"constructor":null}')
  const frame = { args: [nested, 'fixture.$ / fixture.$', true, 0, null] }
  const result = redact(frame) as typeof frame
  assert.equal(JSON.stringify(frame).includes('fixture.$'), true)
  nested.__proto__.value = 'later'
  frame.args.length = 0
  assert.equal(Object.getPrototypeOf(result.args[0]), Object.prototype)
  assert.deepEqual(result.args, [
    { ['__proto__']: { value: '[workspace credential]' }, constructor: null },
    '[workspace credential] / [workspace credential]', true, 0, null,
  ])
})
