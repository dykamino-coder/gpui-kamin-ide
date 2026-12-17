import fs from 'node:fs/promises'
import path from 'node:path'
import { constants } from 'node:fs'
import type { OfferExport } from './export-stream.js'
import { BROWSER_FILE_BYTES, BROWSER_DOWNLOAD_ERROR } from '@kamin/bridge-contracts/browser-file-limits'

export interface DownloadContext {
  downloads: string[]
  offerExport?: OfferExport
  exportAbort?: AbortController
  effect(operation: string, payload: unknown): Promise<unknown>
}

export async function flush(context: DownloadContext, deliver: boolean) {
  for (const directory of context.downloads.splice(0)) {
    try {
      for (const name of await fs.readdir(directory)) {
        const file = path.join(directory, name)
        const stat = await fs.lstat(file)
        if (!stat.isFile()) throw new Error('Invalid export file')
        if (deliver && context.offerExport) {
          const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
          try {
            const opened = await handle.stat()
            if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== stat.ino || opened.dev !== stat.dev) {
              throw new Error('Invalid export file')
            }
            context.exportAbort ??= new AbortController()
            await context.offerExport(handle, name, opened.size, context.exportAbort.signal,
              ticket => context.effect('download', { name, ticket }))
          } finally { await handle.close() }
        } else if (deliver) {
          // Embedded views without an HTTP transport only support bounded frames.
          if (stat.size > BROWSER_FILE_BYTES) throw new Error(BROWSER_DOWNLOAD_ERROR)
          if (await context.effect('download', { name, base64: (await fs.readFile(file)).toString('base64') }) !== true) {
            throw new Error('Download was not accepted by the browser')
          }
        }
        await fs.unlink(file)
      }
    } finally {
      // Only exact files in a directory created by this request are removed.
      for (const name of await fs.readdir(directory)) {
        const file = path.join(directory, name)
        if ((await fs.lstat(file)).isFile()) await fs.unlink(file)
      }
      await fs.rmdir(directory)
    }
  }
}
