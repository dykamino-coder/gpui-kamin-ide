import { describe, expect, it } from 'vitest'
import { agentEngineInfos } from './session-ws-agent'
import { CLAUDE_MODELS } from './claude-models'
import { LEGACY_AGENT_ENGINE } from '../engine/engines'

// The chat clients keep a copy of this server's registry and of the Claude
// model list for servers that do not send them yet (agent:preferences without
// `engines`, a chat not connected). The copies must say what the server says.
// The client files are loaded by a computed path: the server's typecheck has
// no DOM library and must not compile client sources.
const client = (file: string) => import(/* @vite-ignore */ new URL(`../../../../${file}`, import.meta.url).href)

describe('client fallback copies of the engine registry', () => {
  it('KNOWN_ENGINES of the webview and the extension equal the registry the server sends', async () => {
    const server = agentEngineInfos()
    for (const file of ['webview/shared/types.ts', 'extension/src/shared/types.ts']) {
      const types = await client(file)
      expect(types.KNOWN_ENGINES, file).toEqual(server)
      expect(types.LEGACY_ENGINE, file).toBe(LEGACY_AGENT_ENGINE)
    }
  })

  it('the webview FALLBACK_MODELS equal the Claude driver list', async () => {
    const { FALLBACK_MODELS } = await client('webview/src/lib/model-options.ts')
    expect(FALLBACK_MODELS.map((entry: object) => ({ ...entry }))).toEqual(CLAUDE_MODELS.map((entry) => ({ ...entry })))
  })
})
