//! Склеиваем только видимые края уже загруженных страниц. Пробел на диске разрывает группу.
import { createContext } from 'preact'
import { signal } from '@preact/signals'
import { useContext, useLayoutEffect, useMemo } from 'preact/hooks'
import { archiveModel, displayRows, isTurnSteps, joinStepPages, type ToolResultMap, type TurnStepsEntry } from '@kamin/bridge-client/chat-view'
import { leftRows } from '../../signals/compact-segments'
import { showSystemLines } from '../../signals/turn-steps'
import type { JsonlEntryData } from '../../types/jsonl'
import { ownResults } from './row-results'
import { turnBoundaryContext } from './turn-boundary-context'

type Edge = { anchor: TurnStepsEntry; combined: TurnStepsEntry; tools: ToolResultMap }
export const archiveEdge = () => signal<Edge | undefined>(undefined)
export const ArchiveEdge = createContext<ReturnType<typeof archiveEdge> | null>(null)

type Slice = { rows: JsonlEntryData[]; tools: ToolResultMap }
type Page = { entries?: JsonlEntryData[] }

/** One user row may answer several calls. Only the unpaired blocks belong
 * in its standalone rendering. Keep whole rows intact for the usual fold. */
function standaloneBlocks(entry: JsonlEntryData, tools: ToolResultMap): JsonlEntryData {
  const blocks = entry.message?.content
  if (entry.type !== 'user' || !Array.isArray(blocks) || !tools.size) return entry
  const content = blocks.filter(block => block.type !== 'tool_result' || !block.tool_use_id || !tools.has(block.tool_use_id))
  if (content.length === blocks.length || !content.some(block => block.type === 'tool_result')) return entry
  return { ...entry, message: { ...entry.message!, content } }
}

/** Объединяем справа налево. Ключ и открытое состояние остаются у уже прочитанной строки. */
function joinSlices(slices: (Slice | undefined)[]) {
  let next: Slice | undefined
  for (let i = slices.length - 1; i >= 0; i--) {
    const page = slices[i]
    if (!page) { next = undefined; continue }
    const last = page.rows.at(-1)
    const first = next?.rows[0]
    if (next && first && last && isTurnSteps(last) && isTurnSteps(first)) {
      next.rows[0] = joinStepPages(last, first)
      next.tools = new Map([...page.tools, ...next.tools])
      page.rows.pop()
    }
    if (page.rows.length) next = page
  }
}

export function useArchiveRows(pages: Page[], tab: string, left: Parameters<typeof leftRows>[1],
  results?: ToolResultMap, resident?: JsonlEntryData) {
  const edge = useContext(ArchiveEdge)
  const inline = showSystemLines.value
  const cache = useMemo(() => new WeakMap<JsonlEntryData[], Slice>(), [tab, left, inline])
  const anchor = resident && isTurnSteps(resident) ? resident : undefined
  const { slices, joined } = useMemo(() => {
    const slices = pages.map(({ entries }) => {
      if (!entries) return
      let saved = cache.get(entries)
      const tools = ownResults(entries, results ?? new Map(), saved?.tools)
      if (!saved || tools !== saved.tools) {
        const projected = tools.size ? entries.map(entry => standaloneBlocks(entry, tools)) : entries
        const model = archiveModel(projected, tools, leftRows(entries, left))
        const { rows } = displayRows(model, projected, undefined, false, { ...turnBoundaryContext(tab), showSystemLines: inline })
        saved = { rows, tools }
        cache.set(entries, saved)
      }
      return { rows: saved.rows.slice(), tools }
    })
    const head = { rows: edge && anchor ? [anchor] : [], tools: new Map() }
    joinSlices([...slices, head])
    const combined = head.rows[0]
    return { slices, joined: anchor && combined && combined !== anchor ? { anchor, combined, tools: head.tools } : undefined }
  }, [pages, cache, results, anchor, edge])
  useLayoutEffect(() => {
    if (!edge) return
    edge.value = joined
    return () => { edge.value = undefined }
  }, [edge, joined])
  return slices
}
