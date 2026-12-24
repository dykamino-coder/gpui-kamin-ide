// In-memory registry of registered hooks per session. Each entry maps a
// uuid (carried in the proxy URL `…/hooks/:sessionId/:event/:hookId`) to
// the original user-supplied handler config so the bridge can route an
// incoming webhook back to the correct hook implementation.

import { randomUUID } from 'crypto'
import { forgetModelNotes } from '../pty/model-notes'
import { runtimeCounter } from '../utils/runtime-counters'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import type { PtySession } from '../types/pty'
import type { HookEvent, HookHandler, HookMatcher, HookSettings, HookSource, RegisteredHook } from './types'
import { hookBlockedReason } from './hook-capabilities'
import { resolveHost } from './host-resolver'

/** Map<sessionId, Map<hookId, RegisteredHook>>. */
const bySession: Map<string, Map<string, RegisteredHook>> = new Map()
runtimeCounter('hookSessions', () => bySession.size)
runtimeCounter('hookHandlers', () => [...bySession.values()].reduce((sum, hooks) => sum + hooks.size, 0))

/** The chat ended: its hooks go, and with them what the model was told about them and its MCP servers. */
export function clearSession(sessionId: string): void {
  bySession.delete(sessionId)
  forgetModelNotes(sessionId)
}

export function getHook(sessionId: string, hookId: string): RegisteredHook | undefined {
  return bySession.get(sessionId)?.get(hookId)
}

/** Handlers registered for the session (health journal). */
export function sessionHookCount(sessionId: string): number {
  return bySession.get(sessionId)?.size ?? 0
}

export function listSession(sessionId: string): RegisteredHook[] {
  return Array.from(bySession.get(sessionId)?.values() ?? [])
}

/** Which engine registered a declaration (codex-tool-hooks.ts,
 * antigravity-hooks.ts, proxy-rewriter.ts). One session ID hosts the
 * registrations of every engine the chat moved through. */
export function registeredBy(session: PtySession, hook: RegisteredHook): boolean {
  const mark = hook.antigravityHook ? 'antigravityHook' : hook.codexToolHook ? 'codexToolHook' : null
  return mark === (capabilitiesOf(session.engine)?.hookMark ?? null)
}

export function removeSessionHooks(sessionId: string, predicate: (hook: RegisteredHook) => boolean): void {
  const bucket = bySession.get(sessionId)
  if (bucket) for (const [id, hook] of bucket) if (predicate(hook)) bucket.delete(id)
  if (bucket?.size === 0) bySession.delete(sessionId)
}

/** Re-insert previously snapshotted hooks (e.g. deferred SessionEnd of a sleeping chat). */
export function restoreSessionHooks(sessionId: string, hooks: RegisteredHook[]): void {
  if (!hooks.length) return
  let bucket = bySession.get(sessionId)
  if (!bucket) {
    bucket = new Map()
    bySession.set(sessionId, bucket)
  }
  for (const hook of hooks) bucket.set(hook.id, hook)
}

/**
 * Register every hook in a HookSettings JSON. Returns the same object
 * with each handler annotated by `__hookId` for the rewriter to use.
 */
export function registerSessionHooks(
  sessionId: string,
  hooks: HookSettings,
  sourceFn: HookSource | ((m: HookMatcher) => HookSource),
): Map<HookHandler, RegisteredHook> {
  let bucket = bySession.get(sessionId)
  if (!bucket) {
    bucket = new Map()
    bySession.set(sessionId, bucket)
  }
  const annotated = new Map<HookHandler, RegisteredHook>()
  const resolveSource = (m: HookMatcher): HookSource => (typeof sourceFn === 'function' ? sourceFn(m) : sourceFn)

  for (const [event, matchers] of Object.entries(hooks)) {
    if (!Array.isArray(matchers)) continue
    for (const m of matchers) {
      if (!m || !Array.isArray(m.hooks)) continue
      const source = resolveSource(m)
      for (const h of m.hooks) {
        const id = randomUUID()
        // Plugin commands and commands from the client's own synced settings
        // reference files and binaries on the client host. They are written
        // for plain Claude Code and do not know the bridge-only `host`
        // extension, so their default must be local even for events otherwise
        // preferred on server; in the container such a command only fails.
        // Settings read from the server's own disk are the mirror case: their
        // commands name the container's files, for every event alike. Before,
        // the per-event default split one project file across both hosts
        // (SubagentStart ran here, PreCompact on the client, where its path
        // did not exist).
        const explicitHost = h.type === 'command' ? h.host : undefined
        const settingsFile = source.kind === 'user' || source.kind === 'project'
        const clientCommand = source.kind === 'plugin' || (settingsFile && source.client === true)
        const homeHost = clientCommand ? 'local' : settingsFile ? 'server' : undefined
        const effectiveHost =
          homeHost && h.type === 'command' && (!explicitHost || explicitHost === 'auto')
            ? homeHost
            : resolveHost(event as HookEvent, h, m.matcher)
        const reg: RegisteredHook = {
          id,
          sessionId,
          event: event as HookEvent,
          matcher: m.matcher,
          handler: h,
          source,
          effectiveHost,
          blockedReason: hookBlockedReason(h),
        }
        bucket.set(id, reg)
        annotated.set(h, reg)
      }
    }
  }
  return annotated
}
