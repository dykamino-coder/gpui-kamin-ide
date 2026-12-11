// The connected execution boundary is the authenticated MCP endpoint.
// CLI events without a connected relay are classified by the common map.
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { withSyncSnapshotLock } from '../sync/lock'
import { getProjectSyncDir, getUserSyncDir } from '../sync/storage'
import { INTERACTIVE_TOOLS } from '../pty/interactive-tools'
import { record } from '../pty/mcp-modern'
import type { PtySession } from '../types/pty'
import { mergeClientHooks, unavailableHooks } from './source-merger'
import { removeSessionHooks, registerSessionHooks, listSession } from './registry'
import { dispatchHook } from './dispatcher'
import { hookBlockedReason, hookCapability, selectEngineHooks, TOOL_HOOK_EVENTS } from './hook-capabilities'
import { queueHookNotices, flushHookNotices } from './hook-notices'
import { BRIDGE_TOOL_PREFIX, matcherAccepts, matcherForCli } from './tool-names'
import { conditionHolds, parseRule } from './hook-condition'
import type { HookExecutionResult, HookInputPayload, RegisteredHook } from './types'

export const HOOK_SYNC_ERROR =
  'Workspace hooks could not be synchronized. Reconnect this chat after workspace sync succeeds.'

const events = TOOL_HOOK_EVENTS
type ToolEvent = (typeof events)[number]

const snapshots = new WeakMap<PtySession, string | null>()
// A live chat which has used the project snapshot must not fall back to a
// different project's legacy index when an older client reconnects.
const scopedSessions = new WeakSet<PtySession>()
export function registerCodexToolHooks(session: PtySession, incomingProtocol?: number): void {
  if (!session.bearerHash) return
  const user = getUserSyncDir(session.bearerHash)
  const settings = [path.join(user, 'settings.json')]
  const scope = session.cwd ? getProjectSyncDir(session.bearerHash, session.cwd) : user
  if (session.cwd) settings.push(path.join(scope, 'settings.json'))
  const scopedPlugins = path.join(scope, 'codex-tool-hooks.json')
  let merged
  try {
    if (incomingProtocol === 1 || session.launchConfig?.codexHookProtocol === 1) scopedSessions.add(session)
    const missingScopedSnapshot = scopedSessions.has(session) && !fs.existsSync(scopedPlugins)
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
  queueHookNotices(session.id, 'codex', selected.notices)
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
  if (snapshots.get(session) === signature) return
  snapshots.set(session, signature)
  // Only Codex's own declarations: a leaving engine under the same session
  // ID keeps its registrations until its SessionEnd settles.
  removeSessionHooks(session.id, (hook) => hook.codexToolHook === true && !hook.antigravityHook)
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

function hookProblem(event: ToolEvent, result: HookExecutionResult): string | undefined {
  if (result.exitCode === 2) return 'blocked by the hook'
  if (result.outcome !== 'success' || result.exitCode !== 0) return 'the hook failed (' + result.outcome + ')'
  if (typeof result.stdout !== 'string') return 'invalid hook output'
  const stdout = result.stdout.trim()
  let output: unknown = result.jsonOutput
  if (!output && stdout.startsWith('{')) {
    try {
      output = JSON.parse(stdout)
    } catch {
      return 'invalid hook output'
    }
  }
  if (!output) return
  const fields = record(output)
  const detail = record(fields?.hookSpecificOutput)
  if (!fields || (fields.hookSpecificOutput !== undefined && !detail)) return 'invalid hook output'
  if (fields.continue !== undefined && typeof fields.continue !== 'boolean') return 'invalid continuation decision'
  if (detail?.hookEventName !== undefined && detail.hookEventName !== event) return 'unexpected hook event'
  if (fields.continue === false || fields.decision === 'block' || detail?.permissionDecision === 'deny')
    return 'blocked by the hook'
  // Changing arguments after guards have seen them, or acknowledging an ask
  // without a user decision, would authorize a different operation.
  if (
    (fields.decision !== undefined && fields.decision !== 'approve') ||
    (detail?.permissionDecision !== undefined && detail.permissionDecision !== 'allow') ||
    detail?.updatedInput !== undefined ||
    detail?.updatedMCPToolOutput !== undefined
  )
    return 'the hook requested a decision or transformation unavailable in Codex'
}

export function hookToolError(message: string) {
  return { isError: true, content: [{ type: 'text', text: message }] }
}

export function codexToolCall(session: PtySession, tool: string, input: Record<string, unknown>) {
  if (session.engine !== 'codex') return
  const signature = snapshots.get(session)
  if (signature === null)
    return {
      mustFinishInline: true,
      before: async () => HOOK_SYNC_ERROR,
      after: async (_result: unknown) => hookToolError(HOOK_SYNC_ERROR),
    }
  const cliName = BRIDGE_TOOL_PREFIX + tool
  const codexName = (INTERACTIVE_TOOLS.has(tool) ? 'mcp__bridge_interactive__' : 'mcp__bridge__') + tool
  const hooks = listSession(session.id).flatMap((h) => {
    if (!events.some((event) => event === h.event)) return []
    if (matcherAccepts(matcherForCli(h.event, h.matcher), cliName)) return [{ h, toolName: cliName }]
    if (matcherAccepts(h.matcher, codexName)) return [{ h, toolName: codexName }]
    if (matcherAccepts(h.matcher, tool)) return [{ h, toolName: tool }]
    return []
  })
  if (!hooks.length) return
  const callId = randomUUID()
  const context = { cwd: session.cwd || session.host?.home, home: session.host?.home, bashHome: session.host?.home }
  async function run(event: ToolEvent, data: Record<string, unknown> = {}) {
    for (const { h, toolName } of hooks) {
      if (h.event !== event) continue
      const payload: HookInputPayload = {
        hook_event_name: event,
        session_id: session.cliConversationId || session.id,
        ...(session.cwd ? { cwd: session.cwd } : {}),
        tool_use_id: callId,
        tool_name: toolName,
        tool_input: input,
        ...data,
      }
      const applies = matchesCondition(h)
      if (!h.blockedReason && applies === false) continue
      let reason: string | undefined = h.blockedReason
      if (!reason) {
        if (session.launchConfig?.codexHookProtocol !== 1) reason = 'update the client to verify the local hook'
        else if (applies === undefined) reason = 'unsupported hook condition'
        else {
          const result = await dispatchHook(
            session.id,
            h.id,
            payload,
            () => session.ws ?? null,
            session.tokenId,
            context,
          )
          reason =
            snapshots.get(session) !== signature
              ? 'hook configuration changed during execution; retry the call'
              : hookProblem(event, result)
        }
      }
      if (reason)
        return (
          event +
          ' (' +
          tool +
          '): ' +
          reason +
          (event === 'PreToolUse' ? '. Tool was not run.' : '. Tool already ran; its result was withheld.')
        )
    }
  }
  function matchesCondition(h: RegisteredHook): boolean | undefined {
    if (!h.handler.if) return true
    const rule = parseRule(h.handler.if)
    if (!rule) return undefined
    if (![tool, cliName, codexName].includes(rule.tool)) return false
    if (rule.content === undefined) return true
    if (!['Bash', 'PowerShell', 'Read', 'Write', 'Edit', 'NotebookEdit', 'Glob', 'Grep'].includes(tool))
      return undefined
    return conditionHolds(
      { tool, content: rule.content },
      { tool_name: cliName, tool_input: input, hook_event_name: h.event, session_id: session.id },
      context,
    )
  }
  const mustFinishInline = hooks.some(({ h }) => h.event !== 'PreToolUse' && matchesCondition(h) !== false)
  return {
    mustFinishInline,
    before: async () => {
      if (mustFinishInline && ['Bash', 'PowerShell'].includes(tool) && input.run_in_background === true)
        return 'A workspace hook checks the finished command. Run this command in the foreground.'
      return run('PreToolUse')
    },
    after: async (result: unknown) => {
      const failed = record(result)?.isError === true
      const problem = failed
        ? await run('PostToolUseFailure', { error: result })
        : await run('PostToolUse', { tool_response: result })
      return problem ? hookToolError(problem) : result
    },
  }
}
