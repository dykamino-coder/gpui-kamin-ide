type RequestMessage = { id?: number; method: string; params: unknown }
type Finish = (error?: unknown, value?: unknown) => void

/** One server process can be shared by several tabs. Only the caller's
 * request is cancelled. Late replies have no pending receiver. */
export class LspRequests {
  private nextId = 1
  private pending = new Map<number | string, Finish>()

  constructor(private write: (message: RequestMessage) => void, private name: () => string) {}

  send(method: string, params: unknown, timeoutMs = 15_000, signal?: AbortSignal): Promise<any> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      const id = this.nextId++
      const finish: Finish = (error, result) => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        if (error !== undefined) reject(error)
        else resolve(result)
      }
      const cancel = () => {
        finish(signal?.reason ?? new Error(`LSP ${this.name()} timed out waiting for ${method}`))
        if (method === 'initialize' || method === 'shutdown') return
        try { this.write({ method: '$/cancelRequest', params: { id } }) } catch { /* already disconnected */ }
      }
      const timer = setTimeout(cancel, timeoutMs)
      this.pending.set(id, finish)
      signal?.addEventListener('abort', cancel, { once: true })
      try { this.write({ id, method, params }) }
      catch (error) { finish(error instanceof Error ? error : new Error(String(error))) }
    })
  }

  reply(id: number | string, result: unknown, error?: { message?: string }): void {
    this.pending.get(id)?.(error ? new Error(error.message ?? JSON.stringify(error)) : undefined, result)
  }

  failAll(error: Error): void {
    for (const finish of this.pending.values()) finish(error)
  }
}
