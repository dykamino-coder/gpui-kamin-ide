// Pre-started shell processes for foreground Bash/PowerShell calls.
//
// Native Claude Code starts a new shell for every command: ~90 ms for Git Bash
// and ~400 ms for pwsh on Windows before the command's first instruction. Here
// the next shell is started while the model is still thinking, and waits for
// the path of its script on stdin. Each command still gets a fresh process with
// the same flags, environment, working directory and job object as a cold
// start; only the start-up time moves off the critical path.
import { spawn, type ChildProcess } from 'node:child_process'
import os from 'node:os'
import { windowsJobRunner } from '@kamin/bridge-host/main/mcp/tools/windows-job-runner'
import { bufferedOutputRunner, POWERSHELL_OUTPUT_SETUP } from '@kamin/bridge-host/main/mcp/tools/powershell-output'

/** A started shell has not proven anything until it is used, so it is kept
 *  only briefly: after this idle time it is ended and the next call starts cold. */
const IDLE_MS = 10 * 60_000
// An unused pwsh retains about 93 MiB PSS on Linux. Keep it for nearby turns.
const POWERSHELL_IDLE_MS = 2 * 60_000

/** `bash-hook` keeps stdin open after the two start lines: a hook reads its
 *  JSON input there. */
export type WarmKind = 'bash' | 'powershell' | 'bash-hook'

/** Hooks of different plugins differ in environment; a few may wait at once. */
const MAX_WAITING_HOOKS = 4

/** The command a waiting shell runs: read the working folder and the script
 *  path, enter the folder, give the script an empty stdin as with a cold
 *  start, then run the script in place. The shell waits in the temp folder so
 *  it never keeps a project folder busy (Windows refuses to delete a folder
 *  that is a process's current directory). */
export function acceptorCommand(kind: WarmKind): string {
  const start = 'IFS= read -r __ocb_d && IFS= read -r REPLY || exit 0; '
  // `cd` sets OLDPWD; the script sees it as a shell started in its directory
  // would: unchanged when it was set, absent when it was not.
  const enter = '__ocb_s=${OLDPWD+x}; __ocb_o=${OLDPWD-}; cd -- "$__ocb_d" || exit 1; ' +
    'if [ -n "$__ocb_s" ]; then OLDPWD=$__ocb_o; else unset OLDPWD; fi; unset __ocb_d __ocb_o __ocb_s; . "$REPLY"'
  // bash reads a pipe byte by byte for `read`, so the hook input that follows
  // the two lines is still unread when the script starts.
  if (kind === 'bash-hook') return start + enter
  return kind === 'bash'
    ? start + 'exec 0</dev/null; ' + enter
    : POWERSHELL_OUTPUT_SETUP +
        "Invoke-Expression '$null = Get-Location; $null = Write-Output 1 | Out-String -Stream'; " +
        // Node writes UTF-8, while Console.In can use the Windows OEM code page.
        '$__ocb_in = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8); ' +
        '$__ocb_d = $__ocb_in.ReadLine(); if ($null -eq $__ocb_d) { exit 0 }; ' +
        // Both the provider location and the native process directory must change before running user code.
        'try { Set-Location -LiteralPath $__ocb_d -ErrorAction Stop; [System.IO.Directory]::SetCurrentDirectory($__ocb_d) } ' +
        'catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }; Remove-Variable __ocb_d; ' +
        bufferedOutputRunner('Invoke-Expression $([IO.File]::ReadAllText($__ocb_in.ReadLine()); Remove-Variable __ocb_in)', '')
}

interface Waiting {
  key: string
  kind: WarmKind
  child: ChildProcess
  timer: ReturnType<typeof setTimeout>
}

const waiting = new Map<string, Waiting>()

export function warmKey(shell: string, flags: string[], env: NodeJS.ProcessEnv): string {
  return JSON.stringify([shell, flags, Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1))])
}

function startWaiting(shell: string, flags: string[], kind: WarmKind, env: NodeJS.ProcessEnv): ChildProcess {
  const runner = windowsJobRunner()
  const argv = [...flags, acceptorCommand(kind)]
  const child = spawn(runner ?? shell, runner ? [shell, ...argv] : argv, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
    env,
    cwd: os.tmpdir(),
  })
  child.on('error', () => {
    /* surfaced as an unusable process when taken */
  })
  child.stdin?.on('error', () => {
    /* the process ended before its script was written */
  })
  return child
}

function discard(entry: Waiting): void {
  clearTimeout(entry.timer)
  if (waiting.get(entry.key) === entry) waiting.delete(entry.key)
  const { child, kind } = entry
  child.stdin?.destroy()
  if (child.exitCode !== null || child.signalCode !== null) return
  const terminate = () => {
    try {
      child.kill()
    } catch {
      /* already gone */
    }
  }
  if (process.platform === 'win32' && kind !== 'powershell' && !windowsJobRunner()) {
    // Git Bash's launcher creates a suspended child before resuming it.
    // Killing the launcher mid-start can orphan that child with inherited
    // handles. The waiting script exits on EOF, before executing any input.
    const fallback = setTimeout(terminate, 2000)
    fallback.unref()
    child.once('exit', () => clearTimeout(fallback))
    return
  }
  terminate()
}

/** Takes the waiting shell for `key` (null if none or it died) and starts the
 *  next one in the background. A different key ends the stale waiting shell. */
export function takeWarmShell(
  key: string,
  shell: string,
  flags: string[],
  kind: WarmKind,
  env: NodeJS.ProcessEnv,
  refill = true,
): ChildProcess | null {
  // Hooks keep stdin for JSON. Ordinary Bash commands close it before running.
  key = kind + ':' + key
  let taken: ChildProcess | null = null
  for (const entry of [...waiting.values()]) {
    if (entry.key !== key) {
      // One waiting shell per kind: a new environment replaces it. Hooks keep
      // a few, since the hooks of different plugins alternate around each call.
      if (entry.kind === kind && kind !== 'bash-hook') discard(entry)
      continue
    }
    clearTimeout(entry.timer)
    waiting.delete(key)
    const alive = entry.child.exitCode === null && entry.child.signalCode === null && entry.child.pid !== undefined
    if (alive && entry.child.stdin?.writable) taken = entry.child
    else discard(entry)
  }
  if (refill) startStandby(key, shell, flags, kind, env)
  return taken
}

function startStandby(key: string, shell: string, flags: string[], kind: WarmKind, env: NodeJS.ProcessEnv): void {
  // Speculative startup must never lose the shell already acquired by this call.
  let child: ChildProcess
  try {
    child = startWaiting(shell, flags, kind, env)
  } catch {
    return
  }
  if (child.pid === undefined) return
  const idle = kind === 'powershell' ? POWERSHELL_IDLE_MS : IDLE_MS
  const entry: Waiting = { key, kind, child, timer: setTimeout(() => discard(entry), idle) }
  entry.timer.unref?.()
  child.unref()
  ;(child.stdout as unknown as { unref?: () => void })?.unref?.()
  ;(child.stderr as unknown as { unref?: () => void })?.unref?.()
  ;(child.stdin as unknown as { unref?: () => void })?.unref?.()
  const remove = () => {
    if (waiting.get(key) === entry) discard(entry)
  }
  child.once('exit', remove)
  child.once('error', remove)
  waiting.set(key, entry)
  const hooks = [...waiting.values()].filter((e) => e.kind === 'bash-hook')
  if (hooks.length > MAX_WAITING_HOOKS) discard(hooks[0]!)
}

/** The waiting process reads two lines. Fall back to normal spawn for paths
 *  that cannot round-trip, before acquiring or starting a waiting process. */
export function tryWarmShell(
  kind: WarmKind, shell: string, flags: string[], env: NodeJS.ProcessEnv, cwd: string, scriptPath: string,
): ChildProcess | null {
  if (process.env.KAMIN_WARM_SHELL === '0' || /[\r\n]/.test(cwd) || /[\r\n]/.test(scriptPath)) return null
  return handOff(takeWarmShell(warmKey(shell, flags, env), shell, flags, kind, env), kind, cwd, scriptPath)
}

function handOff(child: ChildProcess | null, kind: WarmKind, cwd: string, scriptPath: string) {
  if (!child) return null
  ;(child as unknown as { ref?: () => void }).ref?.()
  for (const stream of [child.stdout, child.stderr, child.stdin]) (stream as unknown as { ref?: () => void })?.ref?.()
  const start = `${cwd}\n${scriptPath}\n`
  if (kind === 'bash-hook') child.stdin?.write(start)
  else child.stdin?.end(start)
  return child
}

// Starting two cold pwsh processes together can stall the first command on Windows.
// A new call (including a background one) cancels the speculative launch.
let refillTimer: ReturnType<typeof setTimeout> | undefined
let generation = 0
export function powerShellStandby(
  shell: string, flags: string[], env: NodeJS.ProcessEnv, directory: string | undefined, scriptPath: string,
) {
  clearTimeout(refillTimer)
  const current = ++generation
  let key: string | undefined
  return {
    take() {
      const cwd = directory ?? process.cwd()
      if (process.platform !== 'win32') return tryWarmShell('powershell', shell, flags, env, cwd, scriptPath)
      if (process.env.KAMIN_WARM_SHELL === '0' || /[\r\n]/.test(cwd + scriptPath)) return null
      key = warmKey(shell, flags, env)
      return handOff(takeWarmShell(key, shell, flags, 'powershell', env, false), 'powershell', cwd, scriptPath)
    },
    finish() {
      if (!key || current !== generation) return
      const slot = 'powershell:' + key
      key = undefined
      refillTimer = setTimeout(() => {
        if (current === generation && !waiting.has(slot)) startStandby(slot, shell, flags, 'powershell', env)
      }, 150)
      refillTimer.unref()
    },
  }
}

/** Ends every waiting shell (host shutdown, tests). */
export function disposeWarmShells(): void {
  generation++
  clearTimeout(refillTimer)
  for (const entry of [...waiting.values()]) discard(entry)
}
