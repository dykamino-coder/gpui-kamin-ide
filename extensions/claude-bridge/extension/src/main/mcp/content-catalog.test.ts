import { expect, it } from 'vitest'
import { contentCatalog, exposedToolName, publishedPrompt, publishedResource } from './content-catalog'

function fixture() {
  const id = 'сервер /%#?'
  const state = {
    status: 'connected' as const,
    config: { id, name: 'a b', type: 'sse' as const, enabled: true },
    resources: [{ name: 'item', uri: 'test:///😀 x?y=2' }], resourceTemplates: [],
    prompts: [{ name: 'hello__world' }],
  }
  return { id, state, servers: new Map([[id, state]]) }
}

it('resolves only the currently advertised exact URI and prompt', () => {
  const { id, servers, state } = fixture()
  const { resources, prompts } = contentCatalog(servers)
  const { uri, rawUri } = resources[0]!
  expect(publishedResource(servers, uri)).toEqual({ serverId: id, rawUri })
  for (const value of [rawUri, uri + '=', uri + '\n', uri.replace('%23', '%'), uri.replace('%2F', '%2f')]) {
    expect(publishedResource(servers, value)).toBeUndefined()
  }
  expect(prompts[0]!.name).toBe('a_b__hello__world')
  expect(publishedPrompt(servers, prompts[0]!.name)).toEqual({ serverId: id, rawName: 'hello__world' })
  const offline = new Map([[id, { ...state, status: 'disconnected' as const }]])
  expect(publishedResource(offline, uri)).toBeUndefined()
  expect(publishedPrompt(offline, prompts[0]!.name)).toBeUndefined()
  state.prompts = []
  state.resources = []
  expect(publishedResource(servers, uri)).toBeUndefined()
  expect(publishedPrompt(servers, prompts[0]!.name)).toBeUndefined()
})

it('preserves plugin names and stable first-match order, even for overlapping prefixes', () => {
  const { id, state } = fixture()
  expect(exposedToolName(state, 'run')).toBe('run')
  const config = { ...state.config, sourceType: 'plugin' as const, pluginName: 'p', pluginServerName: 's' }
  const first = { ...state, config }
  const second = { ...state, config: { ...config, pluginServerName: 's__hello' }, prompts: [{ name: 'world' }] }
  const servers = new Map([[id, first], ['other', second]])
  const name = 'plugin_p_s__hello__world'
  expect(exposedToolName(first, 'run')).toBe('plugin_p_s__run')
  expect(contentCatalog(servers).prompts.map(item => item.name)).toEqual([name, name])
  expect(publishedPrompt(servers, name)?.serverId).toBe(id)
  servers.delete(id)
  expect(publishedPrompt(servers, name)).toEqual({ serverId: 'other', rawName: 'world' })
})
