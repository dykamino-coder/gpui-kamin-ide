import { agentReceipt, agentNotices, isAgentTerminal } from './agent-receipt.js'
import type { JsonlEntry, ToolResultBlock, ToolUseBlock } from './transcript-model.js'
import { lineEngine } from './line-engine.js'

// A bounded lifecycle projection for the Agents panel. No prompt, output,
// image, thinking or parent transcript is retained by the background scan.
type Maybe = string | undefined
type Row = { type: string; timestamp?: Maybe; [key: string]: unknown }
type Run = { spawn: Row; engine: string; receipt?: Row; child?: Maybe; end?: Row; endedAt?: Maybe }
type Ended = 'completed' | 'failed' | 'stopped'
/** One spawn of this transcript: its call, the child it started and how it ended. */
export interface AgentLink {
  call: string
  child?: Maybe
  status?: Ended | undefined
  endedAt?: Maybe
}
const MAX_RUNS = 128
const field = (v: unknown, max = 128) => (typeof v === 'string' ? v.slice(0, max) : undefined)
const key = (v: unknown) => (typeof v === 'string' && v.length <= 256 ? v : undefined)

const receiptOf = (run: Run) => run.receipt?.toolUseResult as { agentId?: string; status?: string } | undefined
/** A blocking call ends with its receipt, a launch with its notification, any with a switch away. */
function ended(run: Run): Ended | undefined {
  if (run.end) return (run.end.subtype === 'engine_switch' ? 'stopped' : run.end.status) as Ended
  if (!run.receipt || run.child) return undefined
  const block = (run.receipt.message as { content?: Array<{ is_error?: boolean }> } | undefined)?.content?.[0]
  const returned = receiptOf(run)?.status
  if (block?.is_error) return 'failed'
  return isAgentTerminal(returned) ? returned : undefined
}
export class AgentHistoryIndex {
  private runs = new Map<string, Run>()
  private children = new Map<string, string>()
  private latest?: string | undefined
  private events = new Map<Row, string>()
  private followUps = new Set<string>()
  private dirty = false

  clone(): AgentHistoryIndex {
    const next = new AgentHistoryIndex()
    next.runs = new Map(this.runs)
    next.children = new Map(this.children)
    next.latest = this.latest
    next.events = new Map(this.events)
    next.followUps = new Set(this.followUps)
    next.dirty = next.runs.size > 0
    return next
  }

  /** Record the position only when this row changed the retained lifecycle.
   * The watcher can then rebuild the links without caching any tool inputs. */
  addTracked(entry: JsonlEntry): boolean {
    const wasDirty = this.dirty
    this.dirty = false
    this.add(entry)
    const changed = this.dirty
    this.dirty ||= wasDirty
    return changed
  }

  add(entry: JsonlEntry): void {
    const content = entry.message?.content
    if (entry.type === 'assistant' && Array.isArray(content)) {
      for (const block of content) {
        if (block?.type !== 'tool_use') continue
        if (block.name !== 'Agent') {
          if (block.name === 'SendMessage' || block.name === 'TeamDelete') this.teamTool(block, entry.timestamp)
          continue
        }
        const id = key(block.id)
        if (!id || this.runs.has(id)) continue
        if (this.runs.size === MAX_RUNS) {
          const oldest = this.runs.keys().next().value!
          const child = this.runs.get(oldest)?.child
          if (child && this.children.get(child) === oldest) this.children.delete(child)
          this.runs.delete(oldest)
        }
        this.latest = id
        const raw = block.input
        const input = {
          name: field(raw?.name),
          description: field(raw?.description, 256),
          team_name: field(raw?.team_name),
          subagent_type: field(raw?.subagent_type),
        }
        this.runs.set(id, {
          engine: lineEngine(entry),
          spawn: {
            type: 'assistant',
            ...(entry.engine !== undefined && { engine: field(entry.engine) }),
            timestamp: field(entry.timestamp),
            message: { content: [{ type: 'tool_use', name: 'Agent', id, input }] },
          },
        })
        this.dirty = true
      }
    } else if (this.runs.size && entry.type === 'user') {
      if (typeof content === 'string') this.notice(content, entry.timestamp)
      else if (Array.isArray(content))
        for (const block of content) {
          if (block?.type === 'tool_result') this.result(entry, block)
          else if (block?.type === 'text') this.notice(block.text, entry.timestamp)
        }
    } else if (this.runs.size && entry.type === 'system') {
      const row = entry as unknown as Row
      if (row.subtype === 'task_notification') this.finish(key(row.task_id), row.status, entry.timestamp)
      else if (row.subtype === 'engine_switch') this.switched(row)
    }
  }

  links(): AgentLink[] {
    const links: AgentLink[] = []
    for (const [call, run] of this.runs) {
      const status = ended(run)
      const endedAt = status ? (run.endedAt ?? (run.end ? undefined : run.receipt?.timestamp)) : undefined
      links.push({ call, child: run.child ?? receiptOf(run)?.agentId, status, endedAt })
    }
    return links
  }

  // Keep team events next to the last launch seen. A later launch can reuse
  // a name, so replaying all notices at the end can finish the wrong child.
  private teamEvent(row: Row): void {
    if (!this.latest) return
    if (this.events.size === MAX_RUNS * 2) this.events.delete(this.events.keys().next().value!)
    this.events.set(row, this.latest)
    this.dirty = true
  }

  private teamTool(block: ToolUseBlock, timestamp?: string): void {
    const id = key(block.id)
    if (!id || !this.latest) return
    const name = block.name
    const recipient = field(block.input?.recipient)
    const team = field(block.input?.team_name)
    const type = field(block.input?.type)
    if (name === 'SendMessage' && recipient) {
      if (type && type !== 'message' && type !== 'shutdown_request') return
      if (this.followUps.size === MAX_RUNS) this.followUps.delete(this.followUps.values().next().value!)
      this.followUps.add(id)
    } else if (name !== 'TeamDelete' || !team) return
    const input = name === 'SendMessage' ? { recipient, type } : { team_name: team }
    const content = [{ type: 'tool_use', id, name, input }]
    this.teamEvent({ type: 'assistant', timestamp: field(timestamp), message: { content } })
  }

  private teamNotice(text: string, timestamp?: string): void {
    const pattern = /<teammate-message\s+teammate_id="([^"]{1,128})"[^>]*>([\s\S]*?)<\/teammate-message>/g
    for (const [, sender, body] of text.matchAll(pattern)) {
      if (!sender || !body || body.length > 8192) continue
      try {
        const notice = JSON.parse(body)
        const type = notice?.type
        if (!['idle_notification', 'shutdown_approved', 'shutdown_response', 'teammate_terminated'].includes(type))
          continue
        const emitted = field(notice.timestamp, 40)
        const data = JSON.stringify({
          type,
          timestamp: emitted && Number.isFinite(Date.parse(emitted)) ? emitted : undefined,
        })
        const content = `<teammate-message teammate_id="${sender}">${data}</teammate-message>`
        this.teamEvent({ type: 'user', timestamp: field(timestamp), message: { content } })
      } catch {
        // Ordinary teammate chat is free text.
      }
    }
  }

  private result(entry: JsonlEntry, block: ToolResultBlock): void {
    const id = block.tool_use_id
    if (this.followUps.delete(id)) {
      const content = [{ type: 'tool_result', tool_use_id: id, is_error: !!block.is_error }]
      this.teamEvent({ type: 'user', timestamp: field(entry.timestamp), message: { content } })
      return
    }
    const run = this.runs.get(id)
    if (!run || run.receipt) return
    const stats = (entry as unknown as { toolUseResult?: Record<string, unknown> }).toolUseResult
    const parsed = agentReceipt(block.content)
    const file = key(parsed.teammateId) || key(stats?.agentId) || parsed.fileId
    const teammate = parsed.teammate
      ? 'Spawned successfully' + (parsed.name ? '\nname: ' + field(parsed.name) : '')
      : ''
    const async = parsed.background
    const child = key(block.asyncAgentId) || (async ? file : undefined)
    if (child) this.children.set(child, id)
    const receipt = {
      type: 'user',
      timestamp: field(entry.timestamp),
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: id,
            asyncAgentId: child,
            is_error: !!block.is_error,
            content: async ? 'Async agent launched' : teammate,
          },
        ],
      },
      toolUseResult: {
        agentId: file,
        agentType: field(stats?.agentType),
        status: field(stats?.status),
        resolvedModel: field(stats?.resolvedModel),
      },
    }
    this.runs.set(id, { ...run, receipt, child })
    this.dirty = true
  }

  private notice(text: string, timestamp?: string): void {
    if (typeof text !== 'string') return
    if (text.includes('<teammate-message')) this.teamNotice(text, timestamp)
    if (!this.children.size || !text.includes('<task-notification>')) return
    for (const { child, status } of agentNotices(text)) this.finish(child, status, timestamp)
  }

  /** An agent lives in its engine's process, which a switch retires with no record
   *  of the child after it: the marker is its end, in the links and the rows. */
  private switched(row: Row): void {
    const [to, at, fromEngine] = [field(row.engine), field(row.timestamp, 40), field(row.fromEngine)]
    if (!to) return
    const end = { type: 'system', subtype: 'engine_switch', engine: to, fromEngine, timestamp: at }
    for (const [id, run] of this.runs) {
      if (ended(run) || run.engine === to) continue
      this.runs.set(id, { ...run, end, endedAt: at })
      this.dirty = true
    }
  }

  private finish(child: string | undefined, status: unknown, at?: string): void {
    const id = child && this.children.get(child)
    const run = id && this.runs.get(id)
    if (!id || !run || run.end || !isAgentTerminal(status)) return
    const end = { type: 'system', subtype: 'task_notification', task_id: child, status }
    this.runs.set(id, { ...run, end, endedAt: field(at, 40) })
    this.dirty = true
  }

  snapshot(): Row[] | undefined {
    if (!this.dirty) return undefined
    this.dirty = false
    const rows: Row[] = []
    const events = new Map<string, Row[]>()
    for (const [row, id] of this.events) {
      const list = events.get(id) ?? []
      list.push(row)
      events.set(id, list)
    }
    for (const [id, run] of this.runs) {
      rows.push(run.spawn)
      if (run.receipt) rows.push(run.receipt)
      if (run.end) rows.push(run.end)
      const team = events.get(id)
      if (team) rows.push(...team)
    }
    return rows
  }
}
