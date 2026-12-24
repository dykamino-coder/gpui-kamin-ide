// Shell snapshot — mirrors Claude Code CLI's `ShellSnapshot` approach.
//
// Our Bash tool spawns a fresh `bash -c <command>` per call (no persistent
// shell). To give each call what an interactive shell of the user has without
// re-running `.bashrc`/`.profile` every time, we capture once:
//
//   - functions (`declare -fp`), except `_*` completion helpers;
//   - aliases, with `expand_aliases` on so they work under `bash -c`;
//   - `shopt` options;
//   - PATH entries the profile added, prepended to the PATH of each call;
//   - environment variables the profile exported or changed.
//
// Only what the profile itself changed is replayed. A full `declare -p` dump
// (the previous approach) re-imposed the capture-time PATH and environment on
// every later call — dropping plugin `bin/` directories and any variable the
// host set after capture — and tried to overwrite bash's read-only variables.
//
// If the private snapshot cannot be created, fall back to a login shell.

import { writeShellSnapshot } from '../../utils/script-file'
import { spawn } from 'child_process'
import { windowsJobRunner } from './windows-job-runner'
import { endProcessTree } from '../../../process-tree'

type Snapshot = { file: string; remove: () => void }
let capture: { owner: AbortController; result: Promise<Snapshot | null> } | undefined
/** One slow start (a cold disk, a busy machine) must not leave every later
 *  command with a login shell. The wait doubles so a broken profile costs little. */
const RETRY_MS = 60_000
const MAX_RETRY_MS = 3_600_000
let failures = 0
let retryAt = Infinity

const SEPARATOR = '\u0001OCB-SNAPSHOT\u0001'

// Variables bash, MSYS or the terminal set by themselves on every start, or
// that describe one process rather than the user's setup.
const SKIP_VARIABLES = new Set([
  'PATH', 'PWD', 'OLDPWD', 'SHLVL', '_', 'HOME', 'TMP', 'TEMP', 'TMPDIR', 'SHELL', 'TERM',
  'PS1', 'PS2', 'PS4', 'PROMPT_COMMAND', 'COLUMNS', 'LINES', 'HOSTNAME', 'HOSTTYPE', 'MACHTYPE',
  'OSTYPE', 'SSH_AGENT_PID', 'SSH_AUTH_SOCK', 'EXECIGNORE', 'MSYSTEM', 'MSYSTEM_CARCH',
  'MSYSTEM_CHOST', 'MSYSTEM_PREFIX', 'MINGW_CHOST', 'MINGW_PACKAGE_PREFIX', 'MINGW_PREFIX',
  'CONFIG_SITE', 'ACLOCAL_PATH', 'MANPATH', 'INFOPATH', 'PKG_CONFIG_PATH', 'PKG_CONFIG_SYSTEM_INCLUDE_PATH',
  'PKG_CONFIG_SYSTEM_LIBRARY_PATH', 'SHELLOPTS', 'BASHOPTS', 'GIT_EDITOR', 'CLAUDECODE',
])

export function buildSnapshotScript(): string {
  // Sections separated by SEPARATOR lines. The login PATH is compared with the
  // PATH of a plain `bash -c` (see `plainPath`) in the same POSIX form.
  return [
    `printf '%s\\n' '${SEPARATOR}functions'`,
    `for f in $(compgen -A function); do case "$f" in _*) ;; *) declare -f "$f" ;; esac; done 2>/dev/null`,
    `printf '%s\\n' '${SEPARATOR}aliases'`,
    'alias -p 2>/dev/null',
    `printf '%s\\n' '${SEPARATOR}shopt'`,
    'shopt -p 2>/dev/null',
    `printf '%s\\n' '${SEPARATOR}path'`,
    'printf "%s\\n" "$PATH"',
    `printf '%s\\n' '${SEPARATOR}env'`,
    'for n in $(compgen -e); do printf "%s\\0%s\\0" "$n" "${!n}"; done',
  ].join('\n')
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Snapshot file text from the capture output; `baseEnv` is the environment
 *  the capture shell inherited. */
export function renderSnapshot(
  output: string,
  baseEnv: NodeJS.ProcessEnv,
  platform = process.platform,
  plainPath = '',
): string {
  const sections = new Map<string, string>()
  for (const part of output.split(`${SEPARATOR}`).slice(1)) {
    const newline = part.indexOf('\n')
    sections.set(part.slice(0, newline), part.slice(newline + 1))
  }
  const lines = ['# open-claude-bridge shell snapshot (auto-generated)']
  lines.push(sections.get('functions')?.trimEnd() ?? '')
  lines.push('shopt -s expand_aliases')
  lines.push(sections.get('shopt')?.trimEnd() ?? '')
  // Git for Windows aliases `node`/`python`/... to `winpty <exe>`, which
  // fails without a console ("stdin is not a tty"); native Claude Code drops
  // them too.
  const aliases = (sections.get('aliases') ?? '').split('\n').filter((line) => line && !/\bwinpty\b/.test(line))
  lines.push(aliases.join('\n'))
  // PATH entries the profile added: login PATH minus the PATH of a plain shell.
  const plain = new Set(plainPath.split(':'))
  const added = [...new Set((sections.get('path') ?? '').trim().split(':'))].filter((p) => p && !plain.has(p))
  if (added.length) lines.push(`export PATH=${shellQuote(added.join(':'))}:"$PATH"`)
  const env = (sections.get('env') ?? '').split('\0')
  const caseInsensitive = platform === 'win32'
  const base = new Map(Object.entries(baseEnv).map(([k, v]) => [caseInsensitive ? k.toUpperCase() : k, v]))
  for (let i = 0; i + 1 < env.length; i += 2) {
    const name = env[i]!.replace(/^\n+/, '')
    const value = env[i + 1]!
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || SKIP_VARIABLES.has(name) || name.startsWith('ORIGINAL_') ||
      name.startsWith('OCB_') || name.startsWith('BASH')) continue
    if (base.get(caseInsensitive ? name.toUpperCase() : name) === value) continue
    lines.push(`export ${name}=${shellQuote(value)}`)
  }
  return lines.filter(Boolean).join('\n') + '\n'
}

// Both probes belong to the same host. A stuck startup script, including
// BASH_ENV on a non-login shell, must not strand the other probe or its output.
function probe(bashPath: string, args: string[], limit: number, owner: AbortController): Promise<string | null> {
  return new Promise((resolve) => {
    const { signal } = owner
    if (signal.aborted) return resolve(null)
    const runner = windowsJobRunner()
    const proc = spawn(runner ?? bashPath, runner ? [bashPath, ...args] : args, {
      windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'ignore'],
    })
    const chunks: Buffer[] = []
    let bytes = 0
    let done = false
    const timer = setTimeout(() => owner.abort(), 10_000)
    function finish(value: string | null) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      chunks.length = 0
      resolve(value)
      if (value === null) owner.abort()
    }
    function cancel() {
      finish(null)
      proc.stdout?.destroy()
      // Closing the job also ends MSYS children no longer reachable through the launcher.
      if (runner) {
        try { if (proc.kill('SIGKILL')) return } catch { /* race with launcher exit */ }
      }
      void endProcessTree(proc)
    }
    signal.addEventListener('abort', cancel, { once: true })
    proc.stdout?.on('data', (data: Buffer) => {
      if (done) return
      bytes += data.length
      if (bytes > limit) return owner.abort()
      chunks.push(data)
    })
    proc.stdout?.on('error', () => { if (!done) owner.abort() })
    proc.on('error', () => finish(null))
    proc.on('close', code => {
      if (!done) finish(code === 0 ? Buffer.concat(chunks, bytes).toString('utf8') : null)
    })
  })
}

async function captureSnapshot(bashPath: string, owner: AbortController): Promise<Snapshot | null> {
  try {
    const [plain, captured] = await Promise.all([
      probe(bashPath, ['-c', 'printf "%s" "$PATH"'], 256 * 1024, owner),
      probe(bashPath, ['-ilc', buildSnapshotScript()], 4 * 1024 * 1024, owner),
    ])
    if (plain === null || !captured?.includes(SEPARATOR)) return null
    return saveSnapshot(renderSnapshot(captured, process.env, process.platform, plain))
  } catch {
    owner.abort()
    return null
  }
}

/** The profile may export private values. Never reuse a prior session's file. */
function saveSnapshot(contents: string): Snapshot | null {
  const { path: file, dispose: remove } = writeShellSnapshot(contents)
  process.once('exit', remove)
  return { file, remove }
}

/** Returns the path to the snapshot file, creating it on first call. Null
 *  if snapshot creation failed — callers should fall back to login shell.
 *  In-flight promise deduped so parallel bashExecute calls share one capture. */
export async function getOrCreateSnapshot(bashPath: string): Promise<string | null> {
  if (capture && Date.now() < retryAt) return (await capture.result)?.file ?? null
  const again = capture !== undefined
  retryAt = Infinity
  const owner = new AbortController()
  const result = captureSnapshot(bashPath, owner).then((snapshot) => {
    if (snapshot || capture?.owner !== owner) return snapshot
    retryAt = Date.now() + Math.min(RETRY_MS * 2 ** failures++, MAX_RETRY_MS)
    return null
  })
  capture = { owner, result }
  // The login shell works meanwhile: only the first capture is waited for.
  return again ? null : (await result)?.file ?? null
}

/** A host may unload the extension without exiting the process. */
export async function disposeShellSnapshot(): Promise<void> {
  const pending = capture
  capture = undefined
  failures = 0
  retryAt = Infinity
  if (!pending) return
  pending.owner.abort()
  const snapshot = await pending.result
  if (!snapshot) return
  process.removeListener('exit', snapshot.remove)
  snapshot.remove()
}

/** Prepend either `source <snapshotFile>` (preferred) or nothing (login
 *  shell handles it, added via shell flag by the caller). Returns the
 *  final command string to pass to `bash -c`. */
export function wrapCommandWithSnapshot(command: string, snapshotFile: string | null): string {
  if (!snapshotFile) return command
  // `|| true` guards against the (very rare) case where the snapshot file
  // has been tmp-reaped between capture and now. Forward slashes: MSYS bash
  // reads `C:/...` without backslash-escape surprises.
  const file = process.platform === 'win32' ? snapshotFile.replace(/\\/g, '/') : snapshotFile
  return `source '${file.replace(/'/g, "'\\''")}' 2>/dev/null || true\n${command}`
}

/** Should callers use `bash -lc` (login shell) instead of `bash -c`? True
 *  iff no snapshot is available — then the login shell does its own init. */
export function shouldUseLoginShell(snapshotFile: string | null): boolean {
  return !snapshotFile
}
