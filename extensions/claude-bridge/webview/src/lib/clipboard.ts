// An interactive browser page has user activation only until the first host
// round trip. A native CEF frame uses the IDE clipboard regardless of focus.
import { isBrowserHost } from './webview-api'
import { copyText } from '@kamin/bridge-ui/copy-text'
import { showToast } from '../signals/toasts'
import { errorText, ownErrors } from './own-errors'

interface ClipboardBridge {
  writeClipboard?: (text: string) => Promise<void> | void
}

export const keyboardPasteHint = 'This page cannot read the clipboard. Press Ctrl+V to paste.'

async function readClipboardText(bridge: { readClipboard(): Promise<string> }): Promise<string> {
  if (!isBrowserHost()) return bridge.readClipboard()
  if (!navigator.clipboard?.readText) throw new Error(keyboardPasteHint)
  try {
    return await navigator.clipboard.readText()
  } catch {
    return bridge.readClipboard()
  }
}

/** Own both the request and the toast so the transport does not report a refusal twice. */
export function consoleClipboard(bridge: ClipboardBridge & { readClipboard(): Promise<string> }) {
  const host = ownErrors(bridge)
  return {
    readText: () => readClipboardText(host),
    writeText: (text: string) => copyToClipboard(host, text),
    onClipboardError(action: 'paste' | 'copy', error: unknown) {
      const reason = errorText(error)
      if (isBrowserHost() && reason === 'Browser action cancelled') return
      const paste = action === 'paste'
      showToast({
        type: 'error',
        title: paste ? 'Paste failed' : 'Copy failed',
        message: paste && isBrowserHost() ? keyboardPasteHint : reason,
      })
    },
  }
}

async function copyToClipboard(bridge: ClipboardBridge, text: string): Promise<void> {
  if (isBrowserHost()) {
    try {
      if (navigator.clipboard?.writeText) return await navigator.clipboard.writeText(text)
      return await copyText(document, text)
    } catch (error) {
      if (!bridge.writeClipboard) throw error
    }
  }
  if (typeof bridge.writeClipboard === 'function') {
    await bridge.writeClipboard(text)
    return
  }
  await copyText(document, text)
}

/** Copy from a gesture without requiring the caller to hold the bridge. */
export async function writeClipboardText(text: string): Promise<void> {
  const bridge = (window as unknown as { kaminBridge?: ClipboardBridge }).kaminBridge
  await copyToClipboard(bridge ? ownErrors(bridge) : {}, text)
}

/** Copy + HONEST feedback, only after the write actually resolved. Success is
 *  shown on the control the user clicked (`data-copied`, theme CSS), where they
 *  already look; a toast is only for the failure, which needs their attention
 *  (owner's rule, 18.12: toasts only where attention is needed). */
export async function copyWithFeedback(text: string, successTitle: string, duration = 1500): Promise<void> {
  const control = document.activeElement instanceof HTMLElement ? document.activeElement : null
  try {
    await writeClipboardText(text)
    if (!control?.isConnected) return
    // The bubble is placed against the control itself.
    const anchored = ['', 'static'].includes(getComputedStyle(control).position)
    if (anchored) control.style.position = 'relative'
    control.dataset.copied = successTitle
    setTimeout(() => {
      if (control.dataset.copied !== successTitle) return
      delete control.dataset.copied
      if (anchored) control.style.position = ''
    }, duration)
  } catch (error) {
    showToast({ type: 'error', title: 'Copy failed', message: errorText(error) })
  }
}
