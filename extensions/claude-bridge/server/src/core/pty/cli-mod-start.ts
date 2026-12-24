// Starts the module's transport for one CLI process, when that CLI is the tested one.
import { cliModNotLoaded } from './cli-mod-link'
import { CLI_MOD_VERSION, CliModTransport } from './cli-mod-transport'
import { probeCliVersion } from './cli-version-probe'

export async function createCliModTransport(
  sessionId: string,
  cli = { command: 'claude', prefix: [] as string[], env: process.env },
): Promise<CliModTransport | undefined> {
  if (process.env.BRIDGE_CLI_MOD === '0' || process.platform !== 'linux') return undefined
  // Do not load version-specific hooks into an unknown CLI. The handshake also
  // checks the version in case the executable changes between probe and spawn.
  let transport: CliModTransport | undefined
  try {
    const version = await probeCliVersion(cli)
    if (version !== `${CLI_MOD_VERSION} (Claude Code)`) return cliModNotLoaded(sessionId, version)
    transport = new CliModTransport(sessionId)
    await transport.listen()
    return transport
  } catch {
    transport?.dispose()
    return cliModNotLoaded(sessionId)
  }
}
