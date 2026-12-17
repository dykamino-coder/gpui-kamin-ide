import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { lspCommandExists } from '@kamin/bridge-host/main/plugin-lsp-command'
import { LspProcess } from './plugin-lsp-process'
import type { PluginLspConfig } from './plugin-lsp-config'

const spawned = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn: spawned }))

let root = ''
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-lsp-command-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
})
afterEach(() => {
  vi.restoreAllMocks()
  spawned.mockReset()
  fs.rmSync(root, { recursive: true, force: true })
})

it('finds a command on PATH, with the Windows shell extensions, and nothing else', () => {
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'tsls.cmd'), '')
  fs.writeFileSync(path.join(bin, 'plain'), '')
  expect(lspCommandExists('tsls', { Path: 'stale', PATH: bin, PATHEXT: '.EXE;.CMD' }, root, 'win32')).toBe(true)
  expect(lspCommandExists('missing-server', { PATH: bin }, root, 'win32')).toBe(false)
  expect(lspCommandExists(path.join(bin, 'plain'), {}, root)).toBe(true)
  expect(lspCommandExists(path.join(bin, 'absent'), {}, root)).toBe(false)
  // POSIX PATH lists are colon-separated, so this half runs where paths have no drive letter.
  if (process.platform !== 'win32') {
    expect(lspCommandExists('tsls', { PATH: bin }, root, 'linux')).toBe(false)
    expect(lspCommandExists('plain', { PATH: bin }, root, 'linux')).toBe(true)
  }
})

it('reports a server that is not installed in plain words and starts nothing', async () => {
  // Live on Windows: cmd.exe's localized "not recognized" text in CP866 reached
  // the model as unreadable UTF-8 in place of the reason.
  const config = {
    id: 'typescript-lsp:typescript',
    pluginId: 'typescript-lsp',
    pluginRoot: root,
    command: 'bridge-missing-language-server',
    args: [],
    env: {},
    transport: 'stdio',
    maxRestarts: 0,
  } as unknown as PluginLspConfig
  const error = await new LspProcess(config, root).start().catch((caught: Error) => caught)
  expect(String(error)).toContain(
    'language server command "bridge-missing-language-server" is not installed on this machine (not found on PATH)',
  )
  expect(spawned).not.toHaveBeenCalled()
})
