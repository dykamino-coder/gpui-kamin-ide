import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocked = vi.hoisted(() => ({
  cleanup: undefined as void | (() => void),
  values: new Map<string, string>(),
  setItem: vi.fn(),
  removeItem: vi.fn(),
}))

vi.mock('preact/hooks', () => ({
  useRef: <T>(value: T) => ({ current: value }),
  useLayoutEffect: (effect: () => void | (() => void)) => {
    mocked.cleanup = effect()
  },
  useCallback: <T extends (...args: never[]) => unknown>(callback: T) => callback,
}))
vi.mock('../../lib/storage', () => ({
  storage: { batch: (apply: () => void) => apply(),
    getItem: (key: string) => mocked.values.get(key) ?? null,
    setItem: mocked.setItem,
    removeItem: mocked.removeItem,
  },
}))

// signals/ui pulls the bridge storage alias; the hook only needs the signal.
vi.mock('../../signals/ui', async () => {
  const { signal } = await import('@preact/signals')
  return { pendingAttachments: signal<unknown[]>([]) }
})

const { useInputDraft } = await import('./useInputDraft')
const { draftTab } = await import('../../lib/input-draft-port')
const { returnToDraft } = await import('../../lib/draft-owner')
let operation = 0
const restoreRejectedInputDraft = (tabId: string, text: string, attachments: { path: string; name: string; ext: string }[] = []) =>
  returnToDraft(tabId, `test:${++operation}`, { text, attachments })

class Textarea extends EventTarget { value = ''; readOnly = false }
const textareaElement = (): HTMLTextAreaElement => new Textarea() as unknown as HTMLTextAreaElement

beforeEach(() => {
  // Unmount the previous test's hook (its attachment subscription stays live otherwise).
  mocked.cleanup?.()
  mocked.cleanup = undefined
  mocked.values.clear()
  mocked.setItem.mockReset()
  mocked.removeItem.mockReset()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 1
  })
})
afterEach(() => {
  mocked.cleanup?.()
  mocked.cleanup = undefined
  vi.unstubAllGlobals()
})

describe('useInputDraft', () => {
  it('restores a refused message beside newer typing, and saves a background tab separately', async () => {
    mocked.setItem.mockImplementation((k: string, v: string) => { mocked.values.set(k, v) })
    const textarea = textareaElement()
    const setHasText = vi.fn()
    useInputDraft({ tabId: 'tab-1', textareaRef: { current: textarea }, setHasText })
    textarea.value = 'new typing'
    textarea.dispatchEvent(new Event('input'))
    const { pendingAttachments } = await import('../../signals/ui')
    const file = { path: 'C:/work/shot.png', name: 'shot.png', ext: 'png' }
    restoreRejectedInputDraft('tab-1', 'one\ntwo\nthree\nfour', [file])
    // The refused message was written before the newer typing: it goes first.
    expect(textarea.value).toBe('one\ntwo\nthree\nfour\nnew typing')
    expect(pendingAttachments.value).toEqual([file])
    window.dispatchEvent(new Event('pagehide'))
    expect(mocked.values.get('input-draft:tab-1')).toBe(textarea.value)
    expect(setHasText).toHaveBeenLastCalledWith(true)
    mocked.cleanup?.()
    useInputDraft({ tabId: 'tab-2', textareaRef: { current: textarea }, setHasText })
    restoreRejectedInputDraft('tab-1', 'second refused message')
    expect(textarea.value).toBe('')
    mocked.cleanup?.()
    useInputDraft({ tabId: 'tab-1', textareaRef: { current: textarea }, setHasText })
    expect(textarea.value).toBe('one\ntwo\nthree\nfour\nsecond refused message\nnew typing')
  })
  it('tells the field once per chat that its text is another one, also when that is empty', () => {
    mocked.values.set('input-draft:long', 'one\ntwo\nthree')
    const textarea = textareaElement()
    const seen: string[] = []
    textarea.addEventListener('input', event => { if ('draftRestore' in event) seen.push(textarea.value) })
    for (const tabId of ['long', 'empty', 'empty-too', 'long']) {
      mocked.cleanup?.()
      expect(draftTab.get(textarea)).toBeFalsy()
      useInputDraft({ tabId, textareaRef: { current: textarea }, setHasText: vi.fn() })
      expect(draftTab.get(textarea)).toBe(tabId)
    }
    // The height of the field follows this event.
    expect(seen).toEqual(['one\ntwo\nthree', '', 'one\ntwo\nthree'])
  })
  it('restores a per-tab draft without any PTY or bridge dependency', () => {
    mocked.values.set('input-draft:restore-tab', 'unsent chat draft')
    const textarea = textareaElement()
    const setHasText = vi.fn()

    useInputDraft({
      tabId: 'restore-tab',
      textareaRef: { current: textarea },
      setHasText,
    })

    expect(textarea.value).toBe('unsent chat draft')
    expect(setHasText).toHaveBeenCalledWith(true)
    expect(mocked.removeItem).not.toHaveBeenCalled()
    // A future bridge send during restore would require changing this boundary.
    expect(mocked.cleanup).toBeTypeOf('function')
  })
})

describe('useInputDraft — attachments per session', () => {
  it('keeps each session its own attached files across a switch', async () => {
    const { pendingAttachments } = await import('../../signals/ui')
    mocked.setItem.mockImplementation((k: string, v: string) => { mocked.values.set(k, v) })
    mocked.removeItem.mockImplementation((k: string) => { mocked.values.delete(k) })
    const textarea = textareaElement()
    const file = { path: 'C:/work/spec.md', name: 'spec.md', ext: 'md' }

    useInputDraft({ tabId: 'attachment-tab-1', textareaRef: { current: textarea }, setHasText: vi.fn() })
    pendingAttachments.value = [file]
    mocked.cleanup?.()
    expect(JSON.parse(mocked.values.get('input-attachments:attachment-tab-1') ?? '[]')).toEqual([file])

    // Another chat starts without tab-1's file…
    useInputDraft({ tabId: 'attachment-tab-2', textareaRef: { current: textarea }, setHasText: vi.fn() })
    expect(pendingAttachments.value).toEqual([])
    mocked.cleanup?.()

    // …and switching back restores it.
    useInputDraft({ tabId: 'attachment-tab-1', textareaRef: { current: textarea }, setHasText: vi.fn() })
    expect(pendingAttachments.value).toEqual([file])
    mocked.cleanup?.()
  })
})
