import { describe, expect, it } from 'vitest'
import { changedSettings, hasConflict, networkChanged } from './settings-edit'

const base = {
  httpProxy: null,
  httpsProxy: 'http://proxy.example:8080',
  noProxy: null,
  caCert: null,
  logLevel: 'error',
  maxRequests: 1000,
}
const newer = { ...base, httpsProxy: 'http://other.example:8080' }

describe('Configuration edits', () => {
  it('never sends the legacy request pruning limit from the editor', () => {
    expect(changedSettings(base, { ...base, maxRequests: 9 })).toEqual({})
  })
  it('saves and clears the mirror independently of proxy restarts and detects concurrent edits', () => {
    const changed = { ...base, githubReleasesMirror: 'https://mirror.example/' }
    const clear = changedSettings(changed, { ...changed, githubReleasesMirror: null })
    expect(clear).toEqual({ githubReleasesMirror: null })
    expect(changedSettings(base, changed)).toEqual({ githubReleasesMirror: changed.githubReleasesMirror })
    expect(networkChanged(base, changed)).toBe(false)
    expect(hasConflict(changed, base, clear)).toBe(true)
    expect(hasConflict(base, changed, { logLevel: 'debug' })).toBe(false)
  })

  it('preserves a proxy saved in a different tab when only the log level is edited', () => {
    const changes = changedSettings(base, { ...base, logLevel: 'info', sessionCache: false })
    expect(changes).toEqual({ logLevel: 'info' })
    expect(hasConflict(base, newer, changes)).toBe(false)
    expect(networkChanged(newer, { ...newer, ...changes })).toBe(false)
  })

  it('asks for a review before a stale proxy edit or reset', () => {
    expect(hasConflict(base, newer, { httpsProxy: null })).toBe(true)
    expect(hasConflict(base, newer, { httpProxy: 'http://proxy.example:8080' })).toBe(true)
    expect(hasConflict(base, newer, null)).toBe(true)
    expect(hasConflict(base, base, null)).toBe(false)
  })

  it('preserves explicit clears and flags proxy, bypass and CA changes for restart', () => {
    const cleared = { ...base, httpsProxy: null }
    expect(changedSettings(base, cleared)).toEqual({ httpsProxy: null })
    expect(networkChanged(base, cleared)).toBe(true)
    expect(networkChanged(base, { ...base, noProxy: 'example.org' })).toBe(true)
    expect(networkChanged(base, { ...base, caCert: '/example.pem' })).toBe(true)
    expect(changedSettings(base, base)).toEqual({})
  })
})
