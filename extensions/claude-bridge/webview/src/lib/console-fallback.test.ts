// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { configureTerminalClipboard } from '@kamin/bridge-ui/terminal-console/clipboard'
import { installBrowserEffects } from '../browser/browser-effects'
import { consoleClipboard } from './clipboard'
import { showToast } from '../signals/toasts'

vi.mock('./webview-api', async original => ({ ...await original<object>(), isBrowserHost: () => true }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  document.body.replaceChildren()
})

function consoleMenu(readClipboard: () => Promise<string>) {
  const paste = vi.fn()
  const container = document.createElement('div')
  document.body.append(container)
  const dispose = configureTerminalClipboard({
    getSelection: () => '', hasSelection: () => false, clearSelection() {}, selectAll() {},
    paste, focus() {}, attachCustomKeyEventHandler() {},
  }, container, consoleClipboard({ readClipboard }))
  container.dispatchEvent(new MouseEvent('contextmenu'))
  document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')[1].click()
  return { paste, dispose }
}

it('a denied direct read opens one fallback prompt, then pastes the confirmed value once', async () => {
  const readText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce('confirmed')
  vi.stubGlobal('navigator', { clipboard: { readText } })
  const open = vi.fn()
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: open })
  let receive!: (event: unknown) => void
  let resolve!: (text: string) => void
  installBrowserEffects({
    getState: () => null, setState() {},
    onHostMessage: fn => { receive = fn; return () => {} },
    postMessage: message => {
      const { channel, args } = message as { channel: string; args: string[] }
      if (channel === 'workspace:effect-result') resolve(args[1])
    },
  })
  const bridgeRead = vi.fn(() => new Promise<string>(done => {
    resolve = done
    receive({ kind: 'event', channel: 'workspace:effect', args: [{ id: '1', operation: 'clipboard-read', payload: {} }] })
  }))
  const { paste, dispose } = consoleMenu(bridgeRead)
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce())
  expect(bridgeRead).toHaveBeenCalledOnce()
  expect(document.querySelector('dialog p')?.textContent).toBe('Paste from your clipboard')
  expect(showToast).not.toHaveBeenCalled()
  expect(paste).not.toHaveBeenCalled()
  document.querySelector<HTMLButtonElement>('dialog button')!.click()
  await vi.waitFor(() => expect(paste).toHaveBeenCalledExactlyOnceWith('confirmed'))
  expect(open).toHaveBeenCalledOnce()
  expect(showToast).not.toHaveBeenCalled()
  dispose()
})

it('a page without readText shows one keyboard hint and opens no prompt', async () => {
  vi.stubGlobal('navigator', {})
  const bridgeRead = vi.fn()
  const { paste, dispose } = consoleMenu(bridgeRead)
  await vi.waitFor(() => expect(showToast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    message: 'This page cannot read the clipboard. Press Ctrl+V to paste.',
  })))
  expect(bridgeRead).not.toHaveBeenCalled()
  expect(paste).not.toHaveBeenCalled()
  dispose()
})
