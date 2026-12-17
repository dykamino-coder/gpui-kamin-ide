import { setImmediate as yieldLoop } from 'node:timers/promises'
import { newestPaths } from '@kamin/bridge-host/main/mcp/tools/file-order'
import type { GrepOptions } from './grep-tool'

// Splitting megabytes of paths creates a second, unbounded array even for a
// one-file page. Decode only complete records and filter before pagination.
function* records(stdout: string, partial: boolean): Generator<string> {
  for (let start = 0; start < stdout.length;) {
    const lf = stdout.indexOf('\n', start)
    if (lf < 0 && partial) return
    const end = lf < 0 ? stdout.length : lf
    const line = stdout.slice(start, stdout.charCodeAt(end - 1) === 13 ? end - 1 : end)
    yield line
    start = end + 1
  }
}

export async function grepPage(
  stdout: string,
  partial: boolean,
  options: Pick<GrepOptions, 'outputMode' | 'offset' | 'headLimit' | 'deniedLine' | 'onProgress'>,
  signal?: AbortSignal,
): Promise<{ page: string[]; available: number }> {
  const { outputMode, offset, headLimit, deniedLine, onProgress } = options
  signal?.throwIfAborted()
  const lines = records(stdout, partial)
  const end = headLimit ? offset + headLimit : Infinity
  if (outputMode === 'files_with_matches') {
    // The newest path may be the last record, including on later pages.
    const paths = await newestPaths(lines, headLimit ? end + 1 : 0, signal, onProgress, deniedLine)
    return { page: paths.slice(offset, end), available: paths.length }
  }
  const page: string[] = []
  let available = 0
  let inspected = 0
  for (const line of lines) {
    if (++inspected % (deniedLine ? 256 : 8192) === 0) {
      await yieldLoop()
      signal?.throwIfAborted()
    }
    if (deniedLine?.(line)) continue
    if (++available > end) break
    if (available > offset) page.push(line)
  }
  return { page, available }
}
