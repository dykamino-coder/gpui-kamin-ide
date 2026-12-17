import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import type fg from 'fast-glob'
import { searchBytesRead } from '@kamin/bridge-host/main/mcp/tools/search-read-counter'

/** Only output or a verified increase in bytes read proves progress. */
export function watchSearch(child: ChildProcess, onProgress?: () => void): void {
  if (!onProgress) return
  let output = false
  child.stdout?.on('data', () => { output = true; onProgress() })
  const pid = child.pid
  if (!pid || (process.platform !== 'linux' && process.platform !== 'win32')) return
  const controller = new AbortController()
  let last: number | undefined
  let reading = false
  const timer = setInterval(async () => {
    if (output) { output = false; return }
    if (reading || controller.signal.aborted) return
    reading = true
    try {
      const count = await searchBytesRead(pid, controller.signal)
      if (controller.signal.aborted || !Number.isFinite(count)) return
      if (last !== undefined && count > last) onProgress()
      last = count
    } catch {
      // The platform counter can be unavailable or the child already gone.
    } finally {
      reading = false
    }
  }, 25_000)
  timer.unref()
  const stop = () => {
    clearInterval(timer)
    controller.abort()
  }
  child.once('exit', stop)
  child.once('error', stop)
}

/** Observe finished directory reads even if the pattern never matches a file.
 * Suppress new reads once cancelled, including work already queued by fast-glob. */
export function searchDirectories(
  signal?: AbortSignal,
  onProgress?: () => void,
  skip?: (directory: string) => boolean,
): Partial<fg.FileSystemAdapter> {
  return {
    readdir(dir, options, callback?: (error: NodeJS.ErrnoException | null, files: fs.Dirent[]) => void) {
      const skipped = signal?.aborted || skip?.(dir)
      const done = <T>(next: (error: NodeJS.ErrnoException | null, files: T[]) => void) =>
        (error: NodeJS.ErrnoException | null, files: T[]) => {
          if (!error && !signal?.aborted) onProgress?.()
          next(error, signal?.aborted ? [] : files)
        }
      if (typeof options === 'function') {
        if (skipped) queueMicrotask(() => options(null, []))
        else fs.readdir(dir, done(options))
      } else if (callback) {
        if (skipped) queueMicrotask(() => callback(null, []))
        else fs.readdir(dir, options, done(callback))
      }
    },
  }
}
