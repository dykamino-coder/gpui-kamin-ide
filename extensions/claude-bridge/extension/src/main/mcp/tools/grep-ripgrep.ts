import type { GrepOptions } from './grep-tool'
import type { ToolCallContext } from '../executor'
import { watchSearch } from '@kamin/bridge-host/main/mcp/tools/search-progress'
import { StringDecoder } from 'node:string_decoder'
import { spawn } from 'node:child_process'
import { ripgrepPath } from '@kamin/bridge-host/main/mcp/tools/ripgrep-path'
import { warmSearch } from '@kamin/bridge-host/main/mcp/tools/warm-search'
import { MAX_GREP_BYTES } from '@kamin/bridge-host/main/mcp/tools/fs-shared'

// Same diagnostic budget as kamin-search, regardless of pipe chunk size.
const MAX_DIAGNOSTIC_BYTES = 64 * 1024

async function rgBinary(): Promise<string> {
  const rg = await ripgrepPath()
  if (!rg) throw Object.assign(new Error('ripgrep not found'), { code: 'ENOENT' })
  return rg
}

function isEagainError(stderr: string): boolean {
  return stderr.includes('os error 11') || stderr.includes('Resource temporarily unavailable')
}

// A Read deny rule must filter all hits before any page can be selected.
// A record cap would lose late matches on workers without native ranking.
export async function runRipgrep(
  args: string[], timeoutMs: number, context: ToolCallContext | undefined,
  mode: GrepOptions['outputMode'], window: number,
) {
  const newest = mode === 'files_with_matches' && window ? window : undefined
  const maxRecords = !newest && window ? Math.min(window, MAX_GREP_BYTES) : undefined
  const run = (singleThread: boolean) => spawnRipgrep(args, timeoutMs, context, singleThread, maxRecords, newest)
  const result = await run(false)
  return result.code !== null && result.code > 1 && isEagainError(result.stderr) ? run(true) : result
}

export async function spawnRipgrep(
  args: string[],
  timeoutMs: number,
  { signal, onProgress }: Pick<ToolCallContext, 'signal' | 'onProgress'> = {},
  singleThread = false,
  maxRecords?: number,
  newest?: number,
): Promise<{ stdout: string; ranked?: string[]; stderr: string; truncated: boolean; timedOut: boolean; code: number | null }> {
  // The host's search process prints what this ripgrep would (warm-search.ts);
  // ripgrep inherits this process's working directory, and so does it.
  const argv = singleThread ? ['-j', '1', ...args] : args
  const warm = await warmSearch().run(argv, {
    cwd: process.cwd(), timeoutMs, maxBytes: MAX_GREP_BYTES, maxRecords, newest, signal, onProgress,
  })
  signal?.throwIfAborted()
  if (warm) {
    // The worker marks a complete lookahead record as truncated too. Only
    // byte truncation needs to discard a potentially incomplete final line.
    const truncated = warm.truncated && (!maxRecords || warm.stdout.length >= MAX_GREP_BYTES)
    const stdout = warm.stdout.toString('utf8')
    if (newest && warm.newest === newest) {
      // Never rank a clipped path. Old workers omit the echo and return LF records.
      const ranked = stdout.split('\0')
      ranked.pop()
      return { ...warm, stdout, ranked, truncated }
    }
    return { ...warm, stdout, truncated }
  }
  const rg = await rgBinary()
  return new Promise((resolve, reject) => {
    const child = spawn(rg, argv, {
      stdio: ['ignore', 'pipe', 'pipe'],
      signal, killSignal: 'SIGKILL',
      windowsHide: true,
    })

    watchSearch(child, onProgress)
    const stdoutChunks: Buffer[] = []
    const decoder = new StringDecoder('utf8')
    let stderr = ''
    let diagnosticBytes = 0
    let totalBytes = 0
    let truncated = false
    let timedOut = false
    let records = 0
    let stopped = false
    // rg only reads files. Terminate this one child directly at any limit.
    // child.killed merely records a sent signal, even if SIGTERM was ignored.
    const stop = () => {
      stopped = true
      clearTimeout(timer)
      child.kill('SIGKILL')
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      if (stopped) return
      const room = MAX_GREP_BYTES - totalBytes
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk
      // Count LF on the wire. Decode once so split UTF-8 survives and a
      // very long line never causes repeated concatenation of its prefix.
      if (maxRecords) {
        for (let end = part.indexOf(10); end !== -1; end = part.indexOf(10, end + 1)) {
          if (++records === maxRecords) {
            stdoutChunks.push(part.subarray(0, end + 1))
            stop()
            return
          }
        }
      }
      stdoutChunks.push(part)
      totalBytes += part.length
      if (part.length < chunk.length) {
        truncated = true
        stop()
      }
    })

    child.stderr.on('data', (chunk: Buffer) => {
      if (diagnosticBytes > MAX_DIAGNOSTIC_BYTES) return
      const room = MAX_DIAGNOSTIC_BYTES - diagnosticBytes
      stderr += decoder.write(chunk.length > room ? chunk.subarray(0, room) : chunk)
      diagnosticBytes += chunk.length
    })

    let settled = false
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        stdout: (stdoutChunks.length === 1 ? stdoutChunks[0]! : Buffer.concat(stdoutChunks)).toString('utf8'),
        stderr: stderr + (diagnosticBytes > MAX_DIAGNOSTIC_BYTES ? '\n[Additional diagnostics omitted]' : decoder.end()),
        truncated,
        timedOut,
        code,
      })
    })
  })
}
