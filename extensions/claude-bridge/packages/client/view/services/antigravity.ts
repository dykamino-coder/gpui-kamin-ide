//! Обе записи contextMessage в истории. Разбор только для ленты, без переписывания журнала.
import { plainNotice } from './plain.js'

const CONTEXT = /^(?:CONFIG|EPHEMERAL_MESSAGE|DIRECTORY_RULES|CONVERSATION_HISTORY|KNOWLEDGE_ARTIFACTS|KI_INSERTION|CODE_ACKNOWLEDGEMENT|LINT_DIFF|SUGGESTED_RESPONSES|BRAIN_UPDATE|KNOWLEDGE_GENERATION|MEMORY):/
const HEADER = /^\[Message\]\s+(?:timestamp=\S+\s+)?sender=(\S+)\s+(?:priority=\S+\s+)?content=([\s\S]*)$/i

export function contextDelivery(text: string, meta: boolean) {
  if (meta && CONTEXT.test(text)) return { hidden: true }
  const mapped = /^<agent-message\s+from=["']system["']>\s*([\s\S]*?)\s*<\/agent-message>$/i.exec(text)
  if (!mapped && !/^(?:SYSTEM_MESSAGE:\s*)?(?:The following is a <SYSTEM_MESSAGE>|<SYSTEM_MESSAGE>)/.test(text)
      && !(meta && /^(?:SYSTEM_MESSAGE:|\[Message\] )/.test(text))) return
  if (!meta && !mapped && !text.endsWith('</SYSTEM_MESSAGE>')) return
  const start = text.lastIndexOf('<SYSTEM_MESSAGE>')
  const payload = (start < 0 ? text.replace(/^SYSTEM_MESSAGE:\s*/, '') : text.slice(start + 16))
    .replace(/<\/SYSTEM_MESSAGE>\s*$/, '').trim()
  const match = HEADER.exec(payload.slice(Math.max(0, payload.indexOf('[Message]'))))
  const body = mapped?.[1] ?? match?.[2] ?? payload
  if (match && match[1]!.toLowerCase() !== 'system') return { peer: match[1]!, body }
  if (/background tasks have been stopped due to/i.test(body)) {
    const restart = /due to (?:a |the )?server restart/i.test(body)
    const resume = /being resumed automatically/i.test(body)
    return { label: 'Background tasks were stopped' + (restart ? ' when the server restarted' : '') +
      (resume ? '. Subagents are resuming automatically' : '') }
  }
  if (/^\[Notice\] The conversation has been idle/i.test(body)) return { label: 'Background work is still running in this idle chat' }
  return { label: plainNotice(body, 'Background work updated') }
}
