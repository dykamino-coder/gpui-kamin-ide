// Why a connect failed, in one line that can be acted on.
import type { McpServerState } from './transports/context'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Transports attach what the network said: Node's own text is a bare "fetch failed". */
function details(cause: any, message: string): string[] {
  const found: string[] = []
  if (cause?.code) found.push(`code=${cause.code}`)
  if (cause?.errno && cause.errno !== cause?.code) found.push(`errno=${cause.errno}`)
  if (cause?.hostname) found.push(`host=${cause.hostname}`)
  if (cause?.syscall) found.push(`syscall=${cause.syscall}`)
  if (cause?.address) found.push(`addr=${cause.address}`)
  if (cause?.port) found.push(`port=${cause.port}`)
  if (cause instanceof Error && cause.message && !message.includes(cause.message)) found.push(`cause="${cause.message}"`)
  return found
}

export function connectFailure(state: McpServerState, error: unknown): { message: string; text: string; hint?: string; cause?: unknown } {
  const message = errorText(error)
  const { cause, hint } = (error ?? {}) as { cause?: unknown; hint?: string }
  const extras = details(cause, message)
  const stderr = state.start?.lastStderr
  // An exit callback may already have diagnosed this attempt, or recorded that
  // its reconnect budget is spent.
  const text = state.error ?? state.permanentFailure
    ?? (stderr?.startsWith('Missing configuration.') ? stderr : undefined)
    ?? (extras.length ? `${message} [${extras.join(' · ')}]` : message)
  return { message, text, hint, cause }
}
