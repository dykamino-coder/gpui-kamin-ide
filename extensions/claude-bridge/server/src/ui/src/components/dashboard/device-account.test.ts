import { afterEach, expect, it, vi } from 'vitest'

vi.mock('preact/compat', () => ({
  useState: (value: unknown) => [value, vi.fn()],
  useRef: (value: unknown) => ({ current: value }),
  useEffect: vi.fn(),
}))
import { useDeviceAccount } from './CodexAccountCard'

afterEach(() => vi.unstubAllGlobals())

it('uses only the selected device-code engine API for status, login, cancel and logout', async () => {
  const status = { loggedIn: true, email: null, planType: null, accountType: null, pendingLogin: null, error: null }
  const fetch = vi.fn(
    async (path: string) =>
      new Response(
        JSON.stringify(path.includes('/status') ? status : path.includes('/limits') ? { limits: null } : { ok: true }),
      ),
  )
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('localStorage', { getItem: () => null })
  vi.stubGlobal('confirm', () => true)
  const account = useDeviceAccount(true, { id: 'fixture-device', displayName: 'Fixture' })
  await account.refresh(true)
  await account.signIn()
  await account.cancel()
  account.signOut()
  await vi.waitFor(() => expect(fetch.mock.calls.some(([path]) => path.endsWith('/logout'))).toBe(true))
  // The dashboard client calls its own origin; the paths are what it asks for.
  const paths = fetch.mock.calls.map(([path]) => path.replace(/^https?:\/\/[^/]+/, ''))
  expect(paths).toContain('/api/engines/fixture-device/account/status?force=true')
  // Limits come from the registry card snapshot, not a second device-only fetch.
  expect(paths.some((path) => path.includes('/limits'))).toBe(false)
  for (const command of ['login', 'cancel', 'logout']) {
    expect(paths).toContain(`/api/engines/fixture-device/account/${command}`)
  }
  expect(paths.every((path) => path.startsWith('/api/engines/fixture-device/account/'))).toBe(true)
})
