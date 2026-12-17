import { execFile } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { expect } from 'vitest'
import { ripgrepArgs, grepOptions } from '@kamin/bridge-host/main/mcp/tools/grep-tool'
import { globQuery, ripgrepListArgs } from '@kamin/bridge-host/main/mcp/tools/glob-tool'
import { localGrep } from '@kamin/bridge-host/main/mcp/tools/local-search/local-grep'
import { localGlobFiles } from '@kamin/bridge-host/main/mcp/tools/local-search/local-glob'

const VCS = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']
const unlimited = () => ({ entries: 1e9, bytes: 1e12, deadline: Infinity })
const workers = Math.min(4, availableParallelism())

/** ripgrep prints whole per-file blocks in a walk order of its own (parallel
 *  workers; the single-threaded order also differs between versions): blocks
 *  are compared byte for byte, the order of files is not. A stable sort by
 *  the file name keeps each file's lines in their printed order. */
function byFile(stdout: string): string {
  const lines = stdout.split('\n')
  const key = (l: string): string => {
    const i = l.indexOf(':', /^[A-Za-z]:[\\/]/.test(l) ? 2 : 0)
    return i === -1 ? l : l.slice(0, i)
  }
  return lines
    .map((l, i) => [key(l), i, l] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]))
    .map((x) => x[2])
    .join('\n')
}

// Collect one pattern or tree at a time. Snapshot cwd while inDir is active,
// then run real rg processes after cwd has been restored. All workers finish
// before the test can change XDG_CONFIG_HOME or remove the tree.
export function comparisons(rg: string) {
  type Check = (stdout: string, code: number) => void
  const pending = new Map<string, { checks: Check[]; run: () => Promise<void> }>()

  function enqueue(args: string[], cwd: string, label: string, compare: Check) {
    // Different inputs can produce identical argv (e.g. -n in count mode).
    // Share only the reference process, within one immutable fixture batch.
    const key = JSON.stringify([cwd, ...args])
    const existing = pending.get(key)
    if (existing) {
      existing.checks.push(compare)
      return
    }
    const checks = [compare]
    const run = async () => {
      const result = await new Promise<{ stdout: string; code: number }>((resolve, reject) => {
        // The comparison pool already supplies concurrency. Each tiny reference
        // tree needs one rg thread, rather than another host-sized worker pool.
        execFile(
          rg,
          ['--threads', '1', ...args],
          { cwd, windowsHide: true, timeout: 15_000 },
          (error, stdout, stderr) => {
            // Exit 1 is a valid no-match, including for --files.
            if (error && error.code !== 1)
              reject(
                new Error(label + ': ' + (stderr || error.message), {
                  cause: error,
                }),
              )
            else resolve({ stdout, code: error ? 1 : 0 })
          },
        )
      })
      for (const check of checks) check(result.stdout, result.code)
    }
    pending.set(key, { checks, run })
  }

  function checkGrep(input: Record<string, unknown>, label: string): boolean {
    const o = grepOptions(input)
    if (typeof o === 'string') throw new Error(o)
    const local = localGrep({ ...o, vcsDirectories: VCS, maxColumns: 500 }, unlimited())
    if (!local) return false
    enqueue(ripgrepArgs(o), process.cwd(), label, (stdout, code) => {
      expect({ label, stdout: byFile(local.stdout), code: local.code }).toEqual({ label, stdout: byFile(stdout), code })
    })
    return true
  }

  function checkGlob(pattern: string, base: string, label: string): boolean {
    const q = globQuery(pattern, base)
    const local = localGlobFiles(q, unlimited())
    if (!local) return false
    enqueue(ripgrepListArgs(q), q.base, label, (stdout) => {
      const listed = stdout
        .split('\0')
        .filter(Boolean)
        .map((p) => p.replace(/\\/g, '/'))
      expect({ label, files: [...local].sort() }).toEqual({
        label,
        files: listed.sort(),
      })
    })
    return true
  }

  async function verify() {
    const jobs = [...pending.values()].values()
    pending.clear()
    async function worker() {
      for (;;) {
        const job = jobs.next()
        if (job.done) return
        await job.value.run()
      }
    }
    const results = await Promise.allSettled(Array.from({ length: workers }, worker))
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }

  return { checkGrep, checkGlob, verify }
}
