import { createHash } from 'node:crypto'
import type { PtySession } from '../types/pty'
import { callKey } from './call-key'
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'

// The native pre-hook knows the child conversation; the gateway only sees
// arguments. Never attribute overlapping, indistinguishable calls by order.
const pending = new WeakMap<PtySession, Map<string, Map<string, { owner: string; until: number }>>>()
const fingerprint = (name: string, args: unknown) => createHash('sha256').update(callKey(name, args)).digest('hex')

export function observeFileCaller(session: PtySession, payload: Record<string, unknown>, start: boolean) {
  const call = payload.toolCall as { name?: string; id?: string; args?: unknown } | undefined
  const owner = payload.conversationId ?? payload.conversation_id
  if (!call?.id || !call.name?.startsWith('mcp_bridge_') || typeof owner !== 'string' || !owner) return
  const tool = call.name.slice('mcp_bridge_'.length)
  if (!['Read', 'Write', 'Edit', 'NotebookEdit'].includes(tool)) return
  const key = fingerprint(tool, call.args)
  const active = pending.get(session) ?? new Map<string, Map<string, { owner: string; until: number }>>()
  pending.set(session, active)
  const group = active.get(key) ?? new Map<string, { owner: string; until: number }>()
  const id = JSON.stringify([owner, call.id])
  if (start) group.set(id, { owner, until: Date.now() + 60000 })
  else group.delete(id)
  if (group.size && group.size <= 256) keepLatest(active, key, group, 512)
  else active.delete(key)
}

export function antigravityFileCaller(session: PtySession, _: unknown, name: string, args: unknown) {
  const group = pending.get(session)?.get(fingerprint(name, args))
  if (group?.size !== 1) return
  const entry = group.values().next().value!
  if (entry.until <= Date.now()) return
  entry.until = 0
  return entry.owner
}
