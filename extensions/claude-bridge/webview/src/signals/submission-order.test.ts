import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'
import type { JsonlEntryData } from '../types/jsonl'
import { sendMessageToTab } from '../lib/send-message'
import { tabActivity } from './ui'
import { tabPromptReady } from './connection'
import { activeTabId, tabs } from './tabs'
import { jsonlEntriesByTab } from './jsonl'
import { forgetSubmissions, mergeSubmissionRows, pendingSubmissionRows, receiveSubmission, submissions } from './submissions'

const tab = 'codex-chat'
const api = { submitText: vi.fn() } as unknown as KaminBridgeApi
const send = () => sendMessageToTab(api, tab, 'hello')
const old: JsonlEntryData = { type: 'user', uuid: 'old', _ord: 5, message: { role: 'user', content: 'hello' } }
const answer: JsonlEntryData = { type: 'assistant', uuid: 'reply', _ord: 7, message: { role: 'assistant', content: 'hi' } }
const rows = (...tail: JsonlEntryData[]) => {
  const entries = [old, ...tail]
  const pending = pendingSubmissionRows(entries, submissions.value.get(tab)!)
  return mergeSubmissionRows(entries, pending).map(row => row.uuid)
}

beforeEach(() => {
  activeTabId.value = tab
  tabs.value = [{ id: tab, engine: 'codex' } as TabInfo]
  jsonlEntriesByTab.value = new Map([[tab, [old]]])
  tabPromptReady.value = new Map([[tab, true]])
})
afterEach(() => {
  forgetSubmissions(tab)
  activeTabId.value = null
  tabs.value = []
  tabPromptReady.value = new Map()
  tabActivity.value = new Map()
  jsonlEntriesByTab.value = new Map()
})

it('keeps an idle send before a fast stream and stored answer even before the read receipt', () => {
  const id = send()
  receiveSubmission(tab, { id, state: 'queued', cancelable: true })
  expect(rows({ ...answer, __streaming: true, _ord: undefined })).toEqual(['old', id, 'reply'])
  expect(rows(answer)).toEqual(['old', id, 'reply'])
  receiveSubmission(tab, { id, state: 'read' })
  expect(rows(answer)).toEqual(['old', id, 'reply'])
})

it('shows an early stored prompt once and never settles it by text', () => {
  const id = send()
  const echo = { ...old, _ord: 6, uuid: 'echo' }
  expect(rows(echo, answer)).toEqual(['old', 'echo', 'reply'])
  expect(submissions.value.get(tab)![0]!.committed).toBeFalsy()
  expect(rows({ ...echo, submissionId: 'other' }, answer)).toEqual(['old', id, 'echo', 'reply'])
  receiveSubmission(tab, { id, state: 'read', uuid: 'echo' })
  expect(rows(echo, answer)).toEqual(['old', 'echo', 'reply'])
})

it('keeps a parent send visible when a child prompt or tool result repeats it', () => {
  const id = send()
  const extra = { ...old, _ord: 6, uuid: 'extra' }
  expect(rows({ ...extra, isSidechain: true }, answer)).toEqual(['old', id, 'extra', 'reply'])
  expect(rows({ ...extra, message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'call', content: 'result' }, { type: 'text', text: 'hello' },
  ] } }, answer)).toEqual(['old', id, 'extra', 'reply'])
})

it('displays only one echo when the engine appends hidden handoff context', () => {
  send()
  const content = 'hello\n<bridge-context>old conversation</bridge-context>'
  expect(rows({ ...old, _ord: 6, uuid: 'echo', message: { role: 'user', content } }, answer)).toEqual(['old', 'echo', 'reply'])
})

it('leaves a second message after the active answer even when both texts match', () => {
  const first = send()
  const second = send()
  expect(rows(answer)).toEqual(['old', first, 'reply', second])
  expect(rows({ ...old, _ord: 6, uuid: 'echo' }, answer)).toEqual(['old', 'echo', 'reply', second])
})

it('does not move a queued send in front of an existing stream', () => {
  tabPromptReady.value = new Map([[tab, false]])
  const id = send()
  expect(rows({ ...answer, __streaming: true })).toEqual(['old', 'reply', id])
})

it('keeps the original tab position after switching to a different engine tab', () => {
  const id = send()
  tabs.value = [{ id: 'other', engine: 'claude' } as TabInfo, ...tabs.value]
  tabPromptReady.value = new Map([['other', true]])
  activeTabId.value = 'other'
  const other = sendMessageToTab(api, 'other', 'hello')
  receiveSubmission(tab, { id, state: 'read' })
  activeTabId.value = tab
  expect(rows(answer)).toEqual(['old', id, 'reply'])
  expect(pendingSubmissionRows([], submissions.value.get('other')!).map(row => row.uuid)).toEqual([other])
  forgetSubmissions('other')
})

it('does not claim an unrelated prompt while held for reconnect', () => {
  const id = send()
  receiveSubmission(tab, { id, state: 'queued', warning: 'reconnecting' })
  expect(rows({ ...old, _ord: 6, uuid: 'other' }, answer)).toEqual(['old', 'other', 'reply', id])
})

it('stops scanning a replay once the last outstanding UUID is found', () => {
  const id = send()
  receiveSubmission(tab, { id, state: 'read', uuid: 'stored' })
  const earlier = { ...old, get uuid(): string { throw new Error('unnecessary full replay scan') } }
  expect(pendingSubmissionRows([earlier, { ...old, uuid: 'stored' }], submissions.value.get(tab)!)).toEqual([])
})

it('keeps a read receipt final when a stale queue snapshot follows it', () => {
  const id = send()
  receiveSubmission(tab, { id, state: 'read', uuid: 'stored', cancelable: false })
  receiveSubmission(tab, { id, state: 'queued', snapshot: true, cancelable: true })
  expect(submissions.value.get(tab)![0]).toMatchObject({ state: 'read', uuid: 'stored', cancelable: false })
  expect(rows(answer)).toEqual(['old', 'stored', 'reply'])
})

it('restores prompt readiness after a hook blocks the last optimistic send', () => {
  const first = sendMessageToTab(api, tab, '/verify deny')
  const second = sendMessageToTab(api, tab, '/verify deny again')
  const refuse = (id: string) => receiveSubmission(tab, { id, state: 'cancelled', rejected: true })
  refuse(first)
  expect(tabPromptReady.value.get(tab)).toBe(false)
  refuse(second)
  expect(tabPromptReady.value.get(tab)).toBe(true)
})

it('does not restore an older idle state over a newer activity signal', () => {
  const id = send()
  tabActivity.value = new Map([[tab, { isWorking: true, rawTitle: 'Working' }]])
  receiveSubmission(tab, { id, state: 'cancelled', rejected: true })
  expect(tabPromptReady.value.get(tab)).toBe(false)
})

it('keeps the local message when raw history contains an identical subagent prompt', () => {
  const id = send()
  const child = { ...old, _ord: 6, uuid: 'child', agentId: 'reviewer' }
  expect(pendingSubmissionRows([child], submissions.value.get(tab)!).map(row => row.uuid)).toEqual([id])
})
