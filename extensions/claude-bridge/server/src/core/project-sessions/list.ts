// project_sessions_list and project_session_subagents (INC-2026-0072).
// Listing stats every candidate but opens only the files of the returned page,
// and then reads only a bounded head and tail of each.

import { bounds } from './tool-schemas'
import type fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { boolArg, intArg } from './args'
import { readSubagentMeta } from './agent-metadata'
import { plainFileStat } from './plain-files'
import { redact } from './redact'
import type { engineOf } from './render'
import { summarize } from './summary'
import { listTranscripts, resolveScope, subagentDirs, type CallerContext, type TranscriptRef } from './scope'
import { resolveTarget } from './target'
import type { ToolOutput } from './types'

const TITLE_CHARS = 120

function oneLine(s: string, max: number): string {
  const flat = redact(s.replace(/\s+/g, ' ').trim()).text
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

/** Engine and model fields of one listed chat. A chat that switched engines
 *  lists its segments in order; `engine`/`model` are the ones answering now. */
function engines(
  ref: TranscriptRef,
  engine: ReturnType<typeof engineOf> | null,
  model: string | null,
): Record<string, unknown> {
  const mixed = ref.mixed
  if (!mixed) return { engine, model }
  const active = mixed.segments[mixed.active]!
  return {
    engine: active.engine,
    model: active.model ?? model,
    segments: mixed.segments.map((s) => ({ engine: s.engine, model: s.model, started_at: s.startedAt })),
  }
}

export async function listSessions(ctx: CallerContext, args: Record<string, unknown>): Promise<ToolOutput> {
  const limit = intArg(args.limit, 'limit', bounds.conversations)
  const offset = intArg(args.offset, 'offset', bounds.offset)
  const includeArchived = boolArg(args.include_archived, 'include_archived', true)
  const scope = resolveScope(ctx)
  const refs = listTranscripts(ctx, scope, includeArchived).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
  const page = refs.slice(offset, offset + limit)
  const conversations = []
  for (const ref of page) {
    ctx.signal?.throwIfAborted()
    const { stat } = ref
    const { size, mtimeMs } = stat
    const s = await summarize(ref.file, stat)
    const live = ctx.live.find((l) => l.ids.includes(ref.conversationId))
    let subagents = 0
    for (const sub of subagentDirs(ref)) {
      try {
        subagents += (await fsp.readdir(sub)).filter((n) => /^agent-[A-Za-z0-9_-]+\.jsonl$/.test(n)).length
      } catch {
        /* none */
      }
    }
    conversations.push({
      session_id: ref.conversationId,
      title: s.title ? oneLine(s.title, TITLE_CHARS) : null,
      ...engines(ref, s.engine, s.model),
      started_at: s.startedAt,
      last_activity_at: new Date(mtimeMs).toISOString(),
      last_entry_at: s.lastEntryAt,
      size_bytes: size,
      lines: s.lines,
      subagents,
      source: ref.source,
      live: !!live,
      attached: !!live?.attached,
      self: ctx.selfIds.includes(ref.conversationId),
    })
  }
  const body = JSON.stringify(
    {
      project: ctx.cwd || null,
      total: refs.length,
      offset,
      returned: conversations.length,
      next_offset: offset + conversations.length < refs.length ? offset + conversations.length : null,
      conversations,
    },
    null,
    1,
  )
  return { blocks: [body], entries: conversations.length }
}

export async function listSubagents(ctx: CallerContext, args: Record<string, unknown>): Promise<ToolOutput> {
  const limit = intArg(args.limit, 'limit', bounds.agents)
  const offset = intArg(args.offset, 'offset', bounds.offset)
  const target = await resolveTarget(ctx, { session_id: args.session_id })
  const found: Array<{ id: string; dir: string; file: string; size: number; mtimeMs: number; stat: fs.Stats }> = []
  for (const dir of subagentDirs(target.ref)) {
    ctx.signal?.throwIfAborted()
    for (const name of await fsp.readdir(dir)) {
      const m = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/.exec(name)
      const file = path.join(dir, name)
      if (!m) continue
      const st = plainFileStat(file)
      if (!st) continue
      found.push({ id: m[1]!, dir, file, size: st.size, mtimeMs: st.mtimeMs, stat: st })
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const agents = []
  for (const a of found.slice(offset, offset + limit)) {
    ctx.signal?.throwIfAborted()
    const meta = (await readSubagentMeta(path.join(a.dir, `agent-${a.id}.meta.json`))) ?? {}
    const s = await summarize(a.file, a.stat)
    agents.push({
      agent_id: a.id,
      agent_type: typeof meta.agentType === 'string' ? meta.agentType : null,
      description: typeof meta.description === 'string' ? oneLine(meta.description, 300) : null,
      first_prompt: s.title ? oneLine(s.title, TITLE_CHARS) : null,
      started_at: s.startedAt,
      last_activity_at: new Date(a.mtimeMs).toISOString(),
      size_bytes: a.size,
      lines: s.lines,
    })
  }
  const body = JSON.stringify(
    {
      session_id: target.ref.conversationId,
      total: found.length,
      offset,
      returned: agents.length,
      next_offset: offset + agents.length < found.length ? offset + agents.length : null,
      agents,
    },
    null,
    1,
  )
  return { blocks: [body], conversationId: target.ref.conversationId, self: target.self, entries: agents.length }
}
