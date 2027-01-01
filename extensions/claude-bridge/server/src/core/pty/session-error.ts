import type { EngineRefusalKind } from '@kamin/bridge-contracts/types'
import { sendFrameNow } from './session-wire'
import { WebSocket as WS } from 'ws'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Движок не запускается на этом сервере. Остальные ошибки запуска относятся к чату. */
export class EngineUnavailableError extends Error {}

type ErrorSocket = Pick<WS, 'readyState' | 'send' | 'close'>

/** Why a chat did not open, whether or not the reason ends its own sentence. */
export function retryOpening(what: string, error: unknown): string {
  const reason = errorText(error)
  return `${what}: ${reason.replace(/[.\s]+$/, '')}. Retry opening the chat.`
}

/** A rejected action leaves the authenticated session and its CLI alive. */
export function sendActionError(ws: ErrorSocket, error: string): void {
  if (ws.readyState === WS.OPEN) sendFrameNow(ws, { type: 'session:error', error, fatal: false })
}

/** Keep the socket available for configuration repair and explicit retry. */
export function sendConfigurationError(ws: ErrorSocket, error: string): void {
  if (ws.readyState === WS.OPEN)
    sendFrameNow(ws, { type: 'session:error', error, fatal: false, configurationRejected: true })
}

/** `session:error` is terminal for the current WS/session binding. Send the
 * structured reason first, then close so every client must re-authenticate and
 * cannot keep writing into a missing PTY. */
export function sendSessionError(
  ws: ErrorSocket,
  error: string,
  closeCode = 1011,
  closeReason = 'Session error',
  retry = true,
  engineRefusal?: EngineRefusalKind,
): void {
  if (ws.readyState !== WS.OPEN) return
  sendFrameNow(ws, { type: 'session:error', error, fatal: true, engineRefusal, ...(retry ? {} : { retry: false }) })
  ws.close(closeCode, closeReason)
}
