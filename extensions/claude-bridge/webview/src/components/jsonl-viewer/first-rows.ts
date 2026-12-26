import { untracked } from '@preact/signals'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { displayedMessage } from '../../signals/message-display'
import type { JsonlEntryData } from '../../types/jsonl'
import { markdownReady, renderMarkdown } from '../../utils/render-markdown'

const CHAT = { workspaceLinks: true }

/** The texts the last `limit` of `rows` draw as Markdown. */
export function markdownOf(tab: string, rows: readonly JsonlEntryData[], limit: number, end = rows.length): string[] {
  return rows.slice(Math.max(0, end - limit), end).flatMap((row) => {
    if (row.type !== 'assistant' || row.__streaming !== undefined || row.isApiErrorMessage || row.localCommand) return []
    const content = untracked(() => displayedMessage(tab, row)).message?.content
    if (typeof content === 'string') return [content]
    return (content ?? []).flatMap((block) => (block?.type === 'text' && block.text ? [block.text] : []))
  })
}

/** Runs `next` in a task of its own: the page answers to input in between.
 *  A timer is the way of a browser without a scheduler: it waits 4 ms from the fifth on. */
function inNextTask(next: () => void): void {
  const { scheduler } = globalThis as { scheduler?: { postTask?(run: () => void, options: { priority: string }): Promise<void> } }
  if (scheduler?.postTask) void scheduler.postTask(next, { priority: 'user-blocking' })
  else setTimeout(next, 0)
}

/** The first rows of a chat that comes in behind the loading cover. Their
 *  Markdown is the larger half of the work, and the parser and the highlighter
 *  run for the first time: together with the drawing it held the page for 60 ms
 *  and more. So the cover stays until each text is made, one in a task, and the
 *  rows are then drawn all at once. A chat that is on the screen never waits. */
export function useFirstRows(tab: string | null, held: number) {
  const covered = useRef<string | null>(null)
  const texts = useRef<string[]>([])
  const [, redraw] = useState(0)
  const preparing = tab !== null && held > 0 && covered.current === tab

  useLayoutEffect(() => {
    if (!preparing) return
    let left = false
    const waiting = texts.current.filter((text) => !markdownReady(text, CHAT))
    texts.current = []
    const step = (): void => {
      if (left) return
      const text = waiting.shift()
      if (text === undefined) {
        covered.current = null
        redraw((n) => n + 1)
        return
      }
      renderMarkdown(text, CHAT)
      inNextTask(step)
    }
    // One text gains nothing from a task of its own.
    if (waiting.length < 2) waiting.length = 0
    if (waiting.length) inNextTask(step)
    else step()
    return () => {
      left = true
    }
  }, [preparing, tab])

  return {
    preparing,
    /** What this render shows: the cover or not, and the rows that wait behind it. */
    note(cover: boolean, rows: readonly JsonlEntryData[], window: { limit: number; end?: number }): void {
      covered.current = cover ? tab : null
      if (preparing) texts.current = markdownOf(tab, rows, window.limit, window.end)
    },
  }
}
