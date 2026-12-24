// ChatGPT's native journal: codex writes one rollout per thread
// (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`). Each line is
// `{ timestamp, type, payload }` (codex-rs history RolloutItemWire). A child
// thread's `session_meta` names its parent in `source.subagent.thread_spawn`
// (`parent_thread_id`, `agent_role`) and its root in `session_id`; its
// `turn_context` names the model; its `event_msg`s end each turn
// (`task_complete` with `last_agent_message`, `turn_aborted`, `error`).
import fs from 'node:fs'
import path from 'node:path'
import { readJsonl } from './claude-shape'
import type { ChildFacts } from './facts'

interface Thread {
  id: string
  session?: string
  parent: string | null
  role?: string
  facts: Omit<ChildFacts, 'id' | 'parent' | 'type'>
}

function rollouts(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  if (fs.statSync(dir).isFile()) return [dir]
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => path.join(dir, name))
}

function readThread(file: string): Thread | undefined {
  let thread: Thread | undefined
  for (const line of readJsonl(file)) {
    const payload = (line.payload ?? {}) as Record<string, unknown>
    if (line.type === 'session_meta' && !thread) {
      const spawn = ((payload.source as { subagent?: { thread_spawn?: Record<string, unknown> } } | undefined)?.subagent
        ?.thread_spawn ?? {}) as { parent_thread_id?: string; agent_role?: string }
      const parent = spawn.parent_thread_id ?? (payload.parent_thread_id as string | undefined) ?? null
      const role = spawn.agent_role ?? (payload.agent_role as string | undefined)
      thread = {
        id: String(payload.id),
        session: payload.session_id as string | undefined,
        parent,
        role,
        facts: { calls: 0 },
      }
      continue
    }
    if (!thread) continue
    const facts = thread.facts
    if (line.type === 'turn_context' && typeof payload.model === 'string') facts.model ??= payload.model
    if (line.type === 'response_item') {
      const kind = String(payload.type ?? '')
      if (kind.endsWith('_call')) facts.calls = (facts.calls ?? 0) + 1
      if (kind === 'message' && payload.role === 'assistant') {
        const text = (payload.content as Array<{ type?: string; text?: string }> | undefined)
          ?.filter((part) => part.type === 'output_text' && part.text)
          .map((part) => part.text)
          .join('\n')
        if (text) facts.result = text
      }
    }
    if (line.type === 'event_msg') {
      if (payload.type === 'task_started' || payload.type === 'turn_started') facts.state = 'running'
      if (payload.type === 'task_complete' || payload.type === 'turn_complete') {
        facts.state = 'completed'
        if (typeof payload.last_agent_message === 'string') facts.result = payload.last_agent_message
      }
      if (payload.type === 'turn_aborted') facts.state = 'stopped'
      if (payload.type === 'error') facts.state = 'failed'
    }
  }
  return thread
}

/** The children of `root` (a thread id; the one thread without a parent when
 *  absent) at any depth, from the rollouts under `dir`. */
export function codexNative(dir: string, root?: string): ChildFacts[] {
  const threads = rollouts(dir)
    .map(readThread)
    .filter((t): t is Thread => !!t)
  const top = root ?? threads.find((t) => t.parent === null && threads.some((c) => c.parent === t.id))?.id
  if (!top) return []
  const inTree = new Set([top])
  for (let grew = true; grew;) {
    grew = false
    for (const t of threads)
      if (t.parent && inTree.has(t.parent) && !inTree.has(t.id)) {
        inTree.add(t.id)
        grew = true
      }
  }
  return threads
    .filter((t) => t.id !== top && inTree.has(t.id))
    .map((t) => ({ id: t.id, parent: t.parent === top ? null : t.parent, type: t.role, ...t.facts }))
}
