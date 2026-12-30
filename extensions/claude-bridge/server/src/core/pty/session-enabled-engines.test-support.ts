// The switch fixture supplies the three fake CLIs. These tests also need an
// enabled Antigravity and a signed-in fixture account for its shared home.
import './session-switch-fixture.test-support'
import { createChat as requestChat, state } from './session-codex-fixture.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, beforeEach, expect, vi } from 'vitest'
import { setEngineEnabled } from '../engine/engine-enablement'

beforeAll(() => setEngineEnabled('antigravity', true))
beforeEach(() => {
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(state.home, 'sync'))
  const home = path.join(state.home, 'antigravity-home')
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
  const token = path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  fs.mkdirSync(path.dirname(token), { recursive: true })
  fs.writeFileSync(token, 'fake-token')
})

/** A different engine cannot exercise the driver named in a test. */
export async function createChat(
  client: Parameters<typeof requestChat>[0],
  options: { engine: string; [key: string]: unknown },
) {
  const created = await requestChat(client, options)
  expect(created, created.error).toMatchObject({ type: 'session:created', engine: options.engine })
  return created
}

export { port, say } from './session-codex-fixture.test-support'
