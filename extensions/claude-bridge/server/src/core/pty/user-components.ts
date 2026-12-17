import { engineDescriptor, isAgentEngineId } from '../engine/engines'
import { captureComponents, componentResource, COMPONENT_URI } from './component-snapshot'
import type { PtySession } from '../types/pty'
import { logger } from '../logger'
import { CONTEXT_TAG, withLeadingContextBlock } from '../engine/handoff'
import { substituteArguments } from './component-arguments'
import { bridgePromptText } from './bridge-prompts'
import type { ChatCommandEntry } from '@kamin/bridge-contracts/bridge-prompt-commands'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'

export { COMPONENT_URI }
function usesCatalog(session: PtySession): boolean {
  return (
    isAgentEngineId(session.engine) &&
    engineDescriptor(session.engine).userComponents === 'bridge-text' &&
    !!session.bearerHash
  )
}

function currentCatalog(session: PtySession) {
  try {
    return captureComponents(session)
  } catch (error) {
    // A catalog failure never refuses a message: it is delivered as typed, as on main.
    logger.warn('User component catalog unavailable', { error: error instanceof Error ? error.message : String(error) })
    return undefined
  }
}

export interface ComponentInvocation {
  /** What the engine receives: the user's own text with the expansion as hidden context before it. */
  input: string
  /** The hidden expansion alone, for a caller that adds more hidden context to it. */
  block: string
  /** One line for the user about settings this engine does not enforce. */
  notice?: string
  /** The user's own command Bridge expanded (not one of Bridge's prompt commands). */
  expanded?: { commandName: string; commandArgs: string; commandSource: string }
}

/** A typed user command, as the model input of an engine without native user commands.
 *  The expansion is the model's input, never the user's message: it travels as
 *  Bridge's hidden context (engine/handoff.ts), so the chat, its reload, the
 *  replay tail and the history another engine receives all keep exactly what
 *  the user typed — as Claude's own transcript keeps the command line and its
 *  expansion apart. Never throws: an unknown, non-invocable or unavailable
 *  command is delivered as typed. */
export function componentInvocation(session: PtySession, text: string): ComponentInvocation | undefined {
  const command = /^\s*\/([\w:/-]+)(?:\s+([\s\S]*))?$/.exec(text)
  if (!command || !isAgentEngineId(session.engine)) return undefined
  const name = command[1]!
  const args = (command[2] ?? '').trim()
  // An engine command wins over a user command of the same name; one the
  // engine declares as Bridge's prompt command runs Bridge's instructions.
  const declared = (engineDescriptor(session.engine).chat.slashCommands as readonly ChatCommandEntry[]).find(
    (entry) => entry.name.replace(/^\//, '') === name,
  )
  if (declared) return declared.prompt ? promptInvocation(text, name, args) : undefined
  if (!usesCatalog(session)) return undefined
  // The catalog is ordered by source precedence, across both component kinds.
  const component = currentCatalog(session)?.components.find((entry) => entry.name === name)
  if (!component || !component.userInvocable) return undefined
  const notice = component.unsupported
    ? `/${name}: this engine does not enforce ${component.unsupported}; the command ran without them.`
    : undefined
  const block = [
    `<${CONTEXT_TAG}>`,
    `Bridge note, not written by the user: the user's message below runs their command /${name}.`,
    'Its instructions follow with the arguments filled in; carry them out as the answer to that message.',
    `<user-component name="${name}">`,
    substituteArguments(component.body, args, component.argumentNames),
    '</user-component>',
    `Component resources: ${JSON.stringify(component.resources)}`,
    ...(notice ? [`Settings not applied: ${component.unsupported}.`] : []),
    `</${CONTEXT_TAG}>`,
  ].join('\n')
  const expanded = { commandName: name, commandArgs: args, commandSource: component.source }
  return { input: withLeadingContextBlock(text, block), block, ...(notice ? { notice } : {}), expanded }
}

// A message that waits for the engine passes delivery again with the same
// submission id: its expansion is reported the first time only.
const reportedExpansions = new WeakMap<PtySession, Set<string>>()

function firstDelivery(session: PtySession, submissionId: string | undefined): boolean {
  if (!submissionId) return true
  let seen = reportedExpansions.get(session)
  if (!seen) reportedExpansions.set(session, (seen = new Set()))
  if (seen.has(submissionId)) return false
  seen.add(submissionId)
  if (seen.size > 64) seen.delete(seen.values().next().value!)
  return true
}

/** The invocation of a message on its way to the engine. Expanding the user's
 *  command here is Bridge's own act, so its UserPromptExpansion hooks run now,
 *  once per message; a lookup (componentInvocation) runs none. They are not
 *  awaited: the expansion is already the engine's input. */
export function deliveredInvocation(
  session: PtySession,
  text: string,
  submissionId?: string,
): ComponentInvocation | undefined {
  const invocation = componentInvocation(session, text)
  if (invocation?.expanded && firstDelivery(session, submissionId))
    void runObservedLifecycle(session, { event: 'UserPromptExpansion', ...invocation.expanded, prompt: text })
  return invocation
}

/** A Bridge prompt command (bridge-prompts.ts), delivered as a user command is:
 *  the instructions as hidden context, the typed line as the user's message. */
function promptInvocation(text: string, name: string, args: string): ComponentInvocation | undefined {
  const body = bridgePromptText(name)
  if (body === undefined) return undefined
  const block = [
    `<${CONTEXT_TAG}>`,
    `Bridge note, not written by the user: the user's message below runs the command /${name}.`,
    'Its instructions follow with the arguments filled in; carry them out as the answer to that message.',
    `<bridge-command name="${name}">`,
    substituteArguments(body, args, []),
    '</bridge-command>',
    `</${CONTEXT_TAG}>`,
  ].join('\n')
  return { input: withLeadingContextBlock(text, block), block }
}

/** The engine's input for a typed user command; undefined when it is not one. */
export function expandComponentCommand(session: PtySession, text: string): string | undefined {
  return componentInvocation(session, text)?.input
}

export function listComponentSkills(session: PtySession) {
  if (!usesCatalog(session)) return { skills: [], incomplete: ['No Bridge text component catalog in this session'] }
  const snapshot = currentCatalog(session)
  if (!snapshot) return { skills: [], incomplete: ['User component catalog unavailable; see the server log'] }
  const skills = snapshot.components
    .filter((entry) => entry.kind === 'skills' && !entry.disabled)
    .map(({ name, source, description, file_path, resources }) => ({ name, source, description, file_path, resources }))
  const incomplete = [
    ...snapshot.components
      .filter((entry) => entry.kind === 'skills' && !entry.disabled && entry.unsupported)
      .map((entry) => `${entry.name}: settings not enforced by this engine: ${entry.unsupported}`),
    ...snapshot.diagnostics.map((line) => `skipped ${line}`),
  ]
  return { skills, incomplete }
}

export function readComponent(session: PtySession, uri: string, input: Record<string, unknown>) {
  if (!usesCatalog(session)) throw new Error('No component catalog for this session')
  const { text, source } = componentResource(session, uri)
  return { source, content: [{ type: 'text', text: componentPage(text, input) }] }
}

/** Slice at LF boundaries without allocating one string per line. */
export function componentPage(text: string, input: Record<string, unknown>): string {
  const offset = typeof input.offset === 'number' ? Math.max(1, Math.floor(input.offset)) : 1
  const limit = typeof input.limit === 'number' ? Math.max(0, Math.floor(input.limit)) : undefined
  if (limit === 0) return ''
  let start = 0
  for (let i = 1; i < offset; i++) {
    const newline = text.indexOf('\n', start)
    if (newline < 0) return ''
    start = newline + 1
  }
  if (limit === undefined) return text.slice(start)
  let end = start
  for (let i = 0; i < limit; i++) {
    end = text.indexOf('\n', end)
    if (end < 0) return text.slice(start)
    end++
  }
  return text.slice(start, end - 1)
}
