// The body of a CLI request on its way upstream: what it asks for is read as it
// streams through, never held back.
import { Buffer } from 'node:buffer'
import type * as http from 'node:http'
import { Readable, pipeline } from 'node:stream'
import type { RequestInit } from 'undici'
import { warnLog } from '../logging'
import { CompactionRequestScanner, isCompactionRequestBody } from './compaction-request'
import { isMessagesPost } from './mitm-exchange'
import { RuleMarks } from './rule-marks'

export interface MitmRequestBody {
  /** What undici sends; a web stream unless the request diagnostic is on. */
  upstream: RequestInit['body']
  /** The request asked for a compaction (compaction-request.ts); known once the body went through. */
  compacts(): boolean
  /** The rules for certain files in its context (rule-marks.ts); whole once the body went through. */
  rules: Set<string>
  /** The agent that asked, when the CLI names it only in the body. */
  subagentId(): string | undefined
}

export async function readRequestBody(req: http.IncomingMessage, sessionId: string): Promise<MitmRequestBody> {
  const none = { compacts: () => false, rules: new Set<string>(), subagentId: () => undefined }
  if (req.method === 'GET' || req.method === 'HEAD') return { upstream: undefined, ...none }
  if (!isMessagesPost(req)) return { upstream: Readable.toWeb(req) as RequestInit['body'], ...none }
  if (process.env.KAMIN_MITM_REQDIAG) return bufferedBody(req, sessionId)
  const marks = new RuleMarks()
  const scan = new CompactionRequestScanner((chunk) => marks.push(chunk))
  return {
    upstream: Readable.toWeb(pipeline(req, scan, () => {})) as RequestInit['body'],
    compacts: () => scan.matched,
    rules: marks.ids,
    subagentId: () => undefined,
  }
}

/** The request diagnostic (KAMIN_MITM_REQDIAG=1): the body is held whole, its
 *  shape that tells a subagent's request from the main agent's is logged, and
 *  it is sent on verbatim. */
async function bufferedBody(req: http.IncomingMessage, sessionId: string): Promise<MitmRequestBody> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const body = Buffer.concat(chunks)
  const request = parsed(body)
  const parent = request && parentSession(request)
  const marks = new RuleMarks()
  marks.push(body)
  if (request) {
    const messages = Array.isArray(request.messages) ? request.messages : []
    const first = messages[0] as { role?: unknown; content?: unknown } | undefined
    const head = typeof first?.content === 'string' ? first.content : first ? JSON.stringify(first.content) : ''
    warnLog('[mitm][reqdiag]', {
      session: sessionId,
      model: request.model,
      msgCount: messages.length,
      xAgentId: req.headers['x-claude-code-agent-id'],
      parentSessionId: parent,
      m0Role: first?.role,
      m0Head: head?.slice(0, 60),
      userAgent: req.headers['user-agent'],
    })
  } else warnLog('[mitm][reqdiag] body parse failed', { session: sessionId, len: body.length })
  return {
    upstream: body,
    compacts: () => isCompactionRequestBody(body),
    rules: marks.ids,
    subagentId: () => (parent ? `psid:${parent}` : undefined),
  }
}

type RequestJson = { model?: unknown; messages?: unknown; metadata?: { user_id?: unknown } }

function parsed(body: Buffer): RequestJson | undefined {
  try {
    return JSON.parse(body.toString('utf8')) as RequestJson
  } catch {
    return undefined
  }
}

/** `metadata.user_id` names the parent session on a subagent's request and
 *  never on the main agent's. */
function parentSession({ metadata }: RequestJson): string | undefined {
  try {
    const user = typeof metadata?.user_id === 'string' ? JSON.parse(metadata.user_id) : metadata?.user_id
    return (user as { parent_session_id?: string } | undefined)?.parent_session_id
  } catch {
    return undefined
  }
}
