// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ transcribe: vi.fn(), port: undefined as import('../lib/input-draft-port').InputDraftPort | undefined }))
vi.mock('../lib/input-draft-port', () => ({ inputDraftPort: () => f.port }))
vi.mock('./useBridge', () => ({ useBridge: () => ({ whisperTranscribe: f.transcribe }) }))
vi.mock('../lib/storage', () => ({ storage: { batch: (apply: () => void) => apply(), getItem: () => null, setItem() {}, removeItem() {} } }))
import { useVoiceInput, type VoiceInputHandlers, type VoiceInputState } from './useVoiceInput'
import { draftOperations, draftOwner, draftValue, startDraftOperation } from '../lib/draft-owner'
import { activeTabId, tabs } from '../signals/tabs'
import type { TabInfo } from '@kamin/bridge-contracts/types'

it.each(['claude', 'codex', 'antigravity'] as const)('%s: dictation operation reports permission, recording, then transcription', async engine => {
  let state!: VoiceInputState, controls!: VoiceInputHandlers
  const root = document.createElement('div'); document.body.append(root)
  const tick = async () => { await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }) }
  let allow!: (stream: unknown) => void, transcribe!: (result: { text: string }) => void
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise(resolve => { allow = resolve }) } })
  class Recorder {
    static isTypeSupported() { return true }
    state = 'inactive'; mimeType = 'audio/webm'; onstop?: () => void
    constructor(public stream: unknown) {}
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive'; this.onstop?.() }
  }
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('Blob', class { async arrayBuffer() { return new ArrayBuffer(1) } })
  vi.stubGlobal('AudioContext', class { async decodeAudioData() { return { duration: 1 } }; async close() {} })
  vi.stubGlobal('OfflineAudioContext', class { destination = {}; createBufferSource() { return { connect() {}, start() {} } }; async startRendering() { return { length: 1, sampleRate: 16000, getChannelData: () => [0] } } })
  f.transcribe.mockImplementation(() => new Promise(resolve => { transcribe = resolve }))
  const id = 'voice-stages-' + engine
  activeTabId.value = id; tabs.value = [{ id, engine, status: 'connected' } as TabInfo]
  function Harness() { [state, controls] = useVoiceInput(); return null }
  const operation = () => draftOperations.peek().find(op => op.owner.tabId === id)!
  try {
    await act(() => render(<Harness />, root))
    await act(() => controls.toggle()); await tick()
    expect(operation().type).toBe('microphone')
    allow({ getTracks: () => [{ stop() {} }] }); await tick()
    expect(state.state).toBe('recording'); expect(operation().type).toBe('recording')
    await act(() => controls.toggle()); await tick()
    expect(state.state).toBe('processing'); expect(operation().type).toBe('transcribing')
    transcribe({ text: 'words' }); await tick()
    expect(state.state).toBe('idle'); expect(operation()).toBeUndefined()
  } finally {
    await act(() => render(null, root)); root.remove()
    for (const op of draftOperations.peek()) op.discard()
    vi.unstubAllGlobals()
  }
})

it('round3 B4 discards dictation before host draft loading without wedging the microphone state', async () => {
  let state!: VoiceInputState, controls!: VoiceInputHandlers
  const root = document.createElement('div'); document.body.append(root)
  function Harness() { [state, controls] = useVoiceInput(); return null }
  f.port = { ready: () => false, watch: () => () => {}, save() {}, edit: vi.fn() }
  try {
    activeTabId.value = 'voice-unloaded'
    await act(() => render(<Harness />, root))
    await act(() => controls.toggle())
    expect(state.state).toBe('processing')
    await act(async () => { draftOperations.peek().find(op => op.owner.tabId === 'voice-unloaded')!.discard(); await Promise.resolve() })
    expect(state.state).toBe('idle')
  } finally { await act(() => render(null, root)); root.remove(); f.port = undefined }
})

it('A6 releases the successful operation task instead of retaining audio through Retry', async () => {
  const transcribe = vi.fn(async () => ({ text: 'words' }))
  const operation = startDraftOperation(draftOwner('voice-success'), 'Dictation', transcribe)
  await operation.done
  expect(draftOperations.peek()).not.toContain(operation)
  operation.retry(); await operation.done
  expect(transcribe).toHaveBeenCalledOnce()
})

it('A6/B5: a failed transcript keeps Retry without owning the microphone; success releases the retry task', async () => {
  let state!: VoiceInputState, controls!: VoiceInputHandlers
  const root = document.createElement('div'); document.body.append(root)
  const tick = async () => { await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }) }
  const streams: { stop: ReturnType<typeof vi.fn> }[] = []
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => { const track = { stop: vi.fn() }; streams.push(track); return { getTracks: () => [track] } }) } })
  class Recorder {
    static isTypeSupported() { return true }
    state = 'inactive'; mimeType = 'audio/webm'; ondataavailable?: (e: { data: unknown }) => void; onstop?: () => void
    constructor(public stream: unknown) {}
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive'; this.onstop?.() }
  }
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('Blob', class { async arrayBuffer() { return new ArrayBuffer(1) } })
  vi.stubGlobal('AudioContext', class { async decodeAudioData() { return { duration: 1 } }; async close() {} })
  vi.stubGlobal('OfflineAudioContext', class { destination = {}; createBufferSource() { return { connect() {}, start() {} } }; async startRendering() { return { length: 1, sampleRate: 16000, getChannelData: () => [0] } } })
  function Harness() { [state, controls] = useVoiceInput(); return null }
  try {
    activeTabId.value = 'voice-a'
    f.transcribe.mockResolvedValueOnce({ error: 'temporary failure' }).mockResolvedValue({ text: 'words' })
    await act(() => render(<Harness />, root))
    await act(() => controls.toggle()); await tick()
    expect(state.state).toBe('recording')
    await act(() => controls.toggle()); await tick()
    const failed = draftOperations.peek().find(op => op.owner.tabId === 'voice-a')!
    expect(failed.status).toBe('failed'); expect(state.state).toBe('idle')
    activeTabId.value = 'voice-b'
    await act(() => controls.toggle()); await tick()
    expect(state.state).toBe('recording'); expect(streams).toHaveLength(2)
    failed.retry(); await failed.done; await tick()
    expect(state.state).toBe('recording')
    expect(draftValue(draftOwner('voice-a')).text).toBe('words')
    const calls = f.transcribe.mock.calls.length
    failed.retry(); await failed.done
    expect(f.transcribe).toHaveBeenCalledTimes(calls)
    await act(() => controls.toggle()); await tick()
    expect(state.state).toBe('idle'); expect(draftOperations.peek()).toHaveLength(0)
  } finally {
    await act(() => render(null, root)); root.remove()
    for (const op of draftOperations.peek()) op.discard()
    vi.unstubAllGlobals()
  }
})
