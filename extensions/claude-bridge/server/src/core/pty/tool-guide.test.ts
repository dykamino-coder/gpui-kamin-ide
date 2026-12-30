// The guide must agree with the gateway when all host requirements are met.
import 'reflect-metadata'
import { expect, it } from 'vitest'
import { CLIENT_TOOLS, type ClientToolName } from '@kamin/bridge-contracts/client-tools'
import { KNOWN_ENGINES } from '@kamin/bridge-contracts/engine-types'
import { offeredByBridge, TOOL_GUIDE } from '@kamin/bridge-contracts/tool-guide'
import { sessionToolCatalog } from './mcp-session-catalog'

const tools = Object.keys(CLIENT_TOOLS) as ClientToolName[]
const host = { place: 'workspace', platform: 'linux', tools }

it('describes every registered client tool', () => {
  expect(Object.keys(TOOL_GUIDE).sort()).toEqual([...tools].sort())
  for (const name of tools) {
    expect(TOOL_GUIDE[name].purpose).toMatch(/^[A-Z].+\.$/)
    expect(TOOL_GUIDE[name].effect.trim()).toBeTruthy()
    expect(offeredByBridge(name, 'unknown')).toBe(false)
  }
})

for (const { id } of KNOWN_ENGINES) {
  it('shows the client tools available through the gateway for ' + id, () => {
    const catalog = sessionToolCatalog({ engine: id, host, registeredTools: [] })
    const names = new Set(catalog.tools.map(tool => tool.name))
    expect(tools.filter(name => offeredByBridge(name, id))).toEqual(tools.filter(name => names.has(name)))
  })
}
