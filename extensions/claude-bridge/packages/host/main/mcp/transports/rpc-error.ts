const METHOD_NOT_FOUND = -32601

/** An error reply of the server itself, with the code that says which. */
export class McpRpcError extends Error {
  readonly code?: number
  constructor(error: { code?: number; message: string }) {
    super(error.message)
    this.code = error.code
  }
}

/** The server advertises a feature and has no such method: older ones do. */
export const isUnknownMethod = (error: unknown): boolean =>
  error instanceof McpRpcError && error.code === METHOD_NOT_FOUND
