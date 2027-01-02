import { useRef, useCallback, useEffect } from 'preact/hooks'
import type { JsonlEntryData } from '../types/jsonl'
import { inputPrompts, PROMPT_LIMIT as LIMIT } from '@kamin/bridge-client/transcript'
import { earlierPrompts } from '../signals/tab-load'
import { ownWords } from '../lib/own-words'

/**
 * Input history navigation (like shell history with arrow up/down).
 * Initializes from JSONL user entries, appends new sends. It keeps what the person
 * wrote: the file context of then would contradict the one of the next message.
 */
export function useInputHistory(openTabs: readonly { id: string }[]) {
  const historyMap = useRef<Map<string, string[]>>(new Map())
  const indexMap = useRef<Map<string, number>>(new Map())
  const draftMap = useRef<Map<string, string>>(new Map())
  // Changes of brought messages, until something is sent: none of them is lost by an arrow.
  const editMap = useRef<Map<string, Map<number, string>>>(new Map())
  const seededTabs = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!historyMap.current.size) return
    const open = new Set(openTabs.map(tab => tab.id))
    for (const id of historyMap.current.keys()) {
      if (open.has(id)) continue
      historyMap.current.delete(id)
      seededTabs.current.delete(id)
      indexMap.current.delete(id)
      draftMap.current.delete(id)
      editMap.current.delete(id)
    }
  }, [openTabs])

  // A keypress during replay must not mark an empty tab as permanently seeded.
  const seedFromEntries = useCallback((tabId: string, entries: readonly JsonlEntryData[]) => {
    // The places of the messages must not move under the person.
    if (!entries.length || seededTabs.current.has(tabId) || indexMap.current.has(tabId)) return
    const ordered = inputPrompts(entries, earlierPrompts.get(tabId)).texts.map(text => ownWords(text))
      .filter((text, i, all) => text && text !== all[i - 1])
    if (!ordered.length) return
    seededTabs.current.add(tabId)
    const sent = historyMap.current.get(tabId) ?? []
    // The transcript may already contain some or all local sends.
    let overlap = Math.min(ordered.length, sent.length)
    while (overlap > 0) {
      let i = 0
      while (i < overlap && ordered[ordered.length - overlap + i] === sent[i]!.trim()) i++
      if (i === overlap) break
      overlap--
    }
    historyMap.current.set(tabId, ordered.slice(0, ordered.length - overlap).concat(sent).slice(-LIMIT))
  }, [])

  const push = useCallback((tabId: string, text: string) => {
    indexMap.current.delete(tabId)
    draftMap.current.delete(tabId)
    editMap.current.delete(tabId)
    if (!text.trim()) return
    const history = historyMap.current.get(tabId) || []
    if (history.length > 0 && history[history.length - 1] === text) return
    history.push(text)
    if (history.length > LIMIT) history.shift()
    historyMap.current.set(tabId, history)
  }, [])

  const navigate = useCallback((tabId: string, direction: 'up' | 'down', currentText: string): string | null => {
    const history = historyMap.current.get(tabId)
    if (!history || history.length === 0) return null

    let idx = indexMap.current.get(tabId)
    const edits = editMap.current.get(tabId) ?? new Map<number, string>()
    editMap.current.set(tabId, edits)
    if (idx !== undefined) {
      if (currentText.trim() && currentText !== history[idx]) edits.set(idx, currentText)
      else edits.delete(idx)
    }

    if (idx === undefined) {
      if (direction === 'down') return null
      draftMap.current.set(tabId, currentText)
      idx = history.length - 1
    } else if (direction === 'up') {
      if (idx <= 0) return null
      idx--
    } else {
      idx++
      if (idx >= history.length) {
        indexMap.current.delete(tabId)
        const draft = draftMap.current.get(tabId) ?? ''
        draftMap.current.delete(tabId)
        return draft
      }
    }

    indexMap.current.set(tabId, idx)
    return edits.get(idx) ?? history[idx] ?? null
  }, [])

  /** The message an arrow brought last, as it was sent. */
  const shown = useCallback((tabId: string): string | undefined => {
    const idx = indexMap.current.get(tabId)
    return idx === undefined ? undefined : historyMap.current.get(tabId)?.[idx]
  }, [])

  return { push, navigate, shown, seedFromEntries }
}
