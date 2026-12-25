// Global delegated click handler for `.hljs-copy-btn` buttons rendered
// inside markdown code blocks (see utils/render-markdown.ts). One listener
// covers every code block in the chat — N×preact onClick listeners would
// re-bind on every JSONL entry re-render, the document-level handler stays
// alive for the lifetime of the renderer.
import { useEffect } from 'preact/hooks'
import { showToast } from '../signals/toasts'
import { writeClipboardText } from '../lib/clipboard'

const SHOWN_MS = 1200

export function useCodeCopyButtons(): void {
  useEffect(() => {
    // Buttons that show the check now, with what puts the icon back.
    const shown = new Map<HTMLButtonElement, { icon: string; timer: ReturnType<typeof setTimeout> }>()
    const onClick = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (!target) return
      const btn = target.closest('.hljs-copy-btn') as HTMLButtonElement | null
      if (!btn) return
      const pre = btn.closest('pre.hljs-block')
      const code = pre?.querySelector<HTMLElement>('code.hljs')
      if (!code) return
      e.preventDefault()
      e.stopPropagation()
      const text = code.innerText
      void writeClipboardText(text).then(() => {
        const icon = btn.querySelector('i')
        const before = shown.get(btn)
        clearTimeout(before?.timer)
        // A second click finds the check there, not the button's own icon.
        const own = before?.icon ?? icon?.className ?? ''
        if (icon) icon.className = 'fas fa-check'
        btn.classList.add('copied')
        shown.set(btn, { icon: own, timer: setTimeout(() => {
          shown.delete(btn)
          if (icon) icon.className = own || 'fas fa-copy'
          btn.classList.remove('copied')
        }, SHOWN_MS) })
      }).catch((err) => {
        showToast({
          type: 'error',
          title: 'Copy failed',
          message: err instanceof Error ? err.message : 'Clipboard unavailable',
          duration: 3000,
        })
      })
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [])
}
