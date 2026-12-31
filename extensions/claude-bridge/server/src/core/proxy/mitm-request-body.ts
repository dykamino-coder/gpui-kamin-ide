// The body of a CLI request on its way upstream: what it asks for is read as it
// streams through, never held back.
import { Buffer } from 'node:buffer'
import type * as http from 'node:http'
import { Readable, pipeline } from 'node:stream'
import type { RequestInit } from 'undici'
import { warnLog } from '../logging'
import { CompactionRequestScanner, isCompactionRequestBody } from './compaction-request'
import { isMessagesPost } from './mitm-exchange'
import { LastMessage } from './last-message'
import { RuleMarks } from './rule-marks'

export interface MitmRequestBody {
  /** What undici sends; a web stream unless the request diagnostic is on. */
  upstream: RequestInit['body']
  /** The request asked for a compaction (compaction-request.ts); known once the body went through. */
  compacts(): boolean
  /** The rules for certain files in its context (rule-marks.ts); whole once the body went through. */
  rules: Set<string>
}

/** Called once, and only for a whole body whose last message is known. */
type Inspect = (lastMessage: unknown) => void

export async function readRequestBody(
  req: http.IncomingMessage,
  sessionId: string,
  inspect?: Inspect,
): Promise<MitmRequestBody> {
  const none = { compacts: () => false, rules: new Set<string>() }
  if (req.method === 'GET' || req.method === 'HEAD') return { upstream: undefined, ...none }
  if (!isMessagesPost(req)) return { upstream: Readable.toWeb(req) as RequestInit['body'], ...none }
  if (process.env.KAMIN_MITM_REQDIAG) return bufferedBody(req, sessionId, inspect)
  const marks = new RuleMarks()
  const last = inspect && new LastMessage()
  const scan = new CompactionRequestScanner((chunk) => {
    marks.push(chunk)
    last?.push(chunk)
  })
  if (last) scan.once('finish', () => tell(last, inspect))
  return {
    upstream: Readable.toWeb(pipeline(req, scan, () => {})) as RequestInit['body'],
    compacts: () => scan.matched,
    rules: marks.ids,
  }
}

/** The request diagnostic (KAMIN_MITM_REQDIAG=1): the body is held whole, its
 *  shape that tells a subagent's request from the main agent's is logged, and
 *  it is sent on verbatim. */
async function bufferedBody(req: http.IncomingMessage, sessionId: string, inspect?: Inspect): Promise<MitmRequestBody> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const body = Buffer.concat(chunks)
  const request = parsed(body)
  const marks = new RuleMarks()
  marks.push(body)
  if (request) {
    const messages = Array.isArray(request.messages) ? request.messages : []
    if (inspect) {
      const last = new LastMessage()
      last.push(body)
      tell(last, inspect)
    }
    const first = messages[0] as { role?: unknown; content?: unknown } | undefined
    const head = typeof first?.content === 'string' ? first.content : first ? JSON.stringify(first.content) : ''
    warnLog('[mitm][reqdiag]', {
      session: sessionId,
      model: request.model,
      msgCount: messages.length,
      xAgentId: req.headers['x-claude-code-agent-id'],
      m0Role: first?.role,
      m0Head: head?.slice(0, 60),
      userAgent: req.headers['user-agent'],
    })
  } else warnLog('[mitm][reqdiag] body parse failed', { session: sessionId, len: body.length })
  return { upstream: body, compacts: () => isCompactionRequestBody(body), rules: marks.ids }
}

function tell(last: LastMessage, inspect: Inspect): void {
  const message = last.read()
  if (message !== undefined) inspect(message)
}

type RequestJson = { model?: unknown; messages?: unknown }

function parsed(body: Buffer): RequestJson | undefined {
  try {
    return JSON.parse(body.toString('utf8')) as RequestJson
  } catch {
    return undefined
  }
}
