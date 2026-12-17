import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'

/** Observe the processes before cancellation, so PID reuse cannot win the race.
 * Windows provides waitable process handles; Unix exposes exit state (including
 * unreaped orphan zombies). The test's watchdog detects a surviving process;
 * scheduling latency is not a correctness assertion. */
export async function observeProcessExit(pids: number[]): Promise<{ exited: Promise<void> }> {
  if (process.platform !== 'win32') {
    const exited = (async () => {
      for (const pid of pids) {
        while (await running(pid)) await setImmediate()
      }
    })()
    return { exited }
  }
  const watcher = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference='Stop'; $targets=@(${pids.map((pid) => `[System.Diagnostics.Process]::GetProcessById(${pid})`).join(';')}); foreach($target in $targets){$null=$target.Handle}; [Console]::Out.WriteLine('ready'); try {foreach($target in $targets){$target.WaitForExit()}} finally {foreach($target in $targets){$target.Dispose()}}`,
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const ready = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  // Attach the rejection handler before awaiting readiness.
  void done.promise.catch(() => {})
  let stderr = ''
  watcher.stderr.on('data', (chunk) => (stderr += String(chunk)))
  watcher.stdout.once('data', () => ready.resolve())
  watcher.once('error', (error) => {
    ready.reject(error)
    done.reject(error)
  })
  watcher.once('exit', (code) => {
    if (code === 0) done.resolve()
    else done.reject(new Error(`Process observer exited ${code}: ${stderr}`))
    ready.reject(new Error(`Process observer exited before readiness: ${stderr}`))
  })
  await ready.promise
  return { exited: done.promise }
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
