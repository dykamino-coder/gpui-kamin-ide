// Claude-shape journals: what Claude's CLI writes natively, and what Bridge
// writes for every engine (`<session>.jsonl` and `<session>/subagents/agent-<id>.jsonl`
// with its `.meta.json`). One scan reads spawns, receipts and a child's own work.
import fs from 'node:fs'
import path from 'node:path'
import type { ChildEnd, ChildFacts } from './facts'

export interface JournalScan {
  /** Agent calls of this journal: call id → the child type it asked for. */
  spawns: Map<string, string | undefined>
  /** The end each call's receipt reports, and the child it names. */
  receipts: Map<string, { child?: string; state?: ChildEnd }>
  /** Ends reported by task notifications, by child id. */
  notices: Map<string, ChildEnd>
  model?: string
  calls: number
  result?: string
}

const SPAWN_TOOLS = new Set(['Agent', 'Task'])

export function readJsonl(file: string): Record<string, unknown>[] {
  if (!fs.existsSync(file)) return []
  const rows: Record<string, unknown>[] = []
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      rows.push(JSON.parse(line) as Record<string, unknown>)
    } catch {
      // A torn last line while the engine writes: skipped.
    }
  }
  return rows
}

export function endOf(status: unknown): ChildEnd | undefined {
  if (status === 'completed') return 'completed'
  if (status === 'failed' || status === 'error') return 'failed'
  if (status === 'stopped' || status === 'killed' || status === 'cancelled' || status === 'interrupted')
    return 'stopped'
  return undefined
}

type Block = { type?: string; name?: string; id?: string; text?: string; tool_use_id?: string; is_error?: boolean }

export function scanJournal(rows: Record<string, unknown>[]): JournalScan {
  const scan: JournalScan = { spawns: new Map(), receipts: new Map(), notices: new Map(), calls: 0 }
  for (const row of rows) {
    const message = row.message as { model?: string; content?: unknown } | undefined
    if (row.type === 'system' && row.subtype === 'task_notification') {
      const end = endOf(row.status)
      if (end && typeof row.task_id === 'string') scan.notices.set(row.task_id, end)
    }
    const content = message?.content
    if (typeof content === 'string') {
      for (const notice of content.matchAll(/<task-id>([^<]+)<\/task-id>[\s\S]*?<status>([^<]+)<\/status>/g)) {
        const end = endOf(notice[2]!.trim())
        if (end) scan.notices.set(notice[1]!.trim(), end)
      }
      continue
    }
    if (!Array.isArray(content)) continue
    if (row.type === 'assistant') {
      if (message?.model && !scan.model && message.model !== '<synthetic>') scan.model = message.model
      const texts: string[] = []
      for (const block of content as Block[]) {
        if (block.type === 'tool_use') {
          scan.calls++
          if (block.id && block.name && SPAWN_TOOLS.has(block.name)) {
            const input = (block as { input?: { subagent_type?: string } }).input
            scan.spawns.set(block.id, input?.subagent_type)
          }
        } else if (block.type === 'text' && block.text) texts.push(block.text)
      }
      if (texts.length) scan.result = texts.join('\n')
    } else if (row.type === 'user') {
      const receipt = row.toolUseResult as { agentId?: string; status?: string } | undefined
      for (const block of content as Block[]) {
        if (block.type !== 'tool_result' || !block.tool_use_id) continue
        const state = block.is_error ? 'failed' : endOf(receipt?.status)
        const before = scan.receipts.get(block.tool_use_id)
        scan.receipts.set(block.tool_use_id, {
          child: receipt?.agentId ?? before?.child,
          state: state ?? before?.state,
        })
      }
    }
  }
  return scan
}

export interface ChildFile {
  id: string
  meta: { agentType?: string; toolUseId?: string; model?: string }
  scan: JournalScan
}

/** Every child journal of a subagents folder, read whole. */
export function childFiles(subagents: string): ChildFile[] {
  const names = fs.existsSync(subagents) ? fs.readdirSync(subagents) : []
  const out: ChildFile[] = []
  for (const name of names.sort()) {
    const id = /^agent-([\w-]{1,128})\.jsonl$/.exec(name)?.[1]
    if (!id) continue
    let meta: ChildFile['meta'] = {}
    try {
      meta = JSON.parse(fs.readFileSync(path.join(subagents, `agent-${id}.meta.json`), 'utf8')) as ChildFile['meta']
    } catch {
      // A child without meta keeps its id only.
    }
    out.push({ id, meta, scan: scanJournal(readJsonl(path.join(subagents, name))) })
  }
  return out
}

/** Claude's CLI journal as the native side: the parent is the journal that
 *  holds the spawning call; the end is the receipt's or the notice's. */
export function claudeNative(session: string, subagents: string): ChildFacts[] {
  const root = scanJournal(readJsonl(session))
  const files = childFiles(subagents)
  const owners: Array<{ id: string | null; scan: JournalScan }> = [{ id: null, scan: root }, ...files]
  return files.map(({ id, meta, scan }) => {
    const call =
      meta.toolUseId ?? owners.flatMap((o) => [...o.scan.receipts].filter(([, r]) => r.child === id).map(([c]) => c))[0]
    const owner = owners.find((o) => (call && o.scan.spawns.has(call)) || (call && o.scan.receipts.has(call)))
    const receipt = call ? owner?.scan.receipts.get(call) : undefined
    const notice = owners.map((o) => o.scan.notices.get(id)).find(Boolean)
    return {
      id,
      parent: owner?.id ?? null,
      type: meta.agentType ?? (call ? owner?.scan.spawns.get(call) : undefined),
      model: scan.model ?? meta.model,
      calls: scan.calls,
      result: scan.result,
      state: notice ?? receipt?.state ?? 'running',
    }
  })
}
