import { engineDescriptor, isAgentEngineId } from '../engine/engines'
import { captureComponents, componentText, COMPONENT_URI } from './component-snapshot'
import type { PtySession } from './types'

export { COMPONENT_URI }
function usesCatalog(session: PtySession): boolean {
  return (
    isAgentEngineId(session.engine) &&
    engineDescriptor(session.engine).userComponents === 'bridge-text' &&
    !!session.bearerHash
  )
}

/** Slash expansion is model input only; delivery identity remains the original. */
export function expandComponentCommand(session: PtySession, text: string): string | undefined {
  const command = /^\s*\/([\w:/-]+)(?:\s+([\s\S]*))?$/.exec(text)
  if (!command || !usesCatalog(session)) return undefined
  const name = command[1]
  if (engineDescriptor(session.engine!).chat.slashCommands.some((entry) => entry.name.replace(/^\//, '') === name))
    return undefined
  const snapshot = captureComponents(session)
  // The catalog is ordered by source precedence, across both component kinds.
  const component = snapshot.components.find((entry) => entry.name === name)
  if (!component) return undefined
  if (!component.userInvocable || component.unsupported)
    throw new Error(`/${name} cannot be expanded: ${component.unsupported ?? 'user invocation disabled'}`)
  const args = command[2] ?? ''
  const positional = args.match(/"[^"]*"|'[^']*'|\S+/g)?.map((part) => part.replace(/^(["'])(.*)\1$/, '$2')) ?? []
  const body = component.body.replace(/\$ARGUMENTS|\{\{args\}\}|\$([1-9])/g, (_, index) =>
    index ? (positional[Number(index) - 1] ?? '') : args,
  )
  // Placeholder substitution is presentation, never ownership of invocation data.
  // Keep the complete tail, including editor context and attachment references.
  const invocation = args ? `\n\nInvocation input (verbatim):\n${args}` : ''
  return `User component /${name}:\n${body}\n\nComponent resources: ${JSON.stringify(component.resources)}${invocation}`
}

export function listComponentSkills(session: PtySession) {
  if (!usesCatalog(session)) return { skills: [], incomplete: ['No Bridge text component catalog in this session'] }
  const snapshot = captureComponents(session)
  const skills = snapshot.components
    .filter((entry) => entry.kind === 'skills' && !entry.disabled && !entry.unsupported)
    .map(({ name, source, description, file_path, resources }) => ({ name, source, description, file_path, resources }))
  const incomplete = snapshot.components
    .filter((entry) => entry.kind === 'skills' && entry.unsupported)
    .map((entry) => `${entry.name}: unsupported ${entry.unsupported}`)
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
