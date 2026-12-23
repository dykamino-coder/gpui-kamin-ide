import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'

const DELIVERY =
  /<SYSTEM_MESSAGE>\n\[Message\] timestamp=\S+ sender=([\w-]+) priority=\S+ content=([\s\S]*?)\n?<\/SYSTEM_MESSAGE>/

/** The user record of a context step. agy files a message from another agent as a
 *  SYSTEM_MESSAGE step with its own header (live agy 1.6.1); it becomes the peer
 *  envelope the chat knows from the other engines. */
export function contextMessage(type: string, text: string) {
  const [, from, body] = (type === 'SYSTEM_MESSAGE' && DELIVERY.exec(text)) || []
  const shown = from ? `<agent-message from="${from}">\n${body}\n</agent-message>` : `${type}: ${text}`
  const content: ContentBlock[] = [{ type: 'text', text: shown }]
  return { ...(from ? { origin: { kind: 'peer', from } } : {}), message: { role: 'user' as const, content } }
}
