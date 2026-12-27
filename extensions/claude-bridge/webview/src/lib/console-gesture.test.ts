// Exercise browser gesture timing without a real system clipboard.
import { afterEach, expect, it, vi } from 'vitest'
import { consoleClipboard } from './clipboard'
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
  const copy = consoleClipboard(bridge).writeText('selection')
  expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith('selection')
  const paste = consoleClipboard(bridge).readText()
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
  const copy = consoleClipboard(bridge).writeText('selection')
  expect(bridge.writeClipboard).not.toHaveBeenCalled()
  const paste = consoleClipboard(bridge).readText()
  expect(bridge.readClipboard).not.toHaveBeenCalled()
  await copy
  expect(await paste).toBe('fallback')
  expect(bridge.writeClipboard).toHaveBeenCalledExactlyOnceWith('selection')
  expect(bridge.readClipboard).toHaveBeenCalledOnce()
})

it('explains keyboard paste on HTTP without requesting a host dialog', async () => {
  const { bridge } = fixture()
  vi.stubGlobal('navigator', {})
  await expect(consoleClipboard(bridge).readText()).rejects.toThrow('Press Ctrl+V')
  expect(showToast).not.toHaveBeenCalled()
  expect(bridge.readClipboard).not.toHaveBeenCalled()
})

it('keeps native reads and writes on the bridge', async () => {
  host.browser = false
  const { clipboard, bridge } = fixture()
  await consoleClipboard(bridge).writeText('native')
  expect(await consoleClipboard(bridge).readText()).toBe('fallback')
  expect(bridge.writeClipboard).toHaveBeenCalledExactlyOnceWith('native')
  expect(clipboard.writeText).not.toHaveBeenCalled()
  expect(clipboard.readText).not.toHaveBeenCalled()
})

it.each(['paste', 'copy'] as const)('reports the native %s error once through the owner', async action => {
  host.browser = false
  const { bridge } = fixture()
  const owned = { readClipboard: vi.fn(), writeClipboard: vi.fn() }
  const hostBridge = { ...bridge, ownErrors: owned }
  const owner = consoleClipboard(hostBridge)
  const error = new Error('Clipboard in use')
  owned.readClipboard.mockRejectedValue(error)
  owned.writeClipboard.mockRejectedValue(error)
  const result = action === 'paste' ? owner.readText() : owner.writeText('selection')
  await result.catch(e => owner.onClipboardError(action, e))
  expect(bridge.readClipboard).not.toHaveBeenCalled()
  expect(bridge.writeClipboard).not.toHaveBeenCalled()
  expect(showToast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: error.message }))
})
