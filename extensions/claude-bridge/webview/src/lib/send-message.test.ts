import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'
import { vscodeApi } from './webview-api'

const mocked = vi.hoisted(() => ({
  lastSendAt: { value: new Map<string, number>() },
  tabPromptReady: { value: new Map<string, boolean>() },
  tabActivity: { value: new Map<string, { isWorking: boolean }>() },
  enqueueLocal: vi.fn(),
  removeLocalQueueItem: vi.fn(),
}))
vi.mock('../signals/connection', () => ({
  lastSendAt: mocked.lastSendAt,
  tabPromptReady: mocked.tabPromptReady,
}))
vi.mock('../signals/ui', () => ({ tabActivity: mocked.tabActivity }))
vi.mock('../signals/queue', () => ({
  enqueueLocal: mocked.enqueueLocal,
  removeLocalQueueItem: mocked.removeLocalQueueItem,
}))

const { receiveSubmission, forgetSubmissions, submissions } = await import('../signals/submissions')
const { tabs } = await import('../signals/tabs')

const { sendMessageToTab, rememberOriginal } = await import('./send-message')

function fakeBridge(): KaminBridgeApi {
  return {
    sendInput: vi.fn(),
    submitText: vi.fn(),
    submissionAction: vi.fn(),
  } as unknown as KaminBridgeApi
}

beforeEach(() => {
  forgetSubmissions('tab-1')
  mocked.lastSendAt.value = new Map()
  mocked.tabPromptReady.value = new Map([['tab-1', true]])
  mocked.tabActivity.value = new Map()
  mocked.enqueueLocal.mockReset()
  delete vscodeApi.onHostMessage
})

describe('sendMessageToTab', () => {
  it('keeps a refused post out of the queue when the editor retains its draft', () => {
    const bridge = fakeBridge()
    vi.mocked(bridge.submitText).mockImplementationOnce(() => { throw new Error('Storage full') })
    expect(() => sendMessageToTab(bridge, 'tab-1', 'retained')).toThrow('Storage full')
    expect(submissions.value.get('tab-1')?.some(item => item.state === 'queued')).toBe(false)
    expect(mocked.tabPromptReady.value.get('tab-1')).toBe(true)
  })
  it('does not duplicate attachment previews in the wire original', () => {
    const bridge = fakeBridge()
    rememberOriginal('tab-1', 'wire', { text: 'original', attachments: [
      { path: '/immutable/payload', name: 'image.png', ext: 'png', dataUri: 'data:image/png;base64,' + 'A'.repeat(100_000) },
    ] })
    sendMessageToTab(bridge, 'tab-1', 'wire')
    const original = vi.mocked(bridge.submitText).mock.calls[0][3]
    expect(JSON.stringify(original).length).toBeLessThan(200)
    expect(original).toEqual({ text: 'original', attachments: [{ path: '/immutable/payload', name: 'image.png', ext: 'png' }] })
  })
  it('preserves the original input and attachments independently of augmented model input', () => {
    const bridge = fakeBridge()
    const draft = { text: '  original\n────\n(current)', attachments: [{ path: '/saved/image.png', name: 'image.png', ext: 'png' }] }
    const original = structuredClone(draft)
    const augmented = `${draft.text}\nEditor context\n/saved/image.png`
    rememberOriginal('tab-1', augmented, draft)
    draft.attachments.length = 0
    sendMessageToTab(bridge, 'tab-1', augmented)
    expect(bridge.submitText).toHaveBeenCalledWith('tab-1', augmented, expect.any(String), original)
    sendMessageToTab(bridge, 'tab-1', 'next')
    expect(bridge.submitText).toHaveBeenLastCalledWith('tab-1', 'next', expect.any(String), undefined)
  })
  it('does not hold the draft of a refused send', () => {
    const bridge = fakeBridge()
    tabs.value = [{ id: 'tab-1', inputBytes: 1 } as TabInfo]
    rememberOriginal('tab-1', 'wire', { text: 'mine', attachments: [] })
    expect(() => sendMessageToTab(bridge, 'tab-1', 'wire')).toThrow(/^Not sent/)
    tabs.value = []
    sendMessageToTab(bridge, 'tab-1', 'wire')
    expect(bridge.submitText).toHaveBeenCalledExactlyOnceWith('tab-1', 'wire', expect.any(String), undefined)
  })
  it.each([false, true])('keeps the submission identity when immediate clarification is %s', (steer) => {
    const bridge = fakeBridge()
    sendMessageToTab(bridge, 'tab-1', 'clarification', steer)
    const id = vi.mocked(bridge.submitText).mock.calls[0][2]
    if (steer) {
      expect(bridge.submissionAction).toHaveBeenCalledExactlyOnceWith('tab-1', id, 'steer')
      expect(vi.mocked(bridge.submitText).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(bridge.submissionAction).mock.invocationCallOrder[0],
      )
    } else expect(bridge.submissionAction).not.toHaveBeenCalled()
  })
  it('gives identical native reconnect attempts distinct identities without a separate visual queue', () => {
    mocked.tabPromptReady.value.set('tab-1', false)
    const bridge = fakeBridge()
    sendMessageToTab(bridge, 'tab-1', 'same text')
    sendMessageToTab(bridge, 'tab-1', 'same text')
    const calls = vi.mocked(bridge.submitText).mock.calls
    expect(calls[0][2]).toBeTypeOf('string')
    expect(calls[1][2]).not.toBe(calls[0][2])
    expect(mocked.enqueueLocal).not.toHaveBeenCalled()
  })
  it('refuses a message over the input budget its server reported, before anything is sent or shown', () => {
    const budget = 4 * 1024 * 1024
    tabs.value = [{ id: 'tab-1', inputBytes: budget } as TabInfo]
    const bridge = fakeBridge()
    expect(() => sendMessageToTab(bridge, 'tab-1', 'я'.repeat(budget / 2 + 300_000))).toThrow(
      /^Not sent: 4\.6 MB, the limit is 4\.0 MB\. Your text is still in the input/,
    )
    expect(bridge.submitText).not.toHaveBeenCalled()
    expect(submissions.value.get('tab-1') ?? []).toEqual([])
    expect(mocked.tabPromptReady.value.get('tab-1')).toBe(true)
    // Up to the budget a message goes, whatever its size (1-4 MiB pastes worked before).
    sendMessageToTab(bridge, 'tab-1', 'x'.repeat(budget))
    expect(bridge.submitText).toHaveBeenCalledTimes(1)
    // A server that has not reported a budget decides alone.
    tabs.value = [{ id: 'tab-1' } as TabInfo]
    sendMessageToTab(bridge, 'tab-1', 'x'.repeat(budget + 1))
    expect(bridge.submitText).toHaveBeenCalledTimes(2)
    tabs.value = []
  })
  it('sends one semantic submit frame and leaves Ctrl+U to the server', () => {
    const bridge = fakeBridge()
    sendMessageToTab(bridge, 'tab-1', 'hello')

    expect(bridge.sendInput).not.toHaveBeenCalled()
    expect(bridge.submitText).toHaveBeenCalledTimes(1)
    expect(bridge.submitText).toHaveBeenCalledWith('tab-1', 'hello', expect.any(String), undefined)
    expect(mocked.tabPromptReady.value.get('tab-1')).toBe(false)
  })

  it('gives browser submissions a stable identity before upstream mod capabilities arrive', () => {
    vscodeApi.onHostMessage = () => () => {}
    const bridge = fakeBridge()
    sendMessageToTab(bridge, 'tab-1', 'survives browser close')
    expect(submissions.value.get('tab-1')?.at(-1)?.actions).toContain('cancel')
    expect(bridge.submitText).toHaveBeenCalledWith('tab-1', 'survives browser close', expect.any(String), undefined)
    expect(mocked.enqueueLocal).not.toHaveBeenCalled()
    delete vscodeApi.onHostMessage
  })
})

describe('local command completion', () => {
  it('restores a free prompt after a series of local answers', () => {
    const bridge = fakeBridge()
    for (let i = 0; i < 33; i++) sendMessageToTab(bridge, 'tab-1', `/help ${i}`)
    const ids = vi.mocked(bridge.submitText).mock.calls.map(call => call[2]!)
    for (const id of ids.slice(0, -1)) receiveSubmission('tab-1', { id, state: 'read', committed: true, localResponse: 'help' })
    expect(mocked.tabPromptReady.value.get('tab-1')).toBe(false)
    receiveSubmission('tab-1', { id: ids.at(-1)!, state: 'read', committed: true, localResponse: 'help' })
    expect(mocked.tabPromptReady.value.get('tab-1')).toBe(true)
  })
  it.each(['already busy', 'new activity', 'other question'])('does not free a CLI that is %s', reason => {
    const bridge = fakeBridge()
    if (reason === 'already busy') mocked.tabPromptReady.value.set('tab-1', false)
    sendMessageToTab(bridge, 'tab-1', '/help')
    const id = vi.mocked(bridge.submitText).mock.calls[0][2]!
    if (reason === 'new activity') mocked.tabActivity.value.set('tab-1', { isWorking: true })
    if (reason === 'other question') sendMessageToTab(bridge, 'tab-1', 'question')
    receiveSubmission('tab-1', { id, state: 'read', committed: true, localResponse: 'help' })
    expect(mocked.tabPromptReady.value.get('tab-1')).toBe(false)
  })
})
