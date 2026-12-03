import fs from 'node:fs'
import { createHash } from 'node:crypto'
import type { JsonlEntry } from '../../shared/jsonl-types'
import { visitLinesBackwards } from '../conversation/unified-log'
import type { EngineDriver } from './engine-driver'
import type { PtySession } from './types'

interface ShownMessage {
  uuid: string
  timestamp: string
  blocks: Map<number, string>
}
interface ShownTurn {
  working: boolean
  messages: Map<string, ShownMessage>
}
const turns = new Map<string, ShownTurn>()
const observed = new WeakSet<object>()

/** Capture semantic text actually sent to a client, never terminal escape sequences. */
export function observeSwitchTurn(frame: Record<string, unknown>): void {
  if (observed.has(frame)) return
  observed.add(frame)
  const id = frame.sessionId
  if (typeof id !== 'string') return
  if (frame.type === 'session:activity') {
    const prior = turns.get(id)
    const working = frame.isWorking === true
    if (working && !prior?.working) turns.set(id, { working, messages: new Map() })
    else if (prior) prior.working = working
    return
  }
  if (frame.type !== 'streaming:entry' && frame.type !== 'streaming:delta') return
  let turn = turns.get(id)
  if (!turn) turns.set(id, (turn = { working: true, messages: new Map() }))
  if (frame.type === 'streaming:entry') {
    const entry = frame.entry as JsonlEntry | undefined
    if (entry?.type !== 'assistant' || entry.isSidechain || !entry.message?.id) return
    const blocks = new Map<number, string>()
    const content = entry.message.content
    if (typeof content === 'string') blocks.set(0, content)
    else
      content?.forEach((block, index) => {
        if (block.type === 'text') blocks.set(index, block.text ?? '')
      })
    turn.messages.set(entry.message.id, {
      uuid: entry.uuid,
      timestamp: entry.timestamp ?? new Date().toISOString(),
      blocks,
    })
  } else if (frame.kind === 'text' && typeof frame.msgId === 'string' && typeof frame.appendText === 'string') {
    const message = turn.messages.get(frame.msgId)
    const index = typeof frame.blockIdx === 'number' ? frame.blockIdx : 0
    if (message) message.blocks.set(index, (message.blocks.get(index) ?? '') + frame.appendText)
  }
}

export function forgetSwitchTurn(id: string): void {
  turns.delete(id)
}

function size(file: string | null): number {
  try {
    return file ? fs.statSync(file).size : 0
  } catch {
    return 0
  }
}

function missingText(sessionId: string, file: string | null): JsonlEntry[] {
  const shown = turns.get(sessionId)?.messages
  if (!shown?.size) return []
  const recorded = new Map<string, string[]>()
  if (file)
    visitLinesBackwards(file, (line) => {
      let entry: JsonlEntry
      try {
        entry = JSON.parse(line) as JsonlEntry
      } catch {
        return false
      }
      const content = entry.message?.content
      if (entry.type === 'user' && !entry.isSidechain) {
        // The CLI's interruption notice and tool results belong to this turn.
        if (Array.isArray(content) && content.some((block) => block.type === 'tool_result')) return false
        const text =
          typeof content === 'string'
            ? content
            : content
                ?.filter((b) => b.type === 'text')
                .map((b) => b.text)
                .join('')
        if (text && !text.includes('[Request interrupted by user]')) return true
      }
      const key = entry.message?.id
      if (entry.type === 'assistant' && !entry.isSidechain && key && shown.has(key)) {
        const text =
          typeof content === 'string'
            ? content
            : (content
                ?.filter((b) => b.type === 'text')
                .map((b) => b.text)
                .join('') ?? '')
        const parts = recorded.get(key) ?? []
        parts.unshift(text)
        recorded.set(key, parts)
      }
      return false
    })
  const entries: JsonlEntry[] = []
  for (const [id, message] of shown) {
    const text = [...message.blocks]
      .sort(([a], [b]) => a - b)
      .map(([, value]) => value)
      .join('')
    if (!text) continue
    const native = recorded.get(id)?.join('') ?? ''
    if (native.includes(text)) continue
    const missing = native && text.startsWith(native) ? text.slice(native.length) : text
    const uuid = `bridge-interrupted-${createHash('sha256')
      .update(message.uuid + missing)
      .digest('hex')}`
    entries.push({
      type: 'assistant',
      uuid,
      timestamp: message.timestamp,
      sessionId,
      interruptedByUser: true,
      bridgeRecovery: { shownText: text },
      message: { id, role: 'assistant', content: [{ type: 'text', text: missing }] },
    })
  }
  return entries
}

/** Stop through the driver's normal mechanism; its native writer gets a bounded
 * grace period before teardown. A silent or stuck CLI cannot lose shown text. */
export async function settleSwitchTurn(
  session: PtySession,
  driver: EngineDriver,
  file: string | null,
): Promise<{ entries: JsonlEntry[]; timedOut: boolean }> {
  const control = driver.switchTurn
  if (!control?.working(session)) return { entries: missingText(session.id, file), timedOut: false }
  let interrupted = false
  void Promise.resolve()
    .then(() => control.interrupt(session))
    .then(
      () => {
        interrupted = true
      },
      () => {},
    )
  const deadline = Date.now() + 2000
  let previous = size(file)
  let stableSince = Date.now()
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25))
    const current = size(file)
    if (current !== previous) {
      previous = current
      stableSince = Date.now()
    }
    if (interrupted && !control.working(session) && Date.now() - stableSince >= 200)
      return { entries: missingText(session.id, file), timedOut: false }
  }
  return { entries: missingText(session.id, file), timedOut: true }
}
