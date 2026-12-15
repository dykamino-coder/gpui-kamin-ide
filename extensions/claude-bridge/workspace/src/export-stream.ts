import { randomUUID } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { readSessionCookie, type WorkspaceAuthPolicy } from './auth.js'
import { json } from './http-json.js'

export type OfferExport = (file: FileHandle, name: string, size: number, signal: AbortSignal,
  confirm: (ticket: string) => Promise<unknown>) => Promise<void>

interface Pending {
  owner: string
  claim(response: ServerResponse): void
}

// Only a staged file already opened by the workspace can be offered. No
// browser-supplied pathname is ever used. A GET and the click acknowledgement
// may cross on their separate connections, so wait for both in either order.
export class ExportStream {
  private readonly pending = new Map<string, Pending>()

  forSession(owner: string): OfferExport {
    return async (file, name, size, signal, confirm) => {
      signal.throwIfAborted()
      if (this.pending.size >= 64) throw new Error('Too many pending exports')
      const ticket = randomUUID()
      let response: ServerResponse | undefined
      let wake!: () => void
      const arrived = new Promise<void>(resolve => { wake = resolve })
      this.pending.set(ticket, { owner, claim(res) { response = res; wake() } })
      let timer: NodeJS.Timeout | undefined
      signal.addEventListener('abort', wake, { once: true })
      try {
        if (await confirm(ticket) !== true) throw new Error('Download was not accepted by the browser')
        timer = setTimeout(wake, 15000)
        await arrived
        signal.throwIfAborted()
        if (!response || response.destroyed) throw new Error('Browser did not start the download')
        response.setTimeout(30000, () => response?.destroy())
        response.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/'/g, '%27'),
          'Content-Length': size,
          'Cache-Control': 'no-store',
          'Cross-Origin-Resource-Policy': 'same-origin',
        })
        if (!size) response.end()
        else await pipeline(file.createReadStream({ start: 0, end: size - 1 }), response, { signal })
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', wake)
        this.pending.delete(ticket)
        if (response && !response.writableEnded) response.destroy()
      }
    }
  }

  async handle(request: IncomingMessage, response: ServerResponse, auth: WorkspaceAuthPolicy): Promise<void> {
    const ticket = /^\/bridge\/export\/([a-f0-9-]{36})$/.exec(request.url ?? '')?.[1]
    const session = readSessionCookie(request.headers.cookie)
    if (request.method !== 'GET' || !ticket || !session || !await auth.validate(session)) {
      json(response, 403, { error: 'Export unavailable' })
      return
    }
    const item = this.pending.get(ticket)
    if (!item || item.owner !== session || response.destroyed) {
      json(response, 404, { error: 'Export unavailable' })
      return
    }
    this.pending.delete(ticket)
    item.claim(response)
  }
}
