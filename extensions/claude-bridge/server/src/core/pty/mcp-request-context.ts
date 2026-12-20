import type { Context } from 'hono'
import type { codexToolCall } from '../hooks/codex-tool-hooks'
import type { PtySession } from '../types/pty'
import type { JsonRpcRequest } from './mcp-request'

export interface McpRequestContext {
  c: Context
  body: JsonRpcRequest
  sessionId: string
  session: PtySession
  modern: boolean
  requestSignal: AbortSignal | undefined
  reqStart: number
  disconnected: AbortController
  jsonResponse(data: unknown, status?: number, delivered?: () => Promise<void>): Response
  jsonRpcResponse(id: string | number | undefined, result: unknown): unknown
  sseStreamResponse(
    id: string | number | null,
    work: (onProgress?: (step: number) => void) => Promise<unknown>,
    abortOnDisconnect?: boolean,
    delivered?: () => Promise<void>,
  ): Response
  foregroundResponse(work: (signal: AbortSignal) => Promise<unknown>): Response
  beforeTool(hooks: NonNullable<ReturnType<typeof codexToolCall>>): Promise<string | undefined>
  readClientData(name: string, wire: string, input: Record<string, unknown>): Promise<unknown>
}
