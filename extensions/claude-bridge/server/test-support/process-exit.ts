import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import { createInterface } from 'node:readline'

/** One waitable-handle observer per fixture, rather than a PowerShell startup
 * for every cancellation. Readiness means all handles are open before the kill;
 * PID reuse therefore cannot satisfy an exit assertion. */
export function createProcessExitObserver() {
  if (process.platform !== 'win32')
    return {
      observe: async (pids: number[]) => ({
        exited: (async () => {
          for (const pid of pids) while (await running(pid)) await setImmediate()
        })(),
      }),
      close: async () => {},
    }
  const watcher = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference='Stop'
    while($null -ne ($line=[Console]::ReadLine())) {
      $ids=$line.Split(','); $targets=@()
      try {
        foreach($id in $ids){$target=[System.Diagnostics.Process]::GetProcessById([int]$id); $null=$target.Handle; $targets+=$target}
        [Console]::Out.WriteLine('ready')
        foreach($target in $targets){$target.WaitForExit()}
        [Console]::Out.WriteLine('exited')
      } finally {foreach($target in $targets){$target.Dispose()}}
    }
  `,
    ],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
  )
  const closed = Promise.withResolvers<void>()
  void closed.promise.catch(() => {})
  let stderr = ''
  let pending:
    | { ready: ReturnType<typeof Promise.withResolvers<void>>; exited: ReturnType<typeof Promise.withResolvers<void>> }
    | undefined
  const lines = createInterface({ input: watcher.stdout })
  lines.on('line', (line) => {
    if (line === 'ready') pending?.ready.resolve()
    if (line === 'exited') {
      pending?.exited.resolve()
      pending = undefined
    }
  })
  watcher.stderr.on('data', (chunk) => {
    stderr += String(chunk)
  })
  const fail = (error: Error) => {
    pending?.ready.reject(error)
    pending?.exited.reject(error)
    closed.reject(error)
  }
  watcher.once('error', fail)
  watcher.once('close', (code) => {
    lines.close()
    if (code === 0 && !pending) closed.resolve()
    else fail(new Error(`Process observer exited ${code}: ${stderr}`))
  })
  return {
    observe: async (pids: number[]) => {
      if (pending) throw new Error('Previous process group is still running')
      const group = { ready: Promise.withResolvers<void>(), exited: Promise.withResolvers<void>() }
      void group.exited.promise.catch(() => {})
      pending = group
      watcher.stdin.write(pids.join(',') + '\n')
      await group.ready.promise
      return { exited: group.exited.promise }
    },
    close: async () => {
      watcher.stdin.end()
      await closed.promise
    },
  }
}

async function running(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0)
    if (process.platform === 'linux') {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
      if (stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z')) return false
    }
    return true
  } catch (error) {
    if (['ESRCH', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
}
