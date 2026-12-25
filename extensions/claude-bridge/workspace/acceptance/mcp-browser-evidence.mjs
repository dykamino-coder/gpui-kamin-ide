import { fixtureEvidence } from './fixture-evidence.mjs'

// Deliberately bounded: these IDs describe only the assertions in the browser
// fixture, not external providers, other transports, every input or composed model acceptance.
export const mcpBrowserCases = {
  oauth: ['api:oauthConnectMcpServer', 'invoke:mcp:oauth-connect', 'api:oauthMcpStatus', 'invoke:mcp:oauth-status',
    'api:oauthDisconnectMcpServer', 'invoke:mcp:oauth-disconnect'],
  external: ['api:openExternal', 'invoke:open-external'],
  registry: ['api:listMcpRegistry', 'invoke:mcp:registry-list'],
  status: ['api:getMcpStatus', 'invoke:mcp:status'],
  list: ['api:getMcpServers', 'invoke:mcp:get-servers'],
  add: ['api:addMcpServer', 'invoke:mcp:add-server', 'api:onMcpServersChanged', 'event:mcp-servers-changed'],
  catalog: ['api:getMcpResources', 'invoke:mcp:get-resources', 'api:getMcpPrompts', 'invoke:mcp:get-prompts'],
  resource: ['api:readMcpResource', 'invoke:mcp:read-resource'],
  prompt: ['api:getMcpPrompt', 'invoke:mcp:get-prompt'],
  test: ['api:testMcpServer', 'invoke:mcp:test-server'],
  logs: ['api:getMcpTestLog', 'invoke:mcp:get-test-log', 'api:onMcpTestLog', 'event:mcp:test-log'],
  clear: ['api:clearMcpTestLog', 'invoke:mcp:clear-test-log', 'api:onMcpTestLogCleared', 'event:mcp:test-log-cleared'],
  progress: ['api:onMcpProgress', 'event:mcp-progress'],
  update: ['api:updateMcpServer', 'invoke:mcp:update-server'],
  toggle: ['api:toggleMcpServer', 'invoke:mcp:toggle-server'],
  remove: ['api:removeMcpServer', 'invoke:mcp:remove-server'],
  zeroPage: [],
}
for (const ids of Object.values(mcpBrowserCases)) Object.freeze(ids)
Object.freeze(mcpBrowserCases)

export function mcpBrowserEvidence() {
  const evidence = fixtureEvidence('mcp-browser', Object.fromEntries(Object.entries(mcpBrowserCases).map(([name, ids]) =>
    [name, { ids, assertion: 'Executed browser MCP case: ' + name }])))
  return { prove: evidence.prove, finish: () => ({ cases: Object.keys(mcpBrowserCases), checks: evidence.finish() }) }
}
