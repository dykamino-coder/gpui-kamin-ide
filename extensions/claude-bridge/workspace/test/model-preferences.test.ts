import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspacePresentation } from '../src/presentation.js'

test('restores the registry even if the main agent could not be read', () => {
  const state = new WorkspacePresentation(() => {})
  const data = { engines: [{ id: 'antigravity' }], error: 'unavailable' }
  state.observe({ kind: 'event', channel: 'agent-preferences', args: ['one', data] })
  assert.deepEqual(state.snapshot().find(f => f.channel === 'agent-preferences')?.args, ['one', data])
})

for (const close of ['tab', 'session']) {
  test('restores the latest model registry until closing the ' + close, () => {
    const state = new WorkspacePresentation(() => {})
    const receive = (tab: string, data: object) =>
      state.observe({ kind: 'event', channel: 'agent-preferences', args: [tab, data] })
    const registry = { defaultEngine: 'codex', engines: [{ id: 'codex', name: 'ChatGPT' }] }
    receive('one', { defaultEngine: 'claude' })
    receive('two', registry)
    receive('one', { error: 'Unknown engine' })
    state.observe({ kind: 'event', channel: 'tab:closed', args: ['one'] })
    const preferences = () => state.snapshot().filter(f => f.channel === 'agent-preferences').map(f => f.args)
    assert.deepEqual(preferences(), [['two', registry]])
    if (close === 'tab') state.observe({ kind: 'event', channel: 'tab:closed', args: ['two'] })
    else state.forgetSessions()
    assert.deepEqual(preferences(), [])
  })
}
