import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { antigravityAccount, releaseAntigravityHomeForTests } from './antigravity-home'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  releaseAntigravityHomeForTests()
})
it('reports a missing store as signed out without running the CLI', () => {
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(os.tmpdir(), 'cxadmin6-absent-home'))
  expect(antigravityAccount(true)).toEqual({ loggedIn: false, error: null })
})
it('uses only file metadata and exposes a safe reason when the check fails', () => {
  vi.spyOn(fs, 'readdirSync').mockReturnValue(['jetski-standalone-oauth-token'] as never)
  vi.spyOn(fs, 'statSync').mockReturnValue({ isFile: () => true, size: 10 } as never)
  const read = vi.spyOn(fs, 'readFileSync')
  expect(antigravityAccount(true)).toEqual({ loggedIn: true, error: null })
  expect(read).not.toHaveBeenCalled()
  vi.mocked(fs.readdirSync).mockImplementation(() => {
    throw Object.assign(new Error('private path'), { code: 'EACCES' })
  })
  expect(antigravityAccount(true)).toEqual({
    loggedIn: null,
    error: 'Antigravity token storage metadata check failed (EACCES)',
  })
})
