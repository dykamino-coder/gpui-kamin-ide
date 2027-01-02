// @vitest-environment jsdom
// The open file goes along with what the model reads, never with a value that a
// command of the engine takes: "/rename Work" named the chat after the code.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { enter, f, mount, openTab, type } from './input-bar.test-support'
import { attachActiveFile, hostEditorSelection } from '../../signals/file-viewer'
import type { TabInfo } from '@kamin/bridge-contracts/types'

const attached = attachActiveFile.peek()
beforeEach(() => { attachActiveFile.value = true })
afterEach(() => { attachActiveFile.value = attached; hostEditorSelection.value = null })

async function sent(engine: string, text: string): Promise<string> {
  const id = openTab('command-context', { engine: engine as TabInfo['engine'] })
  await mount()
  hostEditorSelection.value = { tabId: id, selection: { path: '/a.ts', startLine: 1, endLine: 2, text: 'selected' } }
  await type(text)
  await enter()
  return f.sent.mock.calls.at(-1)![2] as string
}

it.each(['claude', 'codex', 'antigravity'])('%s: a value stays what was typed', async (engine) => {
  expect(await sent(engine, '/rename Work')).toBe('/rename Work')
})

it.each([
  ['codex', '/plan'], ['claude', '/model opus'],
])('%s: %s goes alone', async (engine, text) => {
  expect(await sent(engine, text)).toBe(text)
})

it.each([
  ['claude', 'explain this'], ['claude', '/btw what is this?'], ['codex', '/plan split this'],
  ['codex', '/commit'], ['claude', '/my-skill'],
])('%s: %s takes the open file along', async (engine, text) => {
  const message = await sent(engine, text)
  expect(message.startsWith(text + '\n\n```json editor-context')).toBe(true)
})