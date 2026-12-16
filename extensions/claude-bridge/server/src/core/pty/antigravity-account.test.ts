import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  antigravityAccount,
  antigravityObservedSignIn,
  observeAntigravitySignIn,
  releaseAntigravityHomeForTests,
} from './antigravity-home'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  releaseAntigravityHomeForTests()
})
it('reports a missing store as signed out without running the CLI', () => {
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(os.tmpdir(), 'cxadmin6-absent-home'))
  expect(antigravityAccount(true)).toEqual({ loggedIn: false, error: null })
})
it('persists a confirmed sign-out after a previous successful turn across ordinary polls', () => {
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(os.tmpdir(), 'cxadmin6-absent-home'))
  observeAntigravitySignIn(true)
  expect(antigravityAccount(true).loggedIn).toBe(false)
  expect(antigravityAccount().loggedIn).toBe(false)
  expect(antigravityAccount().loggedIn).toBe(false)
})
it('uses only file metadata and exposes a safe reason when the check fails', () => {
  vi.spyOn(fs, 'readdirSync').mockReturnValue(['antigravity-oauth-token'] as never)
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
it('keeps the token-file guess out of chat admission: only an observed sign-in counts', () => {
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(os.tmpdir(), 'cxadmin6-absent-home'))
  expect(antigravityAccount(true).loggedIn).toBe(false)
  expect(antigravityObservedSignIn()).toBeNull()
  observeAntigravitySignIn(false)
  expect(antigravityObservedSignIn()).toBe(false)
})
// The card reads agy's model list, default model and quotas with short agy
// commands; this unit test runs no agy (antigravity.test.ts runs the fake one).
vi.mock('./antigravity-catalog', () => ({
  antigravityModelObservation: () => null,
  loadAntigravityModelObservation: () => Promise.reject(new Error('not run here')),
  lastAntigravityModels: () => null,
  cachedAntigravityModels: () => null,
  loadAntigravityModels: () => Promise.reject(new Error('not run here')),
}))
vi.mock('./antigravity-usage', () => ({
  forgetAntigravityUsage: () => {},
  cachedAntigravityUsage: () => null,
  lastAntigravityUsage: () => null,
  lastAntigravityBuckets: () => undefined,
  loadAntigravityUsage: () => Promise.reject(new Error('not run here')),
}))
vi.mock('./antigravity-default-model', () => ({
  antigravityDefaultModel: () => null,
  loadAntigravityDefaultModel: () => Promise.reject(new Error('not run here')),
}))
vi.mock('../engine/engine-auth', () => ({
  claudeAuth: () => ({ status: async () => ({ loggedIn: false }) }),
}))
vi.mock('../dashboard/controllers/account', () => ({
  loadDashboardAccount: async () => ({}),
}))
it('shows no TLS setting for engines whose connections the Bridge does not make', async () => {
  const { antigravityCardDriver, claudeCardDriver, codexCardDriver } = await import('../engine/card-drivers')
  expect((await antigravityCardDriver.details(false)).network).not.toHaveProperty('tlsVerify')
  expect((await claudeCardDriver.details(false)).network).toHaveProperty('tlsVerify')
  expect(codexCardDriver.details).toBeTypeOf('function')
})
it('lets chats back in once a token is written after the CLI asked for a sign-in', () => {
  const home = testDirectorySync(path.join(os.tmpdir(), 'agy-token-'))
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
  observeAntigravitySignIn(false)
  expect(antigravityObservedSignIn()).toBe(false)
  const dir = path.join(home, '.gemini/antigravity-cli')
  fs.mkdirSync(dir, { recursive: true })
  const token = path.join(dir, 'antigravity-oauth-token')
  fs.writeFileSync(token, 'x')
  fs.utimesSync(token, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
  expect(antigravityObservedSignIn()).toBeNull()
  expect(antigravityAccount()).toEqual({ loggedIn: true, error: null })
  fs.rmSync(home, { recursive: true, force: true })
})
