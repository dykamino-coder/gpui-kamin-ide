import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BROWSER_FILE_BYTES, BROWSER_UPLOAD_ERROR } from '../../webview/shared/browser-file-limits.js'
import { clipboardImageName } from '../../extension/src/shared/attachment-formats.js'
import { saveAttachment } from '../../extension/src/attachments.js'
import { flush, type DownloadContext } from './browser-downloads.js'
import { browserNotices, type BrowserEffect } from './browser-notices.js'
import type { WorkspaceEnvironment } from './environment.js'
import type { WorkspaceBackend } from './protocol.js'

const EFFECT = 'workspace:effect'
const RESULT = 'workspace:effect-result'
interface Request extends DownloadContext {
  human(waiting: boolean): void
  released?: boolean
}

/** Environment effects have view/request ownership, independent of session lifetime. */
export function createBrowserEnvironment(options: { root: string; timeoutMs?: number; preview?: WorkspaceEnvironment['preview'] }) {
  const root = path.resolve(options.root)
  const requests = new AsyncLocalStorage<Request>()
  const viewers = new Set<BrowserEffect>()
  function request(): Request {
    const current = requests.getStore()
    if (!current) throw new Error('Browser effect requires an originating view')
    return current
  }
  const effect = (operation: string, payload: unknown) => request().effect(operation, payload)
  async function stage(): Promise<string> {
    const current = request()
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bridgeweb-download-'))
    current.downloads.push(directory)
    return directory
  }
  async function upload(value: unknown): Promise<string> {
    if (!value || typeof value !== 'object') throw new Error('Invalid browser upload')
    const { name, base64, operationId } = value as Record<string, unknown>
    if (typeof name !== 'string' || typeof base64 !== 'string' || base64.length > Math.ceil(BROWSER_FILE_BYTES / 3) * 4) {
      throw new Error(BROWSER_UPLOAD_ERROR)
    }
    if (Buffer.byteLength(base64, 'base64') > BROWSER_FILE_BYTES) throw new Error(BROWSER_UPLOAD_ERROR)
    if (operationId !== undefined && typeof operationId !== 'string') throw new Error('Invalid upload operation ID')
    return saveAttachment(base64, name, path.join(root, '.bridge-uploads'), operationId ?? randomUUID())
  }
  const unavailable = async (): Promise<never> => { throw new Error('KaminIDE host feature, not Bridge') }
  const environment: WorkspaceEnvironment = {
    preview: options.preview,
    notices: browserNotices(() => {
      const origin = requests.getStore()?.effect
      const send = origin && viewers.has(origin) ? origin as BrowserEffect : viewers.values().next().value
      return send && ((...args) => requests.exit(() => send(...args)))
    }),
    clipboard: {
      async readText() {
        const value = await effect('clipboard-read', {})
        if (typeof value !== 'string') throw new Error('Invalid clipboard result')
        return value
      },
      async writeText(text) { await effect('clipboard-write', { text }) },
    },
    async message(level, text, actions, durationMs) {
      const owner = requests.getStore()
      if (durationMs && owner && (owner.released || !viewers.has(owner.effect))) {
        return requests.exit(() => environment.message(level, text, actions, durationMs))
      }
      const target = owner?.effect ?? viewers.values().next().value
      if (!target) return undefined
      const result = await target('message', { level, text, actions, durationMs }).catch(error => {
        console.error('[browser environment] Could not deliver notification', error)
        return undefined
      })
      return typeof result === 'string' && actions.includes(result) ? result : undefined
    },
    async pickPaths(picker) {
      if (picker.canSelectFolders) {
        // Shared bulk-export writes its files into this owned staging directory.
        if (picker.title === 'Choose a folder for the exported session logs') return [await stage()]
        const result = await effect('container-folder', { title: picker.title, defaultPath: root })
        if (result === null) return undefined
        if (typeof result !== 'string' || !path.isAbsolute(result) || !(await fs.stat(result)).isDirectory()) {
          throw new Error('Choose an existing absolute container directory')
        }
        return [result]
      }
      const files = await effect('upload', { multiple: picker.canSelectMany === true, filters: picker.filters, maxBytes: BROWSER_FILE_BYTES })
      if (files === null) return undefined
      if (!Array.isArray(files) || files.length > 32 || (!picker.canSelectMany && files.length > 1)) throw new Error('Invalid upload selection')
      const paths: string[] = []
      for (const file of files) paths.push(await upload(file))
      return paths
    },
    async savePath(picker) {
      const uri = picker.defaultUri as { fsPath?: unknown } | undefined
      const name = typeof uri?.fsPath === 'string' ? path.basename(uri.fsPath) : 'download'
      return path.join(await stage(), name === '.' || name === '..' ? 'download' : name)
    },
    async openExternal(url) {
      const target = new URL(url)
      if (!['https:', 'http:', 'mailto:'].includes(target.protocol) || target.username || target.password) throw new Error('Unsupported external URL')
      return await effect('open-external', { url: target.href }) === true
    },
    openDocument: unavailable,
    reveal: unavailable,
  }

  function wrap(backend: WorkspaceBackend): WorkspaceBackend {
    return { attach(view) {
      let closed = false
      const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer?: ReturnType<typeof setTimeout>; notify(waiting: boolean): void; waiting: boolean; owner?: Request }>()
      const shortcuts = new Set<string>()
      function retire(id: string, error?: string) {
        if (!pending.has(id)) return
        settle(id, null, error)
        void view.postMessage({ kind: 'event', channel: 'workspace:effect-cancel', args: [id] })
          .catch(error => console.error('[browser environment] Could not retire effect UI', error))
      }
      const contexts = new Map<string, Request>()
      async function effect(operation: string, payload: unknown, signal?: AbortSignal): Promise<unknown> {
        if (closed) throw new Error('Browser view closed')
        const owner = requests.getStore()
        if (owner?.released) throw new Error('Browser request released')
        const id = randomUUID()
        // Delivery acknowledges a notice. Dismissing it is not a host decision.
        if (operation === 'message' && !(payload as { actions?: unknown[] })?.actions?.length) {
          if (!await view.postMessage({ kind: 'event', channel: EFFECT, args: [{ id, operation, payload }] })) throw new Error('Browser view unavailable')
          return null
        }
        const duration = operation === 'message' ? (payload as { durationMs?: number }).durationMs : undefined
        if (duration || (signal && (payload as { shortcut?: boolean }).shortcut)) {
          // An optional shortcut must never crowd out a pending human decision.
          if (shortcuts.size >= 8) retire(shortcuts.values().next().value!)
          shortcuts.add(id)
        } else if (pending.size - shortcuts.size >= 32) throw new Error('Too many pending browser effects')
        const cancel = () => retire(id)
        signal?.addEventListener('abort', cancel, { once: true })
        return new Promise((resolve, reject) => {
          // Allow the browser to dismiss first. Reclaim suspended clients too.
          const timeout = options.timeoutMs ?? (duration ? duration + 1000 : undefined)
          const timer = timeout === undefined ? undefined : setTimeout(() =>
            retire(id, duration ? undefined : 'Browser effect timed out'), timeout)
          pending.set(id, { resolve, reject, timer, notify: owner?.human ?? (() => {}), waiting: false, owner })
          void view.postMessage({ kind: 'event', channel: EFFECT, args: [{ id, operation, payload }] }).then(sent => {
            if (!sent) settle(id, undefined, 'Browser view unavailable')
          }, () => settle(id, undefined, 'Browser view unavailable'))
        }).finally(() => signal?.removeEventListener('abort', cancel))
      }
      function settle(id: string, value: unknown, error?: string) {
        const item = pending.get(id)
        if (!item) return
        pending.delete(id)
        shortcuts.delete(id)
        clearTimeout(item.timer)
        if (item.waiting) item.notify(false)
        if (error) item.reject(new Error(error))
        else item.resolve(value)
      }
      const key = (frame: { generation?: unknown; id?: unknown }) => `${frame.generation}:${frame.id}`
      const inner = backend.attach({ async postMessage(frame) {
        if (frame.kind === 'invoke-reply') {
          const context = contexts.get(key(frame))
          if (context) {
            try { await flush(context, frame.ok === true) }
            catch (error) { return view.postMessage({ ...frame, ok: false, error: error instanceof Error ? error.message : 'Download failed' }) }
          }
        }
        return view.postMessage(frame)
      } })
      viewers.add(effect)
      return {
        async receive(frame) {
          if (closed) throw new Error('Browser view closed')
          if (frame.kind === 'invoke-release') {
            const owner = contexts.get(key(frame))
            if (owner) { owner.released = true; owner.exportAbort?.abort() }
            await inner.receive(frame)
            for (const [id, item] of pending) if (owner && item.owner === owner) {
              settle(id, undefined, 'Browser request released')
              try {
                if (!await view.postMessage({ kind: 'event', channel: 'workspace:effect-cancel', args: [id] })) {
                  console.error('[browser environment] Could not close released browser action: view unavailable')
                }
              } catch (error) { console.error('[browser environment] Could not close released browser action', error) }
            }
            return
          }
          if (frame.kind === 'send' && frame.channel === 'workspace:effect-state') {
            const [id, waiting] = frame.args
            if (typeof id !== 'string' || typeof waiting !== 'boolean') throw new Error('Invalid browser effect state')
            const item = pending.get(id)
            if (item && item.waiting !== waiting) { item.waiting = waiting; item.notify(waiting) }
            return
          }
          if (frame.kind === 'send' && frame.channel === RESULT) {
            const [id, value, error] = frame.args
            if (typeof id !== 'string' || (error !== undefined && typeof error !== 'string')) throw new Error('Invalid browser effect result')
            settle(id, value, error)
            return
          }
          let dialogs = 0
          const context: Request = { effect, downloads: [], offerExport: view.offerExport, human(waiting) {
            const before = dialogs
            dialogs = Math.max(0, dialogs + (waiting ? 1 : -1))
            if (frame.kind === 'invoke' && !!before !== !!dialogs) {
              void inner.receive({ kind: 'invoke-human-wait', id: frame.id, generation: frame.generation, waiting: dialogs > 0 })
                .catch(error => console.error('[browser environment] Could not report human wait', error))
            }
          } }
          if (frame.kind === 'invoke') contexts.set(key(frame), context)
          try {
            await requests.run(context, async () => {
              if (frame.kind === 'invoke' && ['save-dropped-file', 'save-clipboard-image'].includes(frame.channel)) {
                try {
                  const name = frame.channel === 'save-clipboard-image' ? clipboardImageName(frame.args[1]) : frame.args[1]
                  const result = await upload({ name, base64: frame.args[0], operationId: frame.args[2] })
                  await view.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: true, result })
                } catch (error) {
                  await view.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: false, error: error instanceof Error ? error.message : 'Upload failed' })
                }
              } else await inner.receive(frame)
            })
          } finally {
            if (frame.kind === 'invoke') contexts.delete(key(frame))
            await flush(context, false)
          }
        },
        dispose() {
          if (closed) return
          closed = true
          for (const context of contexts.values()) context.exportAbort?.abort()
          viewers.delete(effect)
          for (const id of pending.keys()) settle(id, undefined, 'Browser view closed')
          inner.dispose()
        },
      }
    } }
  }
  return { environment, wrap }
}
