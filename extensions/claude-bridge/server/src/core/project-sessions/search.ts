// project_session_search: literal or regex search over every transcript of the
// caller's project (optionally their subagents), paged by a continuation cursor
// and bounded per call by results, output characters and scanned bytes.
//
// Order is conversation start time, newest first. The start time of a
// transcript never changes, so a cursor keyed by transcript stays valid while
// files grow; conversations started after the first page are not revisited.

import { bounds } from './tool-schemas'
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
import { isLineStart, openTranscript, readLines } from './line-reader'
import { includeReceipts, possibleReceipt, projectEntry } from './message-files'
import { searchTargets } from './search-targets'
import { redact } from './redact'
import { RegexSearch, SlowPattern } from './regex-search'
import { compileSearch, literalBytes, literalPrefilter } from './search-pattern'
import { findSnippets, type Found } from './search-snippets'
import { KINDS, classify, inTimeRange, searchableText, timestampOf, type Kind } from './render'
import { validConversationId, type CallerContext } from './scope'
import type { ToolOutput } from './types'

/** Broad searches use one slice. A named transcript can consume more slices
 * while the reader stays responsive, without another model turn. */
export const SCAN_BUDGET_BYTES = 8 * 1024 * 1024
const TARGET_BYTES = 320 * 1024 * 1024
const TARGET_MS = 1500

export async function searchSessions(ctx: CallerContext, args: Record<string, unknown>): Promise<ToolOutput> {
  const query = strArg(args.query, 'query', bounds.query)
  if (!query) throw new ArgError('query is required')
  const isRegex = boolArg(args.regex, 'regex', false)
  const caseSensitive = boolArg(args.case_sensitive, 'case_sensitive', false)
  const re = compileSearch(query, isRegex, caseSensitive)
  const kinds: Set<Kind> = kindsArg(args.kinds) ?? new Set(KINDS.filter((k) => k !== 'other'))
  const since = timeArg(args.since, 'since')
  const until = timeArg(args.until, 'until')
  const maxResults = intArg(args.max_results, 'max_results', bounds.results)
  // Older clients may ask for the entire message as context. Limit the
  // preview, preserving the hit and its index for a subsequent full read.
  const requested = intArg(args.context_chars, 'context_chars', { ...bounds.context, maximum: Number.MAX_SAFE_INTEGER })
  const context = Math.min(requested, bounds.context.maximum)
  const maxChars = maxCharsArg(args.max_chars)
  const withSubagents = boolArg(args.include_subagents, 'include_subagents', false)
  let ids: Set<string> | null = null
  if (args.session_ids !== undefined && args.session_ids !== null) {
    if (!Array.isArray(args.session_ids) || args.session_ids.length > bounds.sessions) {
      throw new ArgError('session_ids must be a list of at most ' + bounds.sessions + ' ids')
    }
    ids = new Set(args.session_ids.filter(validConversationId))
  }
  const cursor: Cursor | null = decodeCursor(args.cursor)

  const prefilter = isRegex ? null : literalPrefilter(query, caseSensitive)
  const possible = isRegex ? undefined : literalBytes(query, caseSensitive)
  const withReceipts = includeReceipts(possible)
  const list = await searchTargets(ctx, ids, withSubagents)
  let ti = 0
  if (cursor) {
    ti = list.findIndex((t) => t.key === cursor.k)
    if (ti === -1) throw new ArgError('cursor refers to a transcript that is no longer in this project')
  }
  let out = ''
  let results = 0
  const targeted = ids?.size === 1 && list.length === 1
  const untilMs = performance.now() + TARGET_MS
  let checkpoint = SCAN_BUDGET_BYTES
  let scanned = 0
  let redactions = 0
  let oversized = 0
  let next: Cursor | null = null
  const budget = maxChars - 800
  await using regex = isRegex ? new RegexSearch(re, context, ctx.signal) : null
  const find = async (text: string, at: string): Promise<Found> => {
    if (!regex) return findSnippets(re, text, context)
    try {
      return await regex.find(text)
    } catch (e) {
      if (!(e instanceof SlowPattern)) throw e
      throw new ArgError(
        `regex takes too long on ${at}: drop a leading .* or a repeated group, or search for literal text`,
      )
    }
  }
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
      for await (const line of readLines(
        fh,
        startByte,
        startIndex,
        undefined,
        ctx.signal,
        t.messageRoots ? withReceipts : possible,
      )) {
        scanned += line.end - line.start + 1
        const after: Cursor = { k: t.key, i: line.index + 1, b: line.end + 1, c: 0 }
        if (line.text === null) oversized++
        else if (!prefilter || prefilter.test(line.text) || (t.messageRoots && possibleReceipt(line.text))) {
          const entry = projectEntry(line.text, t.messageRoots)
          const kind = entry ? classify(entry) : null
          if (entry && kind && kinds.has(kind) && inTimeRange(entry, since, until)) {
            const text = searchableText(entry, kind)
            if (entry.sentAsFile) scanned += Buffer.byteLength(text)
            const { count, snippets } = await find(text, `${t.key} #${line.index}`)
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
    ...(context < requested && { context_chars: context, context_capped: true }),
    results,
    scanned_bytes: scanned,
    oversized_rows: oversized,
    next_cursor: next ? encodeCursor(next) : null,
    done: next === null,
    redactions,
  })
  const note = oversized ? '(partial search: see oversized_rows)\n' : ''
  return { blocks: [note + (out || '(no matches)'), footer], entries: results }
}
