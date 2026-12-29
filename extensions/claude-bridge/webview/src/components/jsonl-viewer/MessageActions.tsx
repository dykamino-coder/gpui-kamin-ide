import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { showToast } from '../../signals/toasts'
import { writeClipboardText } from '../../lib/clipboard'
import { errorText } from '../../lib/own-errors'

/** Compact "Copy / Save" button group rendered in the top-right of a
 *  message entry header. Visibility is driven by the parent's `:hover`
 *  state via opacity in CSS — buttons stay reachable but don't clutter
 *  the static reading view. */
export function MessageActions({
  text,
  defaultName,
}: {
  text: string | (() => string)
  defaultName?: string
}): JSX.Element {
  const [copied, setCopied] = useState(false)
  const [savedTo, setSavedTo] = useState<string | null>(null)
  const resolveText = () => typeof text === 'function' ? text() : text

  async function handleCopy(e: MouseEvent): Promise<void> {
    e.stopPropagation()
    try {
      await writeClipboardText(resolveText())
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    } catch (error) {
      showToast({ type: 'error', title: 'Copy failed', message: errorText(error) })
    }
  }

  async function handleSave(e: MouseEvent): Promise<void> {
    e.stopPropagation()
    const bridge = window.kaminBridge
    if (bridge?.saveTextAs) {
      const r = await bridge.saveTextAs(resolveText(), defaultName ?? `message-${Date.now()}.md`)
      if (r?.ok) {
        setSavedTo(r.filePath ?? '')
        setTimeout(() => setSavedTo(null), 1800)
      } else if (r?.error && r.error !== 'Cancelled') {
        showToast({ type: 'error', title: 'Save failed', message: r.error })
      }
      return
    }
    // Browser-only fallback for the standalone dashboard — blob download.
    try {
      const blob = new Blob([resolveText()], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = defaultName ?? `message-${Date.now()}.md`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch {
      showToast({ type: 'error', title: 'Save failed', message: 'Browser download blocked' })
    }
  }

  return (
    <span class="msg-actions">
      <Button size="icon" variant="ghost"
        class="msg-action-btn"
        title={copied ? 'Copied!' : 'Copy message'}
        onClick={handleCopy}
      >
        <i class={copied ? 'fas fa-check' : 'fas fa-copy'} />
      </Button>
      <Button size="icon" variant="ghost"
        class="msg-action-btn"
        title={savedTo !== null ? `Saved${savedTo ? ` to ${savedTo}` : ''}` : 'Save as file…'}
        onClick={handleSave}
      >
        <i class={savedTo !== null ? 'fas fa-check' : 'fas fa-floppy-disk'} />
      </Button>
    </span>
  )
}
