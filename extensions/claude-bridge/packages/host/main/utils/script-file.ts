// A shell script of any length is handed to its shell through a private file,
// never as a command-line argument.
//
// Git for Windows Bash (MSYS2 runtime) silently cuts a double-quoted command
// line argument after about 8 K characters: `bash -c <script>` then executes a
// prefix of the script and may report success. A cut `rm -rf /a/b/c` becomes
// `rm -rf /a/`. cmd.exe refuses lines over 8191 characters and CreateProcess
// lines over 32767. The script therefore lives in a file and the shell
// receives only a short, fixed command that reads that file. stdin stays the
// command's own stream, so commands that read stdin do not consume the script.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { ensurePrivateDirectory, shellStorage } from './shell-storage'
import path from 'node:path'
import { powerShellSingleQuote, shellSingleQuote, toPosixShellPath } from './command-runtime'
import { powerShellStatusTrailer } from './powershell-status'

export type ScriptShellKind = 'bash' | 'sh' | 'zsh' | 'powershell'

export interface ScriptFile {
  readonly path: string
  /** Removes the file. Safe to call more than once. */
  dispose(): void
}

export interface ScriptInvocation {
  /** Shell arguments: the given flags followed by `loader`. */
  args: string[]
  /** The short fixed command that runs the file in place of the script. */
  loader: string
  file: ScriptFile
}

const STALE_MS = 24 * 3600_000
const REMOVE_FIRST_PAUSE_MS = 100
const REMOVE_MAX_PAUSE_MS = 5_000
export const REMOVE_DEADLINE_MS = 60_000
let swept = false

/** The Bridge's own directory for command scripts, readable only by the user. */
export function scriptDirectory(): string {
  return shellStorage('scripts')
}

function ownerGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

// Snapshots contain shell settings and can outlive a crash. Never infer that
// a host is gone from age alone: an active session can run for days.
function sweepStale(directory: string): void {
  if (swept) return
  swept = true
  try {
    const now = Date.now()
    const dead = new Map<number, boolean>()
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const match = /^(cmd|snapshot)-([1-9]\d{0,9})-[a-f0-9]{16}\.(sh|ps1)$/.exec(entry.name)
      if (!match || (match[1] === 'snapshot' && match[3] !== 'sh')) continue
      const pid = Number(match[2])
      if (pid === process.pid || pid > 0x7fffffff) continue
      const file = path.join(directory, entry.name)
      try {
        if (match[1] === 'cmd' && now - fs.statSync(file).mtimeMs <= STALE_MS) continue
        if (!dead.has(pid)) dead.set(pid, ownerGone(pid))
        if (dead.get(pid)) fs.unlinkSync(file)
      } catch {
        /* in use or already gone */
      }
    }
  } catch {
    /* best effort */
  }
}

export interface RemovalDeps {
  unlink(file: string): void
  schedule(run: () => void, ms: number): void
  now(): number
  /** The file is still there when the time for removing it is over. */
  report(file: string, code: string | undefined): void
}

const realRemoval: RemovalDeps = {
  unlink: (file) => fs.unlinkSync(file),
  schedule: (run, ms) => void setTimeout(run, ms).unref(),
  now: () => Date.now(),
  report: (file, code) => console.warn(`[script-file] could not remove ${file} within ${REMOVE_DEADLINE_MS} ms (${code})`),
}

/**
 * Removes a script file. Windows refuses to delete a file that a dying process
 * (or a scanner) still holds open, often for longer than one retry under load:
 * a single retry after 2 s left `cmd-*.sh` files behind. Retries with growing
 * pauses until the file is gone or the deadline passes, then reports it; the
 * day-old sweep is the last resort.
 */
export function removeScriptFile(file: string, deps: RemovalDeps = realRemoval): void {
  const deadline = deps.now() + REMOVE_DEADLINE_MS
  const attempt = (pause: number) => {
    try {
      deps.unlink(file)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return
      if (deps.now() + pause > deadline) {
        deps.report(file, code)
        return
      }
      deps.schedule(() => attempt(Math.min(pause * 2, REMOVE_MAX_PAUSE_MS)), pause)
    }
  }
  attempt(REMOVE_FIRST_PAUSE_MS)
}

/** Writes `content` exactly (UTF-8 without BOM, line endings untouched); a
 *  function receives the file's path first. */
export function writeScriptFile(content: string | ((file: string) => string), extension: '.sh' | '.ps1'): ScriptFile {
  return createFile(content, 'cmd', extension)
}

export function writeShellSnapshot(content: string): ScriptFile {
  return createFile(content, 'snapshot', '.sh')
}

function createFile(content: string | ((file: string) => string), prefix: 'cmd' | 'snapshot', extension: '.sh' | '.ps1'): ScriptFile {
  const directory = scriptDirectory()
  ensurePrivateDirectory(directory)
  sweepStale(directory)
  const file = path.join(directory, `${prefix}-${process.pid}-${randomBytes(8).toString('hex')}${extension}`)
  const fd = fs.openSync(file, 'wx', 0o600)
  try {
    try { fs.writeFileSync(fd, typeof content === 'function' ? content(file) : content, 'utf8') } finally { fs.closeSync(fd) }
  } catch (error) {
    removeScriptFile(file)
    throw error
  }
  let disposed = false
  return {
    path: file,
    dispose: () => {
      if (disposed) return
      disposed = true
      removeScriptFile(file)
    },
  }
}

/**
 * Writes `script` to a file and returns the arguments that run it.
 *
 * `flags` are the shell's flags ending with its command flag (`-c`, `-lc`,
 * `-Command`). POSIX shells source the file, so `$0`, `$#`, `exit`, `set -e`
 * and the exit status behave as with `-c`; `BASH_SOURCE` names the file.
 * PowerShell evaluates the file text in the global scope like `-Command`, and
 * is not subject to the script execution policy, as `-Command` is not.
 */
export function scriptInvocation(
  kind: ScriptShellKind,
  flags: string[],
  script: string,
  platform: NodeJS.Platform = process.platform,
): ScriptInvocation {
  if (kind === 'powershell') {
    // The trailer reports the last statement's status (powershell-status.ts); its
    // first newline ends a trailing comment of the user's script.
    const file = writeScriptFile((at) => script + powerShellStatusTrailer(at, script.length), '.ps1')
    // Windows PowerShell 5.1 can treat brackets in the startup directory as
    // wildcards and silently start native commands in $PSHOME.
    const location = platform === 'win32'
      ? 'Set-Location -LiteralPath ([IO.Directory]::GetCurrentDirectory()) -ErrorAction Stop; '
      : ''
    const loader = location + `Invoke-Expression ([System.IO.File]::ReadAllText(${powerShellSingleQuote(file.path)}))`
    return { args: [...flags, loader], loader, file }
  }
  const file = writeScriptFile(script, '.sh')
  const loader = `. ${shellSingleQuote(toPosixShellPath(file.path, platform))}`
  return { args: [...flags, loader], loader, file }
}

/** cmd.exe rejects a command line longer than this many UTF-16 units. */
export const CMD_LINE_LIMIT = 8191

/**
 * Fails before start when `spawn(command, args, { shell: true })` on Windows
 * would exceed cmd.exe's line limit. cmd.exe would refuse it too, but only
 * after start and with a message that is easy to miss in a log.
 */
export function assertCmdLineFits(
  command: string,
  args: readonly string[] = [],
  platform: NodeJS.Platform = process.platform,
  comspec: string = process.env.ComSpec ?? 'cmd.exe',
): void {
  if (platform !== 'win32') return
  const line = [command, ...args].join(' ')
  // Node runs `<comspec> /d /s /c "<line>"`.
  const length = `${comspec} /d /s /c "${line}"`.length
  if (length > CMD_LINE_LIMIT) {
    throw new Error(
      `Command is too long for cmd.exe (${length} > ${CMD_LINE_LIMIT} characters); it was not started. ` +
        'Move the command into a script file and run that file.',
    )
  }
}
