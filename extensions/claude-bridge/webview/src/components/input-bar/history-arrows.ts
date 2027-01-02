// Up and Down in the composer: the earlier messages of this chat, but only where
// the arrow has nothing else to do in the text.
import type { useInputHistory } from '../../hooks/useInputHistory'
import { caretAtEdge } from '../../lib/caret-row'

type History = ReturnType<typeof useInputHistory>

/** True when the key was taken. `seed` brings the messages of the transcript. */
export function historyArrow(e: KeyboardEvent, el: HTMLTextAreaElement, tabId: string, history: History, seed: () => void): boolean {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return false
  // With a modifier, or to let go of a selection, the arrow is the field's.
  if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || el.selectionStart !== el.selectionEnd) return false
  const up = e.key === 'ArrowUp'
  // A message just brought is skimmed on with the same key, whatever its width.
  const skims = el.selectionStart === el.value.length && !el.value.includes('\n') && history.shown(tabId) === el.value
  if (!skims && !caretAtEdge(el, up ? 'first' : 'last')) return false
  if (up) seed()
  const text = history.navigate(tabId, up ? 'up' : 'down', el.value)
  if (text === null) return false
  e.preventDefault()
  el.value = text
  // A value set directly does not start the field's growth by itself.
  el.dispatchEvent(new Event('input', { bubbles: true }))
  requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = text.length })
  return true
}