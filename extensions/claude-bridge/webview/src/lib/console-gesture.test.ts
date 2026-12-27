// Exercise browser gesture timing without a real system clipboard.
import { afterEach, expect, it, vi } from 'vitest'
import { copyToClipboard, readClipboardText } from './clipboard'
import { showToast } from '../signals/toasts'

const host = vi.hoisted(() => ({ browser: true }))
vi.mock('./webview-api', () => ({ isBrowserHost: () => host.browser }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))

function fixture() {
  const clipboard = { readText: vi.fn(async () => 'local'), writeText: vi.fn(async (_: string) => {}) }
  const bridge = { readClipboard: vi.fn(async () => 'fallback'), writeClipboard: vi.fn(async (_: string) => {}) }
  vi.stubGlobal('navigator', { clipboard })
  return { clipboard, bridge }
}

afterEach(() => {
  host.browser = true
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('starts the direct write and read synchronously in the gesture', async () => {
  const { clipboard, bridge } = fixture()
  const copy = copyToClipboard(bridge, 'selection')
  expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith('selection')
  const paste = readClipboardText(bridge)
  expect(clipboard.readText).toHaveBeenCalledOnce()
  await copy
  expect(await paste).toBe('local')
  expect(bridge.writeClipboard).not.toHaveBeenCalled()
  expect(bridge.readClipboard).not.toHaveBeenCalled()
})

it('asks the host for one dialog only after a direct refusal', async () => {
  const { clipboard, bridge } = fixture()
  clipboard.readText.mockRejectedValue(new Error('denied'))
  clipboard.writeText.mockRejectedValue(new Error('denied'))
  const copy = copyToClipboard(bridge, 'selection')
  expect(bridge.writeClipboard).not.toHaveBeenCalled()
  const paste = readClipboardText(bridge)
  expect(bridge.readClipboard).not.toHaveBeenCalled()
  await copy
  expect(await paste).toBe('fallback')
  expect(bridge.writeClipboard).toHaveBeenCalledExactlyOnceWith('selection')
  expect(bridge.readClipboard).toHaveBeenCalledOnce()
})

it('explains keyboard paste on HTTP without requesting a host dialog', async () => {
  const { bridge } = fixture()
  vi.stubGlobal('navigator', {})
  expect(await readClipboardText(bridge)).toBe('')
  expect(showToast).toHaveBeenCalledWith(expect.objectContaining({
    message: 'This page cannot read the clipboard. Press Ctrl+V to paste.',
  }))
  expect(bridge.readClipboard).not.toHaveBeenCalled()
})

it('keeps native reads and writes on the bridge', async () => {
  host.browser = false
  const { clipboard, bridge } = fixture()
  await copyToClipboard(bridge, 'native')
  expect(await readClipboardText(bridge)).toBe('fallback')
  expect(bridge.writeClipboard).toHaveBeenCalledExactlyOnceWith('native')
  expect(clipboard.writeText).not.toHaveBeenCalled()
  expect(clipboard.readText).not.toHaveBeenCalled()
})
