// Recover a failed, self-installing Node launcher only inside a managed
// plugin cache. Never run a package manager on behalf of project servers.
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ownedCache } from '../plugins/cache-paths'
import { beginStart } from './start-report'
import { teardownServer } from './connection-lifecycle'
import { connectStdio } from './transports/stdio'
import type { McpServerState, TransportContext } from './transports/context'

export async function incompleteInstall(state: McpServerState): Promise<string | undefined> {
  const c = state.config
  if (c.sourceType !== 'plugin' || !c.pluginName || !c.marketplace || !c.sourcePath ||
      c.command !== 'node' || c.args?.length !== 1 || !c.args[0]) return
  const root = path.resolve(path.dirname(c.args[0]))
  if (!path.isAbsolute(c.args[0]) || !ownedCache(c.pluginName, c.marketplace, root) ||
      !/^cache-(?:[a-f0-9-]{36}|[a-f0-9]{36}-[1-9]\d*)$/i.test(path.basename(root)) ||
      path.basename(c.args[0]) !== 'boot.cjs' ||
      path.resolve(c.sourcePath) !== path.join(root, '.mcp.json')) return
  const modules = path.join(root, 'node_modules')
  const failure = state.permanentFailure?.replaceAll('\\', '/')
  const missing = failure?.match(/Cannot find module ['"]([^'"]+)['"]/)?.[1]
  if (!missing || !path.isAbsolute(missing)) return
  const relative = path.relative(modules, missing)
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return
  const regular = async (file: string) => (await fs.lstat(path.join(root, file)).catch(() => null))?.isFile()
  if (!(await regular('boot.cjs')) || !(await regular('package-lock.json')) ||
      !(await regular('package.json')) || !(await regular('boot-logic.cjs'))) return
  if (!(await fs.lstat(modules).catch(() => null))?.isDirectory()) return
  try {
    await fs.lstat(missing)
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
  }
  try {
    await fs.lstat(path.join(modules, '.package-lock.json'))
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
  }
  return modules
}

export async function connectPluginStdio(ctx: TransportContext, id: string, signal: AbortSignal): Promise<void> {
  const state = ctx.servers.get(id)!
  try {
    await connectStdio(ctx, id)
  } catch (error) {
    // The exited child has already released its transport slot. Only the
    // failure of this launch can authorize the one bootstrap retry.
    if (!state.permanentFailure || signal.aborted || (error as { exitCode?: number } | null)?.exitCode !== 1) throw error
    const modules = await incompleteInstall(state)
    if (!modules || signal.aborted || ctx.servers.get(id) !== state) throw error
    // No retry loop: keep the old tree intact, let the same launcher perform
    // its normal first-run install once, then propagate any second failure.
    const backup = modules + '.incomplete-' + randomUUID()
    await fs.rename(modules, backup)
    ctx.appendLog(id, 'warn', '[stdio] incomplete dependencies preserved as ' + path.basename(backup))
    if (signal.aborted || ctx.servers.get(id) !== state) throw error
    teardownServer(state)
    beginStart(state)
    state.status = 'connecting'
    state.expectedDisconnect = false
    state.error = undefined
    state.permanentFailure = undefined
    ctx.notifyChanged()
    await connectStdio(ctx, id)
  }
}
