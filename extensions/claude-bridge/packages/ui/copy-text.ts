/** Puts a text on the clipboard. Rejects when the browser did not take it, so
 *  the caller never says "copied" about a text that is not there.
 *
 *  The clipboard API exists only on a secure page and needs the focus in it. A
 *  Bridge opened over plain http has the older command alone. */
export async function copyText(document: Document, text: string): Promise<void> {
  const clipboard = document.defaultView?.navigator.clipboard
  if (clipboard) {
    try {
      return await clipboard.writeText(text)
    } catch (error) {
      if (commandCopy(document, text)) return
      throw error
    }
  }
  if (!commandCopy(document, text)) throw new Error('The browser did not let the page copy')
}

function commandCopy(document: Document, text: string): boolean {
  const previous = document.activeElement as HTMLElement | null
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.cssText = 'position:fixed;left:-9999px;top:-9999px'
  // Everything outside an open modal dialog is inert and cannot be selected.
  ;(previous?.closest('dialog') ?? document.body).appendChild(textarea)
  try {
    textarea.focus({ preventScroll: true })
    textarea.select()
    return document.execCommand('copy')
  } finally {
    textarea.remove()
    previous?.focus()
  }
}
