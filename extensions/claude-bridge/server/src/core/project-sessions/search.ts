// project_session_search: literal or regex search over every transcript of the
// caller's project (optionally their subagents), paged by a continuation cursor
// and bounded per call by results, output characters and scanned bytes.
//
// Order is conversation start time, newest first. The start time of a
// transcript never changes, so a cursor keyed by transcript stays valid while
// files grow; conversations started after the first page are not revisited.

import type { Stats } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  ArgError,
  boolArg,
  decodeCursor,
  encodeCursor,
  intArg,
  kindsArg,
  maxCharsArg,
  strArg,
  timeArg,
  type Cursor,
} from './args'
import { isLineStart, openTranscript, readLines, readWindow } from './line-reader'
import { isPlainFile } from './plain-files'
import { redact } from './redact'
import { compileSearch, findSnippets, literalBytes, literalPrefilter } from './search-pattern'
export { compileSearch } from './search-pattern'
import { KINDS, classify, inTimeRange, parseEntry, searchableText, timestampOf, type Kind } from './render'
import { listTranscripts, resolveScope, subagentDirs, validConversationId, type CallerContext } from './scope'
import type { ToolOutput } from './types'

/** Broad searches and regex use one slice. A named transcript can consume
 * more slices while the reader stays responsive, without another model turn. */
export const SCAN_BUDGET_BYTES = 8 * 1024 * 1024
const TARGET_BYTES = 320 * 1024 * 1024
const TARGET_MS = 1500
const MAX_REGEX_CHARS = 2 * 1024 * 1024

interface SearchTarget {
  key: string
  conversationId: string
  agentId: string | null
  file: string
  started: string
}

const starts = new Map<string, { identity: string; size: number; mtime: number; ctime: number; value: string }>()
async function startedAt(file: string, st: Stats): Promise<string> {
  try {
    const identity = `${st.dev}:${st.ino}:${st.birthtimeMs}`
    const cached = starts.get(file)
    // An undated header may gain its first timestamp on the next append.
    if (
      cached?.identity === identity &&
      (st.size > cached.size
        ? cached.value !== ''
        : st.size === cached.size && st.mtimeMs === cached.mtime && st.ctimeMs === cached.ctime)
    ) {
      cached.size = st.size
      cached.mtime = st.mtimeMs
      cached.ctime = st.ctimeMs
      return cached.value
    }
    const fh = await openTranscript(file)
    try {
      const b = await readWindow(fh, Buffer.allocUnsafe(Math.min(st.size, 16 * 1024)), 0)
      let value = ''
      for (const line of b.toString('utf8').split('\n')) {
        const t = timestampOf(parseEntry(line) ?? {})
        if (t) {
          value = t
          break
        }
      }
      starts.delete(file)
      starts.set(file, { identity, size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, value })
      if (starts.size > 512) starts.delete(starts.keys().next().value!)
      return value
    } finally {
      await fh.close()
    }
  } catch {
    /* unreadable — sorts last */
  }
  return ''
}

async function targets(ctx: CallerContext, ids: Set<string> | null, withSubagents: boolean): Promise<SearchTarget[]> {
  const scope = resolveScope(ctx)
  const want = ids ? new Set([...ids].map((id) => scope.aliases.get(id) ?? id)) : null
  const refs = listTranscripts(ctx, scope, true).filter((r) => !want || want.has(r.conversationId))
  const out: SearchTarget[] = []
  const withStart = []
  for (let i = 0; i < refs.length; i += 8) {
    ctx.signal?.throwIfAborted()
    withStart.push(
      ...(await Promise.all(
        refs.slice(i, i + 8).map(async (ref) => ({ ref, started: await startedAt(ref.file, ref.stat) })),
      )),
    )
  }
  withStart.sort((a, b) =>
    a.started === b.started ? a.ref.conversationId.localeCompare(b.ref.conversationId) : a.started < b.started ? 1 : -1,
  )
  for (const { ref, started } of withStart) {
    ctx.signal?.throwIfAborted()
    out.push({ key: ref.conversationId, conversationId: ref.conversationId, agentId: null, file: ref.file, started })
    for (const dir of withSubagents ? subagentDirs(ref) : [])
      for (const name of (await fsp.readdir(dir)).sort()) {
        const m = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/.exec(name)
        const file = path.join(dir, name)
        if (m && isPlainFile(file)) {
          out.push({
            key: `${ref.conversationId}/${m[1]}`,
            conversationId: ref.conversationId,
            agentId: m[1]!,
            file,
            started,
          })
        }
      }
  }
  return out
}

export async function searchSessions(ctx: CallerContext, args: Record<string, unknown>): Promise<ToolOutput> {
  const query = strArg(args.query, 'query', 1000)
  if (!query) throw new ArgError('query is required')
  const isRegex = boolArg(args.regex, 'regex', false)
  const caseSensitive = boolArg(args.case_sensitive, 'case_sensitive', false)
  const re = compileSearch(query, isRegex, caseSensitive)
  const kinds: Set<Kind> = kindsArg(args.kinds) ?? new Set(KINDS.filter((k) => k !== 'other'))
  const since = timeArg(args.since, 'since')
  const until = timeArg(args.until, 'until')
  const maxResults = intArg(args.max_results, 'max_results', 30, 1, 200)
  const context = intArg(args.context_chars, 'context_chars', 120, 0, 1000)
  const maxChars = maxCharsArg(args.max_chars)
  const withSubagents = boolArg(args.include_subagents, 'include_subagents', false)
  let ids: Set<string> | null = null
  if (args.session_ids !== undefined && args.session_ids !== null) {
    if (!Array.isArray(args.session_ids) || args.session_ids.length > 200) {
      throw new ArgError('session_ids must be a list of at most 200 ids')
    }
    ids = new Set(args.session_ids.filter(validConversationId))
  }
  const cursor: Cursor | null = decodeCursor(args.cursor)

  const prefilter = isRegex ? null : literalPrefilter(query, caseSensitive)
  const possible = isRegex ? undefined : literalBytes(query, caseSensitive)
  const list = await targets(ctx, ids, withSubagents)
  let ti = 0
  if (cursor) {
    ti = list.findIndex((t) => t.key === cursor.k)
    if (ti === -1) throw new ArgError('cursor refers to a transcript that is no longer in this project')
  }
  let out = ''
  let results = 0
  const targeted = !isRegex && ids?.size === 1 && list.length === 1
  const untilMs = performance.now() + TARGET_MS
  let checkpoint = SCAN_BUDGET_BYTES
  let scanned = 0
  let redactions = 0
  let oversized = 0
  let truncated = 0
  let next: Cursor | null = null
  const budget = maxChars - 800
  scan: for (; ti < list.length; ti++) {
    ctx.signal?.throwIfAborted()
    const t = list[ti]!
    const fh = await openTranscript(t.file)
    try {
      let startByte = 0
      let startIndex = 0
      if (cursor && t.key === cursor.k) {
        const size = (await fh.stat()).size
        // A cursor past the last (unterminated) line means this transcript is done.
        if (cursor.b < size && !(await isLineStart(fh, cursor.b))) {
          throw new ArgError('cursor does not match this transcript')
        }
        startByte = Math.min(cursor.b, size)
        startIndex = cursor.i
      }
      for await (const line of readLines(fh, startByte, startIndex, undefined, ctx.signal, possible)) {
        scanned += line.end - line.start + 1
        const after: Cursor = { k: t.key, i: line.index + 1, b: line.end + 1, c: 0 }
        if (line.text === null) oversized++
        else if (!prefilter || prefilter.test(line.text)) {
          const entry = parseEntry(line.text)
          const kind = entry ? classify(entry) : null
          if (entry && kind && kinds.has(kind) && inTimeRange(entry, since, until)) {
            let text = searchableText(entry, kind)
            if (isRegex && text.length > MAX_REGEX_CHARS) {
              text = text.slice(0, MAX_REGEX_CHARS)
              truncated++
            }
            const { count, snippets } = findSnippets(re, text, context)
            if (count > 0) {
              const r = redact(
                `${t.conversationId}${t.agentId ? ` agent=${t.agentId}` : ''} #${line.index} ${timestampOf(entry) || '-'} ${kind} (${count} match${count === 1 ? '' : 'es'})\n` +
                  snippets.map((s) => `  ${s}`).join('\n') +
                  '\n',
              )
              if (out.length + r.text.length > budget && results > 0) {
                next = { k: t.key, i: line.index, b: line.start, c: 0 }
                break scan
              }
              out += r.text.slice(0, budget)
              redactions += r.count
              results++
              if (results >= maxResults) {
                next = after
                break scan
              }
            }
          }
        }
        if (scanned >= checkpoint) {
          if (!targeted || scanned >= TARGET_BYTES || performance.now() >= untilMs) {
            next = after
            break scan
          }
          checkpoint = Math.min(TARGET_BYTES, scanned + SCAN_BUDGET_BYTES)
        }
      }
    } finally {
      await fh.close()
    }
  }
  const footer = JSON.stringify({
    query_kind: isRegex ? 'regex' : 'literal',
    transcripts: list.length,
    results,
    scanned_bytes: scanned,
    oversized_rows: oversized,
    truncated_entries: truncated,
    next_cursor: next ? encodeCursor(next) : null,
    done: next === null,
    redactions,
  })
  const note = oversized || truncated ? '(partial search: see oversized_rows and truncated_entries)\n' : ''
  return { blocks: [note + (out || '(no matches)'), footer], entries: results }
}
