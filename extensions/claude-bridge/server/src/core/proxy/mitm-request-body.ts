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
}

type Inspect = (lastMessage: unknown) => void
// Only a trailing system suffix is transparent. A tool result, an assistant
// response or an unrecognised message must never point back to an older user.
function requestTail(messages: unknown[]) {
  let end = messages.length
  while (end && (messages[end - 1] as { role?: unknown } | null)?.role === 'system') end--
  return messages[end - 1]
}

const PREVIEW_LIMIT = 1024 * 1024

// Only for a pending preview. Forward chunks immediately, release them on
// upload, and decline a large or incomplete request instead of guessing.
function inspectUpload(scan: CompactionRequestScanner, inspect: Inspect) {
  let chunks: Buffer[] = []
  let bytes = 0
  scan.once('finish', () => {
    if (!chunks.length) return
    const messages = parsed(Buffer.concat(chunks))?.messages
    chunks = []
    if (Array.isArray(messages)) inspect(requestTail(messages))
  })
  return (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes <= PREVIEW_LIMIT) chunks.push(chunk)
    else if (chunks.length) chunks = []
  }
}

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
  const scan = new CompactionRequestScanner((chunk) => {
    marks.push(chunk)
    observe?.(chunk)
  })
  const observe =
    inspect && !(Number(req.headers['content-length']) > PREVIEW_LIMIT) ? inspectUpload(scan, inspect) : undefined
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
    if (body.length <= PREVIEW_LIMIT) inspect?.(requestTail(messages))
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

type RequestJson = { model?: unknown; messages?: unknown }

function parsed(body: Buffer): RequestJson | undefined {
  try {
    return JSON.parse(body.toString('utf8')) as RequestJson
  } catch {
    return undefined
  }
}
