import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import path from 'node:path'

// npm.cmd needs cmd.exe on Windows. Launch npm's JS entry directly instead,
// so pack destinations and install paths are always a single literal argument.
export function npmCli(env = process.env, node = process.execPath) {
  const isFile = file => statSync(file, { throwIfNoEntry: false })?.isFile()
  const explicit = env.npm_execpath
  if (explicit && path.isAbsolute(explicit) && path.basename(explicit) === 'npm-cli.js' && isFile(explicit)) return explicit
  for (const dir of [path.dirname(node), ...(env.PATH ?? env.Path ?? '').split(path.delimiter)]) {
    if (!path.isAbsolute(dir)) continue
    for (const prefix of [dir, path.resolve(dir, '../lib')]) {
      const cli = path.join(prefix, 'node_modules/npm/bin/npm-cli.js')
      if (isFile(cli)) return cli
    }
  }
  // Distro packages can provide /usr/bin/npm without an adjacent node_modules.
  if (process.platform !== 'win32') return undefined
  throw new Error('Cannot find npm-cli.js next to Node or on PATH. Set npm_execpath to its absolute path.')
}

export function runNpm(args, options) {
  const cli = npmCli(options.env)
  return cli ? execFileSync(process.execPath, [cli, ...args], options) : execFileSync('npm', args, options)
}
