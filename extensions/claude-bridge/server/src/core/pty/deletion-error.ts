// Outcomes of a conversation deletion the client must tell apart. Every other
// failure is a server fault: its detail (paths, fs codes) stays in the log and
// the client gets a generic "try again" (deletionFailure).

/** `not-found`: nothing of this conversation is left in the caller's
 *  namespace. `active`: the chat is open, or being opened or deleted; close
 *  it and repeat. `engine`: an engine kept its own copy; repeat later. */
export type DeletionCode = 'not-found' | 'active' | 'engine'

export class ConversationDeletionError extends Error {
  constructor(
    readonly code: DeletionCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

export interface DeletionFailure {
  status: 404 | 409 | 500 | 503
  code: DeletionCode | 'server'
  error: string
}

const STATUS = { 'not-found': 404, active: 409, engine: 503 } as const

export function deletionFailure(error: unknown): DeletionFailure {
  if (error instanceof ConversationDeletionError)
    return { status: STATUS[error.code], code: error.code, error: error.message }
  return {
    status: 500,
    code: 'server',
    error: 'The server could not finish deleting this conversation; try again.',
  }
}
