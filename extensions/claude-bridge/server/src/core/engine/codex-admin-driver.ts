import { EngineAccountActionError, type EngineAccountDriver, type EngineTerminalLaunch } from './admin-driver'
import { codexRuntime } from '../codex/codex-runtime'
import { resolveCodexCommand } from '../codex/binary'
import { codexTerminalArgs } from '../server/terminal-codex'
import { terminalEnv } from '../server/terminal-env'
import { classifyCodexError } from '../codex/codex-errors'
import { eventBus } from '../events/bus'

export async function launchCodexTerminal(command: string): Promise<EngineTerminalLaunch> {
  const args = codexTerminalArgs(command)
  const binary = resolveCodexCommand()
  const runtime = codexRuntime()
  const release = await runtime.acquireTerminal()
  return { file: binary.command, args: [...binary.args, ...args], env: terminalEnv(process.env, runtime.home), release }
}

export const codexAccountDriver: EngineAccountDriver = {
  status: (fresh) => codexRuntime().account.status({ fresh }),
  login: async () => {
    try {
      const login = await codexRuntime().account.startLogin()
      eventBus.emit('codex:account-updated', { engine: 'codex', pendingLogin: true })
      return login
    } catch (error) {
      const info = await codexRuntime().network.explain(classifyCodexError((error as Error).message))
      throw new EngineAccountActionError(info)
    }
  },
  logout: async () => {
    try {
      await codexRuntime().logout()
    } catch (error) {
      throw new EngineAccountActionError(classifyCodexError((error as Error).message))
    }
    eventBus.emit('codex:account-updated', { engine: 'codex', loggedIn: false })
  },
  cancel: () => codexRuntime().account.cancelLogin(),
  limits: async (fresh) => {
    const runtime = codexRuntime()
    return (await runtime.account.status({ fresh })).loggedIn ? runtime.account.limits({ fresh }) : null
  },
}
