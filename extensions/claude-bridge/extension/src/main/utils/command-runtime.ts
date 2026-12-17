import fs from 'node:fs'
import path from 'node:path'
import { whereOnPath } from '@kamin/bridge-host/main/utils/where-on-path'
export { whereOnPath } from '@kamin/bridge-host/main/utils/where-on-path'

export interface RuntimeLookupOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  exists?: (candidate: string) => boolean
  which?: (command: string) => Promise<string | null>
}

export interface ResolvedShell {
  bin: string
  args: string[]
  kind: 'bash' | 'powershell' | 'sh' | 'zsh'
}

// Minimal Linux images can have rg, Git and shells but no 'which'. Probe
// candidates in PATH order without spawning a process or listing directories.
export async function whichExecutable(command: string, platform: NodeJS.Platform = process.platform, timeoutMs = 5000): Promise<string | null> {
  if (platform === 'win32') return whereOnPath(command)
  if (!command || command.includes('\0')) return null
  const dirs = command.includes('/') ? [''] : (process.env.PATH ?? '/usr/bin:/bin').split(':')
  let expired = false
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => { expired = true; resolve(null) }, timeoutMs)
  })
  async function find() {
    for (const dir of dirs) {
      if (expired) break
      const file = dir ? dir + (dir.endsWith('/') ? '' : '/') + command : command
      // Keep symlink/.. resolution with the OS. A child may have another cwd.
      const candidate = file.startsWith('/') ? file : process.cwd() + '/' + file
      try {
        await fs.promises.access(candidate, fs.constants.X_OK)
        if (expired) break
        if ((await fs.promises.stat(candidate)).isFile()) return candidate
      } catch { /* absent, inaccessible or a broken symlink */ }
    }
    return null
  }
  try {
    return await Promise.race([find(), timeout])
  } finally {
    clearTimeout(timer!)
  }
}

function lookupOptions(options: RuntimeLookupOptions): Required<Pick<RuntimeLookupOptions, 'platform' | 'env' | 'exists' | 'which'>> {
  const platform = options.platform ?? process.platform
  return {
    platform,
    env: options.env ?? process.env,
    exists: options.exists ?? fs.existsSync,
    which: options.which ?? ((command: string) => whichExecutable(command, platform)),
  }
}

/** Resolve Git for Windows Bash without ever accepting System32\\bash.exe,
 * which is the WSL launcher and fails on machines without a WSL distro. */
/** The host's own lookups are cached: the install does not change under a running host. */
const defaultLookups = new Map<string, Promise<string>>()
function cachedLookup(key: string, options: RuntimeLookupOptions, find: () => Promise<string>): Promise<string> {
  if (Object.keys(options).length > 0) return find()
  let found = defaultLookups.get(key)
  if (!found) {
    found = find()
    defaultLookups.set(key, found)
    found.catch(() => defaultLookups.delete(key))
  }
  return found
}

export function findBashExecutable(options: RuntimeLookupOptions = {}): Promise<string> {
  return cachedLookup('bash', options, () => lookupBash(options))
}

async function lookupBash(options: RuntimeLookupOptions): Promise<string> {
  const { platform, env, exists, which } = lookupOptions(options)
  if (platform !== 'win32') {
    const bash = await which('bash')
    if (bash) return bash
    if (exists('/bin/bash')) return '/bin/bash'
    throw new Error('Bash is not installed or is not available in PATH')
  }

  const configured = env.CLAUDE_CODE_GIT_BASH_PATH
  if (configured && exists(configured)) return configured

  const gitPath = await which('git')
  if (gitPath) {
    const derived = path.win32.resolve(path.win32.dirname(gitPath), '..', 'bin', 'bash.exe')
    if (exists(derived)) return derived
  }

  const candidates = [
    env.ProgramFiles && path.win32.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
    env['ProgramFiles(x86)'] && path.win32.join(env['ProgramFiles(x86)']!, 'Git', 'bin', 'bash.exe'),
    env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'),
  ].filter((candidate): candidate is string => Boolean(candidate))
  for (const candidate of candidates) {
    if (exists(candidate)) return candidate
  }

  throw new Error('Git Bash was not found. Install Git for Windows or set CLAUDE_CODE_GIT_BASH_PATH; ' + 'the Windows System32 bash.exe WSL launcher is not supported.')
}

export function findPowerShellExecutable(options: RuntimeLookupOptions = {}): Promise<string> {
  return cachedLookup('pwsh', options, () => lookupPowerShell(options))
}

async function lookupPowerShell(options: RuntimeLookupOptions): Promise<string> {
  const { platform, env, exists, which } = lookupOptions(options)
  const pwsh = await which('pwsh')
  if (pwsh) return pwsh

  if (platform === 'win32') {
    const candidates = [
      env.ProgramFiles && path.win32.join(env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'),
      env.SystemRoot && path.win32.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ].filter((candidate): candidate is string => Boolean(candidate))
    for (const candidate of candidates) {
      if (exists(candidate)) return candidate
    }
    const legacy = await which('powershell')
    if (legacy) return legacy
    throw new Error('PowerShell was not found (tried pwsh.exe and Windows PowerShell)')
  }

  throw new Error('PowerShell (pwsh) is not installed or is not available in PATH')
}

/** Match Claude Code's documented Windows policy: Git Bash by default, with
 * PowerShell fallback only when the hook did not explicitly require Bash. */
export async function resolveHookShell(requested?: 'bash' | 'powershell' | 'sh' | 'zsh', options: RuntimeLookupOptions = {}): Promise<ResolvedShell> {
  const platform = options.platform ?? process.platform
  if (platform === 'win32') {
    if (requested === 'sh' || requested === 'zsh') {
      throw new Error(`${requested} hooks are not supported natively on Windows; use bash (Git Bash) or powershell`)
    }
    if (requested === 'powershell') {
      return {
        bin: await findPowerShellExecutable(options),
        args: ['-NoProfile', '-NonInteractive', '-Command'],
        kind: 'powershell',
      }
    }
    if (requested === 'bash') {
      return {
        bin: await findBashExecutable(options),
        args: ['-c'],
        kind: 'bash',
      }
    }
    try {
      return {
        bin: await findBashExecutable(options),
        args: ['-c'],
        kind: 'bash',
      }
    } catch {
      return {
        bin: await findPowerShellExecutable(options),
        args: ['-NoProfile', '-NonInteractive', '-Command'],
        kind: 'powershell',
      }
    }
  }

  if (requested === 'powershell') {
    return {
      bin: await findPowerShellExecutable(options),
      args: ['-NoProfile', '-NonInteractive', '-Command'],
      kind: 'powershell',
    }
  }
  const kind = requested ?? 'bash'
  const bin = kind === 'bash' ? await findBashExecutable(options) : ((await (options.which ?? ((command: string) => whichExecutable(command, platform)))(kind)) ?? kind)
  return { bin, args: ['-c'], kind }
}

export function toPosixShellPath(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return value
  if (value.startsWith('\\\\')) return `//${value.slice(2).replace(/\\/g, '/')}`
  return value.replace(/\\/g, '/')
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

export function powerShellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}
