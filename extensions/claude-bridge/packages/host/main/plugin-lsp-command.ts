// Whether a plugin's language server command exists before it is started.
//
// On Windows the server starts through cmd.exe, so npm `.cmd` shims run. A
// command missing from PATH then fails inside the shell, and cmd prints its
// localized "is not recognized as a command" text in the console's OEM code
// page (CP866 on a Russian system), which reached the model as unreadable UTF-8
// in place of the reason. The command is looked up the way the shell would,
// and a missing one is reported in plain words before any process starts.
import fs from 'node:fs'
import path from 'node:path'

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function variable(env: NodeJS.ProcessEnv, name: string): string | undefined {
  // The launch sets PATH by its exact name over an inherited `Path`.
  if (env[name] !== undefined) return env[name]
  const key = Object.keys(env).find(k => k.toUpperCase() === name)
  return key === undefined ? undefined : env[key]
}

/** True when `command` names a file the shell can start from `cwd` with `env`'s PATH. */
export function lspCommandExists(command: string, env: NodeJS.ProcessEnv, cwd: string, platform = process.platform): boolean {
  if (!command.trim()) return false
  const windows = platform === 'win32'
  const extensions = windows
    ? ['', ...(variable(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)]
    : ['']
  const candidates = (base: string) => extensions.flatMap(ext => [base + ext, base + ext.toLowerCase()])
  const separators = windows ? /[\\/]/ : /\//
  if (separators.test(command))
    return candidates(path.resolve(cwd, command)).some(isFile)
  const dirs = (variable(env, 'PATH') ?? '').split(windows ? ';' : ':').filter(Boolean)
  // cmd.exe also looks in the current directory first.
  if (windows) dirs.unshift(cwd)
  return dirs.some(dir => candidates(path.join(dir, command)).some(isFile))
}
