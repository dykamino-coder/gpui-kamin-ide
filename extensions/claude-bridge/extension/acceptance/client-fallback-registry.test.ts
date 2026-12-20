import { describe, expect, it } from 'vitest'
import { agentEngineInfos } from '../../server/src/core/pty/session-ws-agent'
import { CLAUDE_MODELS } from '../../server/src/core/pty/claude-models'
import { ADMIN_ENGINES, LEGACY_AGENT_ENGINE } from '../../server/src/core/engine/engines'
import { KNOWN_ENGINES, LEGACY_ENGINE } from '@kamin/bridge-host/shared/types'
import { KNOWN_ENGINES as SHARED_ENGINES, LEGACY_ENGINE as SHARED_LEGACY_ENGINE } from '@kamin/bridge-contracts/engine-types'

// The chat clients keep a copy of the server's registry and of the Claude
// model list for servers that do not send them yet (agent:preferences without
// `engines`, a chat not connected). The copies must say what the server says.
// This package's checks run on changes of the server, the extension and these
// webview copies (pr-checks.yml, bridge_extension). The webview files are
// loaded by a computed path: this package's typecheck must not compile them.
const webview = (file: string) =>
  import(/* @vite-ignore */ new URL(`../../webview/${file}`, import.meta.url).href)

describe('client fallback copies of the engine registry', () => {
  it.each(KNOWN_ENGINES)('$name sends the dashboard SVG paths and colour', info => {
    const engine = ADMIN_ENGINES.find(engine => engine.id === info.id)!
    expect(agentEngineInfos().find(e => e.id === info.id)?.brandIcon).toEqual({ paths: engine.icon.paths, color: engine.color })
  })
  it('KNOWN_ENGINES of the extension and the webview equal the registry the server sends', async () => {
    // chatCommands is only for clients before the menu read slashCommands.
    const server = agentEngineInfos().map(({ chatCommands: _legacy, ...info }) => info)
    expect(KNOWN_ENGINES).toEqual(server)
    expect(LEGACY_ENGINE).toBe(LEGACY_AGENT_ENGINE)
    expect(SHARED_ENGINES).toEqual(server)
    expect(SHARED_LEGACY_ENGINE).toBe(LEGACY_AGENT_ENGINE)
  })

  it('the webview FALLBACK_MODELS equal the Claude driver list', async () => {
    const { FALLBACK_MODELS } = await webview('src/lib/model-options.ts')
    expect(FALLBACK_MODELS.map((entry: object) => ({ ...entry }))).toEqual(CLAUDE_MODELS.map((entry) => ({ ...entry })))
  })
})
