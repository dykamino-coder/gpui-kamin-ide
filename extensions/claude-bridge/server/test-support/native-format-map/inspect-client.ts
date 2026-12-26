import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { hash, type Capture, type Engine } from './model.js'

export interface Config {
  image: string
  clients: Record<Engine, { binary: string; command?: string; args?: string[] }>
  codexSource: string
  codexArchive: string
  corpus?: string
}

export function clientVersion(config: Config, engine: Engine) {
  const client = config.clients[engine]
  if (!client?.binary) throw new Error('Missing binary for ' + engine)
  const output = execFileSync(client.command ?? client.binary, [...(client.args ?? []), '--version'], {
    encoding: 'utf8',
    timeout: 30000,
  })
  const version = output.match(/\bv?(\d+\.\d+\.\d+)\b/)?.[1]
  if (!version) throw new Error(engine + ': runtime version not found')
  return version
}

type Inspector = (config: Config, client: Config['clients'][Engine], version: string) => Promise<Capture>

const inspectors: Record<Engine, Inspector> = {
  claude: async (_, client, version) => {
    const bytes = await readFile(client.binary)
    return (await import('./claude.js')).extractClaude(bytes, version, hash(bytes))
  },
  antigravity: async (_, client, version) => {
    const bytes = await readFile(client.binary)
    return (await import('./protobuf.js')).extractProtobuf(bytes, version, hash(bytes))
  },
  codex: async (config, client, version) => {
    const { extractCodex } = await import('./codex.js')
    const { extractCodexAppServerFromBinary } = await import('./codex-app-server.js')
    const fingerprint = hash(await readFile(client.binary))
    const capture = await extractCodex(config.codexSource, version, fingerprint, await readFile(config.codexArchive))
    const api = extractCodexAppServerFromBinary(client.binary, client.command, client.args)
    Object.assign(capture.definitions, api.definitions)
    capture.roots = Object.keys(capture.definitions).sort()
    capture.sources = [...capture.sources, ...api.sources].sort((a, b) => a.id.localeCompare(b.id))
    return capture
  },
}

export async function inspectClient(config: Config, engine: Engine) {
  return inspectors[engine](config, config.clients[engine], clientVersion(config, engine))
}
