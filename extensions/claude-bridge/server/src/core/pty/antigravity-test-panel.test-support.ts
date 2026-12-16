import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import { expireStartupDeadlines, waitForStartupDeadline } from './antigravity-test-clock.test-support'
import type { start } from './antigravity-test-driver.test-support'

/** Advance only after the real PTY/relay acknowledged the requested state. */
export async function failMcpPanel(cli: Awaited<ReturnType<typeof start>>, mode: string) {
  await expect.poll(cli.output, { timeout: 15_000 }).toContain('MCP Servers')
  if (mode !== 'silent') {
    await expect.poll(cli.output, { timeout: 15_000 }).toContain(mode === 'norow' ? 'bridge  error' : 'Tools: Read')
  }
  if (mode !== 'stuck') {
    await waitForStartupDeadline()
    expireStartupDeadlines()
    return
  }
  const escapes = path.join(cli.session.settingsDir, 'fake-mcp-esc.txt')
  for (let attempt = 1; attempt <= 3; attempt++) {
    await expect
      .poll(() => (fs.existsSync(escapes) ? fs.readFileSync(escapes, 'utf8').trim().split('\n').length : 0), {
        timeout: 15_000,
      })
      .toBe(attempt)
    await waitForStartupDeadline()
    expireStartupDeadlines()
  }
}
