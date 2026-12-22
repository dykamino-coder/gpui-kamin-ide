import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { loadToolSchemaCache, mutateClaudeJson } from './state-persistence'

const profile = vi.hoisted(() => ({ root: '' }))
vi.mock('../bridge-state', () => ({ bridgeStatePath: (file: string) => path.join(profile.root, file) }))

it('does not overwrite a broken user config when adding a connector', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-user-config-'))
  const home = vi.spyOn(os, 'homedir').mockReturnValue(folder)
  const file = path.join(folder, '.claude.json')
  try {
    await fs.writeFile(file, '{"incomplete":')
    await expect(mutateClaudeJson(servers => { servers.github = {} })).rejects.toThrow()
    expect(await fs.readFile(file, 'utf8')).toBe('{"incomplete":')
  } finally {
    home.mockRestore()
    await fs.rm(folder, { recursive: true, force: true })
  }
})

it('loads healthy connectors and drops an entire partial or empty catalog for cold discovery', async () => {
  profile.root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-cache-'))
  try {
    const tool = { name: 'lookup', description: 'Find', inputSchema: { type: 'object' } }
    const cache = { healthy: [tool], missing: null, partial: [tool, {}], empty: [], invalid: [{ ...tool, inputSchema: [] }] }
    await fs.writeFile(path.join(profile.root, 'mcp-tool-schemas.json'), JSON.stringify(cache))
    expect(loadToolSchemaCache()).toEqual({ healthy: [tool] })
  } finally {
    await fs.rm(profile.root, { recursive: true, force: true })
  }
})
