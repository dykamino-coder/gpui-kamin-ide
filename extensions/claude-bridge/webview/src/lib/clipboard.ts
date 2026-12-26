// Clipboard write that works from a sandboxed webview iframe.
//
// navigator.clipboard.writeText requires the DOCUMENT to be focused; a copy
// gesture inside the Bridge iframe keeps focus in the iframe, so the direct
// call rejects with "Document is not focused". The host bridge routes the
// write through vscode.env.clipboard → the native KaminIDE clipboard, which has no
// focus requirement (see memory: reference_kaminide_clipboard).
import { copyText } from '@kamin/bridge-ui/copy-text'
import { showToast } from '../signals/toasts'
import { errorText, ownErrors } from './own-errors'

interface ClipboardBridge {
  writeClipboard?: (text: string) => Promise<void> | void
}

export async function copyToClipboard(bridge: ClipboardBridge, text: string): Promise<void> {
  if (typeof bridge.writeClipboard === 'function') {
    await bridge.writeClipboard(text)
    return
  }
  await copyText(document, text)
}

/** Convenience for call sites that don't already hold the bridge (global click
 *  delegates, tool renderers): reads window.kaminBridge and routes through
 *  the host clipboard (the caller shows a failure), falling back to navigator.clipboard only outside the
 *  webview (dashboard). */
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
