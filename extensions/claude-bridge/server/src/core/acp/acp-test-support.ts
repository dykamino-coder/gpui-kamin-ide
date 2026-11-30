// Shared by the ACP client tests: the fake agent, started per test and always
// closed, and process-liveness checks for the no-orphan guarantees.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AcpAgent, type AcpAgentOptions } from './client'
import type { AcpEvent } from './events'

export const FAKE_ACP_AGENT = fileURLToPath(new URL('../../../test-support/fake-acp-agent.mjs', import.meta.url))

const started: AcpAgent[] = []

export function fakeOptions(env: Record<string, string> = {}, options: Partial<AcpAgentOptions> = {}): AcpAgentOptions {
  return {
    command: process.execPath,
    args: [FAKE_ACP_AGENT],
    cwd: os.tmpdir(),
    env: { ...process.env, ...env },
    ...options,
  }
}

export async function startFake(
  env: Record<string, string> = {},
  options: Partial<AcpAgentOptions> = {},
  record = true,
): Promise<{ agent: AcpAgent; events: AcpEvent[] }> {
  const agent = await AcpAgent.start(fakeOptions(env, options))
  started.push(agent)
  const events: AcpEvent[] = []
  if (record) agent.onEvent((event) => events.push(event))
  return { agent, events }
}

export async function closeStarted(): Promise<void> {
  await Promise.all(started.splice(0).map((agent) => agent.close(200)))
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Polls until every pid is gone or the deadline passes; returns the survivors. */
export async function survivors(pids: number[], ms = 5_000): Promise<number[]> {
  const end = Date.now() + ms
  let left = pids.filter(alive)
  while (left.length && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    left = left.filter(alive)
  }
  return left
}

const tempDirs: string[] = []

export function pidFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-acp-'))
  tempDirs.push(dir)
  return path.join(dir, 'pids')
}

export function removeTempDirs(): void {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
}

export async function readPids(file: string, count: number): Promise<number[]> {
  const end = Date.now() + 5_000
  for (;;) {
    const pids = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number) : []
    if (pids.length >= count || Date.now() > end) return pids
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

export function textOf(events: AcpEvent[], role: 'agent' | 'user' = 'agent'): string {
  return events
    .map((event) =>
      event.kind === 'message' && event.role === role && event.content.type === 'text' ? event.content.text : '',
    )
    .join('')
}
