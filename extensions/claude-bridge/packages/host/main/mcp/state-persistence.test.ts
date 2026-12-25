import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { loadToolSchemaCache } from './state-persistence'

const profile = vi.hoisted(() => ({ root: '' }))
vi.mock('../bridge-state', () => ({ bridgeStatePath: (file: string) => path.join(profile.root, file) }))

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
