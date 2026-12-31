// Take user's HookSettings → produce CLI-bound HookSettings where every
// local command hook points at our /api/hooks/<session>/<event>/<id>
// endpoint. Most events get an exec-form Node relay that reproduces the local
// command's stdout, stderr, and exit code inside the Linux CLI process, so
// Claude Code applies its own event-specific command-hook semantics (including
// exit 2). The per-tool events in HTTP_HOOK_EVENTS get a native http hook
// instead, answered with the body that has the same effect (http-hook-answer).
// Native argument conditions on command/HTTP hooks are evaluated by the
// dispatcher. Other handlers stay in the CLI, with bare tool names translated.

import { config } from '../config'
import type { HookHandler, HookMatcher, HookSettings, HookSource } from './types'
import { registerClientHooks, registerSessionHooks } from './registry'
import { hookCapability, selectEngineHooks } from './hook-capabilities'
import { queueHookNotices } from './hook-notices'
import { withClientGaps } from './client-post-hooks'
import type { PtySession } from '../types/pty'
import { matcherForCli } from './tool-names'
import { conditionForCli } from './hook-condition'
import { HTTP_HOOK_EVENTS, HTTP_HOOK_RELAY } from './http-hook-answer'
import { BASH_HOME_ENV, BASH_HOME_HEADER } from './hook-environment'
import { buildHookCommandRelay, HOOK_RELAY_TOKEN_ENV } from './command-relay'
import { relayTimeoutSeconds } from './startup-receipt'

/** Whether a relayed command hook goes to the CLI as a native http hook.
 *  Async hooks stay on the command relay: an http hook has no `asyncRewake`.
 *  `KAMIN_HOOK_HTTP=0` keeps every hook on the relay. */
function useHttpHook(event: string, h: HookHandler): boolean {
  if (process.env.KAMIN_HOOK_HTTP === '0') return false
  if (h.type !== 'command' || h.async || h.asyncRewake) return false
  return HTTP_HOOK_EVENTS.has(event)
}

/** The route's session segment in a chat's settings file (hook-caller.ts). */
export const CALLING_CHAT = 'current'

/** The client's hooks, for the settings file every process of the chat reads. */
export function rewriteClientHooksForCli(...args: Parameters<typeof rewriteHooksForCli>): HookSettings {
  return rewrite(CALLING_CHAT, registerClientHooks, ...args)
}

/**
 * Rewrite the user's hooks for a session and return the JSON shape that
 * goes into the CLI's settings.json:hooks. Side-effect: registers each
 * rewritten hook in the per-session registry so incoming webhook calls
 * can be matched back to their config.
 */
export function rewriteHooksForCli(
  sessionId: string,
  hooks: HookSettings,
  sourceFn: HookSource | ((m: HookMatcher) => HookSource),
  client?: Pick<PtySession, 'host' | 'launchConfig'>,
): HookSettings {
  return rewrite(sessionId, registerSessionHooks, sessionId, hooks, sourceFn, client)
}

function rewrite(
  route: string,
  register: typeof registerClientHooks,
  sessionId: string,
  hooks: HookSettings,
  sourceFn: HookSource | ((m: HookMatcher) => HookSource),
  client?: Pick<PtySession, 'host' | 'launchConfig'>,
): HookSettings {
  const selected = selectEngineHooks('claude', hooks, sourceFn)
  // With the client known, a hook it cannot run as needed gets its notice too (PP-4).
  queueHookNotices(
    sessionId,
    'claude',
    client ? withClientGaps('claude', selected, client, sessionId) : selected.notices,
  )
  const annotated = register(sessionId, selected.hooks, (m) => selected.sourceByMatcher.get(m)!)
  for (const hook of annotated.values()) {
    if (hookCapability('claude', hook.event).mode === 'bridge') hook.bridgeHook = true
  }
  const out: HookSettings = {}
  const proxyOrigin = `http://127.0.0.1:${config.port}`

  for (const [event, matchers] of Object.entries(selected.hooks)) {
    if (hookCapability('claude', event as keyof HookSettings).mode !== 'native') continue
    if (!Array.isArray(matchers)) continue
    const newMatchers = matchers.map((m) => {
      if (!m || !Array.isArray(m.hooks)) return m
      const newHandlers: HookHandler[] = m.hooks.map((h) => {
        const reg = annotated.get(h)
        if (!reg) return h
        const condition = conditionForCli(event, h.if)
        const translated = condition.cliIf === h.if ? h : { ...h, if: condition.cliIf }
        // LLM hooks still execute inside the CLI. Bare names can be mapped;
        // argument conditions need a CLI-side predicate/LLM continuation.
        if (h.type !== 'command' && h.type !== 'http') return condition.serverRule ? h : translated
        if (condition.serverRule) {
          reg.serverCondition = condition.serverRule
        }
        // These declarations are emitted into settings, where the CLI
        // ignores once. Only skill-frontmatter hooks have once semantics;
        // filtering settings hooks must not introduce a server-side limit.
        const once = h.once
        if (h.type === 'http' && !condition.serverRule) return translated
        if (!reg.blockedReason && h.type === 'command' && reg.effectiveHost === 'server' && !condition.serverRule)
          return translated

        const proxyUrl = `${proxyOrigin}/api/hooks/${route}/${encodeURIComponent(event)}/${reg.id}`

        // Per-tool events go out as native http hooks: the CLI sends them
        // in-process instead of starting a Node relay on every tool call. The
        // header names the credential's env var, so its value is substituted
        // only in the request and never appears in the declaration.
        if (h.type === 'http' || useHttpHook(event, h)) {
          const http: HookHandler = {
            type: 'http',
            url: proxyUrl,
            headers: {
              Authorization: `Bearer $${HOOK_RELAY_TOKEN_ENV}`,
              'X-Bridge-Hook-Relay': HTTP_HOOK_RELAY,
            },
            allowedEnvVars: [HOOK_RELAY_TOKEN_ENV],
          }
          if (h.timeout !== undefined) http.timeout = h.timeout
          if (condition.serverRule?.tool === 'Bash') {
            http.headers![BASH_HOME_HEADER] = `$${BASH_HOME_ENV}`
            http.allowedEnvVars!.push(BASH_HOME_ENV)
          }
          if (condition.cliIf !== undefined) http.if = condition.cliIf
          if (h.statusMessage !== undefined) http.statusMessage = h.statusMessage
          if (once !== undefined) http.once = once
          return http
        }

        // Keep command-hook semantics on both sides of the bridge. Exec-form
        // avoids quoting/token expansion in the container and works for sync,
        // async, and asyncRewake without event-specific HTTP translations.
        const relay: HookHandler = {
          type: 'command',
          command: 'node',
          args: [
            '-e',
            buildHookCommandRelay(
              proxyUrl,
              { event, type: h.type, host: reg.effectiveHost },
              condition.serverRule?.tool === 'Bash',
            ),
          ],
          timeout: relayTimeoutSeconds(reg),
          if: condition.cliIf,
          statusMessage: h.statusMessage,
          once,
        }
        if (h.async || h.asyncRewake) {
          relay.async = true
          relay.asyncRewake = h.asyncRewake
        }
        return relay
      })
      return { matcher: matcherForCli(event, m.matcher), hooks: newHandlers }
    })
    ;(out as Record<string, unknown>)[event] = newMatchers
  }
  return out
}
