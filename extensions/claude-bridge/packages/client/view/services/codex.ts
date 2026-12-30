//! Сообщения проектора app-server, включая предупреждения в старой истории.
import { plainNotice } from './plain.js'

export function setupWarning(subtype?: string) {
  return subtype === 'configWarning' || subtype === 'deprecationNotice'
}

export function appFailure(text: string) {
  return text.startsWith('<subagent_notification>') && /"failed"\s*:/.test(text)
}

export function appEnvelope(text: string) {
  return /^<(turn_aborted|subagent_notification|agent_message_board_notification)>[\s\S]*<\/\1>$/.test(text)
}

export function appContext(text: string) {
  return /^<(?:environment_context|permissions instructions)>/.test(text)
}

export function appNotice(text: string, subtype?: string) {
  if (/^Unsupported codex item:/i.test(text)) return 'The engine sent an unsupported item'
  const reroute = /^Model rerouted from .+? to (.+?) \(/.exec(text)
  if (reroute) return 'Switched to ' + plainNotice(reroute[1], 'another model')
  if (subtype === 'configWarning') return plainNotice(text, 'Check your settings')
  if (subtype === 'deprecationNotice') return plainNotice(text, 'A setting is being retired')
  if (text.startsWith('<turn_aborted>')) return 'Interrupted by user'
  if (text.startsWith('<agent_message_board_notification>')) return plainNotice(text, 'Agent message board updated')
  if (text.startsWith('<subagent_notification>')) {
    if (appFailure(text)) return 'Subagent failed'
    if (/"completed"\s*:/.test(text)) return 'Subagent completed its task'
    return plainNotice(text, 'Subagent status changed')
  }
}
