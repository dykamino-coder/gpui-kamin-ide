// `/hooks` in a chat whose engine has no hook command of its own that sees
// the user's hooks: the declarations Bridge registered for this session, by
// event, as the engine runs them (hook-capabilities.ts). Read-only, as Claude
// Code's /hooks view; editing stays in Customize → Hooks.
import { listSession } from './registry'
import type { RegisteredHook } from './types'

function source(hook: RegisteredHook): string {
  switch (hook.source.kind) {
    case 'plugin':
      return `plugin ${hook.source.pluginId}`
    case 'library':
      return `library ${hook.source.templateId}`
    default:
      return hook.source.kind
  }
}

function handler(hook: RegisteredHook): string {
  const value = hook.handler as { type: string; command?: string; url?: string }
  const text = value.command ?? value.url ?? value.type
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

/** The session's registered hooks of its current engine (`owns`) as chat text. */
export function describeSessionHooks(sessionId: string, owns: (hook: RegisteredHook) => boolean): string {
  const hooks = listSession(sessionId).filter(owns)
  if (!hooks.length) return 'No hooks are configured for this chat. Add them in Customize → Hooks.'
  const lines = ['Hooks of this chat (edit them in Customize → Hooks):']
  for (const hook of [...hooks].sort((a, b) => a.event.localeCompare(b.event))) {
    const matcher = hook.matcher && hook.matcher !== '*' ? ` [${hook.matcher}]` : ''
    const blocked = hook.blockedReason ? ` — not run: ${hook.blockedReason}` : ''
    lines.push(`• ${hook.event}${matcher}: ${handler(hook)} (${source(hook)})${blocked}`)
  }
  return lines.join('\n')
}
