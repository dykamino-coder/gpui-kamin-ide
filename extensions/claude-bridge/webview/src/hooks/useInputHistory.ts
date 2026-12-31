import { useRef, useCallback, useEffect } from 'preact/hooks'
import type { JsonlEntryData } from '../types/jsonl'
import { inputPrompts, PROMPT_LIMIT as LIMIT } from '@kamin/bridge-client/transcript'
import { earlierPrompts } from '../signals/tab-load'

/**
 * Input history navigation (like shell history with arrow up/down).
 * Initializes from JSONL user entries, appends new sends.
 */
export function useInputHistory(openTabs: readonly { id: string }[]) {
  const historyMap = useRef<Map<string, string[]>>(new Map())
  const indexMap = useRef<Map<string, number>>(new Map())
  const draftMap = useRef<Map<string, string>>(new Map())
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
    }
  }, [openTabs])

  // A keypress during replay must not mark an empty tab as permanently seeded.
  const seedFromEntries = useCallback((tabId: string, entries: readonly JsonlEntryData[]) => {
    if (!entries.length || seededTabs.current.has(tabId)) return
    const { texts: ordered } = inputPrompts(entries, earlierPrompts.get(tabId))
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
    if (!text.trim()) return
    const history = historyMap.current.get(tabId) || []
    if (history.length > 0 && history[history.length - 1] === text) return
    history.push(text)
    if (history.length > LIMIT) history.shift()
    historyMap.current.set(tabId, history)
    indexMap.current.delete(tabId)
    draftMap.current.delete(tabId)
  }, [])

  const navigate = useCallback((tabId: string, direction: 'up' | 'down', currentText: string): string | null => {
    const history = historyMap.current.get(tabId)
    if (!history || history.length === 0) return null

    let idx = indexMap.current.get(tabId)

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
    return history[idx]
  }, [])

  const reset = useCallback((tabId: string) => {
    indexMap.current.delete(tabId)
    draftMap.current.delete(tabId)
  }, [])

  return { push, navigate, reset, seedFromEntries }
}
