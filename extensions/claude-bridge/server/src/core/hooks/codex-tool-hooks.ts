// The connected execution boundary is the authenticated MCP endpoint.
// CLI events without a connected relay are classified by the common map.
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { withSyncSnapshotLock } from '../sync/lock'
import { getProjectSyncDir, getUserSyncDir, syncTurnedOff } from '../sync/storage'
import { projectSettingsFiles } from '../pty/user-config-snapshot'
import type { PtySession } from '../types/pty'
import { mergeClientHooks, unavailableHooks } from './source-merger'
import { removeSessionHooks, registerSessionHooks, listSession, registeredBy } from './registry'
import { callHook } from './background-hooks'
import {
  hookBlockedReason,
  hookCapability,
  runsInBackground,
  selectEngineHooks,
  TOOL_HOOK_EVENTS,
} from './hook-capabilities'
import { queueHookNotices, flushHookNotices } from './hook-notices'
import { noticeStoppedCall } from './stopped-call-notice'
import { BRIDGE_TOOL_PREFIX, matcherAccepts, matcherForCli, toolNames } from './tool-names'
import { relayCondition } from './hook-condition'
import { declarationsOf, onlyRemoved, takenAway } from './removed-hooks'
import type { HookInputPayload, RegisteredHook } from './types'
import {
  applyPostDecision,
  foldDecisions,
  parseHookDecision,
  type HookDecision,
} from '@kamin/bridge-contracts/hook-decision'
import { takeClientRan, withClientGaps } from './client-post-hooks'
import { recordOf } from '@kamin/bridge-contracts/is-record'

export const HOOK_SYNC_ERROR =
  'Workspace hooks could not be synchronized. Reconnect this chat after workspace sync succeeds.'

const events = TOOL_HOOK_EVENTS
type ToolEvent = (typeof events)[number]

/** One object for as long as hooks are only taken away: calls compare the object. */
const snapshots = new WeakMap<PtySession, { signature: string }>()
// A live chat which has used the project snapshot must not fall back to a
// different project's legacy index when an older client reconnects.
const scopedSessions = new WeakSet<PtySession>()
export function registerCodexToolHooks(session: PtySession, incomingProtocol?: number): void {
  if (!session.bearerHash) return
  const user = getUserSyncDir(session.bearerHash)
  const settings = [path.join(user, 'settings.json')]
  const scope = session.cwd ? getProjectSyncDir(session.bearerHash, session.cwd) : user
  if (session.cwd) settings.push(...projectSettingsFiles(scope))
  const scopedPlugins = path.join(scope, 'codex-tool-hooks.json')
  let merged
  try {
    if (incomingProtocol === 1 || session.launchConfig?.codexHookProtocol === 1) scopedSessions.add(session)
    const missingScopedSnapshot =
      scopedSessions.has(session) && !fs.existsSync(scopedPlugins) && !syncTurnedOff(session.bearerHash)
    merged = mergeClientHooks(
      session.cwd,
      settings,
      missingScopedSnapshot
        ? undefined
        : fs.existsSync(scopedPlugins)
          ? scopedPlugins
          : path.join(user, 'plugins.json'),
    )
    if (missingScopedSnapshot) {
      const guards = unavailableHooks(`${HOOK_SYNC_ERROR} Missing snapshot: ${scopedPlugins}`).PreToolUse!
      ;(merged.hooks.PreToolUse ??= []).push(...guards)
      for (const guard of guards) merged.sourceByMatcher.set(guard, { kind: 'user', client: true })
    }
  } catch {
    merged = { hooks: unavailableHooks(HOOK_SYNC_ERROR), sourceByMatcher: new Map() }
  }
  const selected = selectEngineHooks(
    'codex',
    merged.hooks,
    (group) => merged.sourceByMatcher.get(group) ?? { kind: 'user', client: true },
  )
  queueHookNotices(session.id, 'codex', withClientGaps('codex', selected, session, session.id))
  flushHookNotices(session)
  const signature = createHash('sha256')
    .update(
      JSON.stringify(
        Object.entries(selected.hooks).map(([event, groups]) =>
          (groups ?? []).map((m) => [event, m, selected.sourceByMatcher.get(m), m.hooks.map(hookBlockedReason)]),
        ),
      ),
    )
    .digest('hex')
  const snapshot = snapshots.get(session)
  if (snapshot?.signature === signature) return
  // Only Codex's own declarations: a leaving engine under the same session
  // ID keeps its registrations until its SessionEnd settles.
  const own = (hook: RegisteredHook) => hook.codexToolHook === true && !hook.antigravityHook
  const gone = snapshot && onlyRemoved(listSession(session.id).filter(own), declarationsOf(selected))
  if (gone) {
    snapshot.signature = signature
    removeSessionHooks(session.id, (hook) => gone.has(hook))
    return
  }
  snapshots.set(session, { signature })
  removeSessionHooks(session.id, own)
  const registered = registerSessionHooks(session.id, selected.hooks, (m) => selected.sourceByMatcher.get(m)!)
  for (const hook of registered.values()) {
    hook.codexToolHook = true
    if (hookCapability('codex', hook.event).mode === 'bridge') hook.bridgeHook = true
  }
}

export async function refreshCodexToolHooks(session: PtySession, signal?: AbortSignal, incomingProtocol?: number) {
  if (session.bearerHash)
    await withSyncSnapshotLock(session.bearerHash, () => {
      signal?.throwIfAborted()
      registerCodexToolHooks(session, incomingProtocol)
    })
}

export function hookToolError(message: string) {
  return { isError: true, content: [{ type: 'text', text: message }] }
}

/** Puts a hook's `ask` to the person: why the call must not run, or undefined
 *  once allowed. The gateway gives it (hook-ask.ts): the card reaches the
 *  session core, which this relay does not import. */
export type HookAsk = (
  tool: string,
  input: Record<string, unknown>,
  reason: string | undefined,
) => Promise<string | undefined>

export function codexToolCall(session: PtySession, tool: string, input: Record<string, unknown>) {
  if (session.engine !== 'codex') return
  const snapshot = snapshots.get(session)
  const sameHooks = () => snapshots.get(session) === snapshot
  const cliName = BRIDGE_TOOL_PREFIX + tool
  const hooks = listSession(session.id).flatMap((h) => {
    if (!events.some((event) => event === h.event) || !registeredBy(session, h)) return []
    if (matcherAccepts(matcherForCli(h.event, h.matcher), cliName)) return [{ h, toolName: cliName }]
    const name = toolNames(tool).find((alias) => matcherAccepts(h.matcher, alias))
    return name ? [{ h, toolName: name }] : []
  })
  if (!hooks.length) return
  const callId = randomUUID()
  const context = { cwd: session.cwd || session.host?.home, home: session.host?.home, bashHome: session.host?.home }
  // Every Codex hook is required: one that gives no decision denies the call.
  async function run(event: ToolEvent, data: Record<string, unknown> = {}): Promise<HookDecision> {
    const decisions: { decision: HookDecision; required: boolean }[] = []
    let current = input // a later hook sees the arguments an earlier one gave
    for (const { h, toolName } of hooks) {
      // The client already ran this post hook on the result before sending it (client-post-hooks).
      if (h.event !== event || (sameHooks() && takenAway(h))) continue
      const applies = matchesCondition(h, current)
      if (!h.blockedReason && applies === false) continue
      if (event !== 'PreToolUse' && takeClientRan(session.id, h.id, tool, current)) continue
      const payload: HookInputPayload = {
        hook_event_name: event,
        session_id: session.cliConversationId || session.id,
        ...(session.cwd ? { cwd: session.cwd } : {}),
        tool_use_id: callId,
        tool_name: toolName,
        tool_input: current,
        ...data,
      }
      let reason: string | undefined = h.blockedReason
      if (!reason) {
        if (session.launchConfig?.codexHookProtocol !== 1) reason = 'update the client to verify the local hook'
        else if (applies === undefined) reason = 'unsupported hook condition'
        else {
          const result = await callHook(session.id, h.id, payload, () => session.ws ?? null, session.tokenId, context)
          const decision = parseHookDecision(event, result)
          if (!sameHooks()) reason = 'hook configuration changed during execution; retry the call'
          else if (decision.failed && takenAway(h)) continue
          else if (decision.failed) {
            reason = decision.failed
            noticeStoppedCall(session, h, result)
          } else if (decision.verdict === 'deny')
            reason = decision.reason ? `blocked by the hook: ${decision.reason}` : 'blocked by the hook'
          else {
            if (event === 'PreToolUse' && decision.updatedInput) current = decision.updatedInput
            if (event !== 'PreToolUse' && decision.updatedOutput !== undefined) {
              const field = event === 'PostToolUse' ? 'tool_response' : 'error'
              data[field] = applyPostDecision(
                data[field],
                { verdict: 'pass', updatedOutput: decision.updatedOutput },
                String,
              )
            }
            decisions.push({ decision, required: true })
          }
        }
      }
      // A background hook that did not start forbids nothing either.
      if (reason && !runsInBackground(h.handler)) return { verdict: 'deny', reason }
    }
    return foldDecisions(decisions)
  }
  const refusal = (event: ToolEvent, reason = 'blocked by the hook') =>
    `${event} (${tool}): ${reason}${event === 'PreToolUse' ? '. Tool was not run.' : '. Tool already ran; its result was withheld.'}`
  let preContext: string | undefined
  function matchesCondition(h: RegisteredHook, args = input): boolean | undefined {
    return relayCondition(h.handler.if, tool, toolNames(tool), args, context)
  }
  const mustFinishInline = () =>
    hooks.some(({ h }) => h.event !== 'PreToolUse' && !runsInBackground(h.handler) && matchesCondition(h) !== false)
  return {
    get mustFinishInline() {
      return mustFinishInline()
    },
    before: async (ask: HookAsk) => {
      const decision = await run('PreToolUse')
      if (decision.verdict === 'deny') return refusal('PreToolUse', decision.reason)
      // The call goes on with the hook's arguments; the client checks its permissions on those.
      if (decision.updatedInput) {
        for (const key of Object.keys(input)) delete input[key]
        Object.assign(input, decision.updatedInput)
      }
      if (mustFinishInline() && ['Bash', 'PowerShell'].includes(tool) && input.run_in_background === true)
        return 'A workspace hook checks the finished command. Run this command in the foreground.'
      if (decision.verdict === 'ask') {
        const refused = await ask(tool, input, decision.reason)
        if (refused) return refusal('PreToolUse', refused)
        // The card can stay open for long: the approval is for the hooks it was asked under.
        if (!sameHooks()) return refusal('PreToolUse', 'hook configuration changed during execution; retry the call')
      }
      preContext = decision.additionalContext
    },
    after: async (result: unknown) => {
      const event = recordOf(result)?.isError === true ? 'PostToolUseFailure' : 'PostToolUse'
      const decision = await run(event, event === 'PostToolUse' ? { tool_response: result } : { error: result })
      return applyPostDecision(result, decision, (reason) => refusal(event, reason), [preContext])
    },
  }
}
