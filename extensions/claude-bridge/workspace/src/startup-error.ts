// What a failed start may say. Errors of the runtime can carry credentials of
// the server or payloads of a model, so only texts known here reach the log.

/** A refusal to start in our own words; they never hold a secret. */
export class StartupError extends Error { override readonly name = 'StartupError' }

const GENERIC = 'check the configured paths, server, token and origin'

/** Compared by name and code: cli.cjs and headless.cjs are two bundles, and a
 *  class of one is not the class of the other. */
export function startupFailure(error: unknown): string {
  if (!(error instanceof Error)) return GENERIC
  if (error.name === 'StartupError') return error.message
  if (error.name === 'HttpError') {
    const { reason, status } = error as Error & { reason?: string; status?: number }
    return reason === 'status' ? `the KBridge server refused with HTTP ${String(status)}`
      : reason === 'wire' ? 'the KBridge server and this client are of different versions: update the older one'
        : 'the KBridge server in BRIDGE_SERVER_URL does not answer'
  }
  const { code, path, port } = error as NodeJS.ErrnoException & { port?: number }
  if (code === 'ERR_INVALID_URL') return 'BRIDGE_SERVER_URL or WORKSPACE_ORIGIN is not a valid address'
  if (code === 'EADDRINUSE') return `port ${String(port)} is taken: set WORKSPACE_PORT to a free one`
  if (code && path) return `${path}: ${code === 'ENOENT' ? 'there is no such file or folder' : code}`
  return GENERIC
}
