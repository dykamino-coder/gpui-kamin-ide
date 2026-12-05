import { engineDescriptor, isAgentEngineId } from '../engine/engines'
import { captureComponents, componentText, COMPONENT_URI } from './component-snapshot'
import type { PtySession } from './types'
import { logger } from '../logger'
import { CONTEXT_TAG, withLeadingContextBlock } from '../engine/handoff'
import { substituteArguments } from './component-arguments'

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
  if (!command || !usesCatalog(session)) return undefined
  const name = command[1]
  if (engineDescriptor(session.engine!).chat.slashCommands.some((entry) => entry.name.replace(/^\//, '') === name))
    return undefined
  // The catalog is ordered by source precedence, across both component kinds.
  const component = currentCatalog(session)?.components.find((entry) => entry.name === name)
  if (!component || !component.userInvocable) return undefined
  const args = (command[2] ?? '').trim()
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
  return { input: withLeadingContextBlock(text, block), block, ...(notice ? { notice } : {}) }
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
  const text = componentText(session, uri)
  const offset = typeof input.offset === 'number' ? Math.max(1, Math.floor(input.offset)) : 1
  const limit = typeof input.limit === 'number' ? Math.max(0, Math.floor(input.limit)) : undefined
  const lines = text.split('\n')
  return {
    content: [
      { type: 'text', text: lines.slice(offset - 1, limit === undefined ? undefined : offset - 1 + limit).join('\n') },
    ],
  }
}
