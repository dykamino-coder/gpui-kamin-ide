import { spawn } from 'node:child_process'
import { ripgrepPath } from './ripgrep-path'
import { warmSearch } from './warm-search'
import { MAX_GREP_BYTES } from './fs-shared'

async function rgBinary(): Promise<string> {
  const rg = await ripgrepPath()
  if (!rg) throw Object.assign(new Error('ripgrep not found'), { code: 'ENOENT' })
  return rg
}

/**
 * Stream `rg` matches as soon as each stdout chunk arrives. `onLines` fires
 * per chunk with the lines that are complete in that chunk; partial trailing
 * fragments are carried across chunk boundaries as bytes, so a multi-byte
 * character split by the pipe is decoded whole. Caller can stop early by
 * aborting the signal.
 */
export async function ripgrepStream(
  args: string[],
  target: string,
  signal: AbortSignal,
  onLines: (lines: string[]) => void,
): Promise<void> {
  const rg = await rgBinary()
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'))
    const child = spawn(rg, [...args, target], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      signal,
    })

    const stripCR = (l: string): string => (l.endsWith('\r') ? l.slice(0, -1) : l)
    let remainder: Buffer = Buffer.alloc(0)
    child.stdout.on('data', (chunk: Buffer) => {
      const data = remainder.length ? Buffer.concat([remainder, chunk]) : chunk
      const end = data.lastIndexOf(0x0a)
      if (end === -1) {
        remainder = data
        return
      }
      remainder = data.subarray(end + 1)
      onLines(data.subarray(0, end).toString('utf8').split('\n').map(stripCR))
    })

    let settled = false
    child.on('close', (code) => {
      if (settled) return
      // Abort raced close — don't flush a torn tail from a killed process.
      // Abort path settles via the 'error' callback below (AbortError).
      if (signal.aborted) return
      settled = true
      if (code === 0 || code === 1) {
        if (remainder.length) onLines([stripCR(remainder.toString('utf8'))])
        resolve()
      } else {
        reject(new Error(`rg exited with code ${code}`))
      }
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      reject(err)
    })
  })
}

export async function spawnRipgrep(
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  singleThread = false,
): Promise<{ stdout: string; stderr: string; truncated: boolean; timedOut: boolean; code: number | null }> {
  // The host's search process prints what this ripgrep would (warm-search.ts);
  // ripgrep inherits this process's working directory, and so does it.
  const warm = await warmSearch().run(singleThread ? ['-j', '1', ...args] : args, { cwd: process.cwd(), timeoutMs, maxBytes: MAX_GREP_BYTES, signal })
  signal?.throwIfAborted()
  if (warm) return { stdout: warm.stdout.toString('utf8'), stderr: warm.stderr, truncated: warm.truncated, timedOut: warm.timedOut, code: warm.code }
  const rg = await rgBinary()
  return new Promise((resolve, reject) => {
    const extraArgs = singleThread ? ['-j', '1'] : []
    const child = spawn(rg, [...extraArgs, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      signal,
      windowsHide: true,
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let totalBytes = 0
    let truncated = false
    let timedOut = false
    let killTimer: NodeJS.Timeout | undefined

    const timer = setTimeout(() => {
      timedOut = true
      if (process.platform === 'win32') {
        child.kill()
      } else {
        child.kill('SIGTERM')
        killTimer = setTimeout(() => {
          if (!child.killed) child.kill('SIGKILL')
        }, 5000)
      }
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated) return
      totalBytes += chunk.length
      if (totalBytes > MAX_GREP_BYTES) {
        truncated = true
        const remaining = MAX_GREP_BYTES - (totalBytes - chunk.length)
        if (remaining > 0) stdoutChunks.push(chunk.subarray(0, remaining))
        if (process.platform === 'win32') child.kill()
        else child.kill('SIGTERM')
      } else {
        stdoutChunks.push(chunk)
      }
    })

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 64) stderrChunks.push(chunk)
    })

    let settled = false
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      reject(err)
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        truncated,
        timedOut,
        code,
      })
    })
  })
}
