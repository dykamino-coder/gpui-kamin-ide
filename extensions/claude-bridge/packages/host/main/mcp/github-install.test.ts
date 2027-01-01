import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { bridgeStatePath, initBridgeState } from '../bridge-state'
import { installGitHubMcp } from './github-preset'
import { githubArchive } from './github-archive.test-support'

vi.mock('./transports/github-release', async (original) => ({
  ...await original<object>(), downloadGithubArchive: async () => githubArchive('github-mcp-server.exe', Buffer.from('MZfixture')),
}))

it('leaves nothing of a program that the disk had no room for', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'github-install-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  initBridgeState(root)
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' }, arch: { value: 'x64' } }))
  onTestFinished(() => { vi.unstubAllGlobals() })
  const write = fs.writeFile
  const full = vi.spyOn(fs, 'writeFile').mockImplementation(async (file) => {
    await write(file, 'MZ')
    throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
  })
  await expect(installGitHubMcp()).rejects.toThrow('no space')
  full.mockRestore()
  const folder = path.dirname(await installGitHubMcp())
  expect(folder.startsWith(bridgeStatePath('connectors', 'github'))).toBe(true)
  expect(await fs.readdir(folder)).toEqual(['github-mcp-server.exe'])
})
