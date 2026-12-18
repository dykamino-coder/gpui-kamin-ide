import { signal } from '@preact/signals'

/** The address last copied from the configuration page, shown as copied for a moment. */
export const copiedUrl = signal<string | null>(null)

export function copyUrl(url: string) {
  const fallback = () => {
    const ta = document.createElement('textarea')
    ta.value = url
    ta.style.cssText = 'position:fixed;opacity:0;left:-9999px'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    try {
      document.execCommand('copy')
    } catch {}
    document.body.removeChild(ta)
  }
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url).catch(fallback)
  } else {
    fallback()
  }
  copiedUrl.value = url
  setTimeout(() => {
    if (copiedUrl.value === url) copiedUrl.value = null
  }, 1500)
}
