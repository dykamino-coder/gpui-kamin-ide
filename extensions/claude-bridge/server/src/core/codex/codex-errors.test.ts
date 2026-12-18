import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { transcriptEngine } from '../pty/transcript-engine'
import {
  ACCOUNT_CHANGED,
  ACCOUNT_SIGNED_OUT,
  classifyCodexError,
  describeCodexError,
  describeCodexErrorOnHost,
  isThreadNotFound,
  loginRequired,
  THREAD_WRITER_BUSY,
} from './codex-errors'
import { VirtualPty } from './virtual-pty'

describe('classifyCodexError', () => {
  it.each([
    ['unexpected status 407 Proxy Authentication Required', 'proxy-auth'],
    ['error sending request: invalid peer certificate: UnknownIssuer', 'tls'],
    ['self-signed certificate in certificate chain', 'tls'],
    ['unexpected status 401 Unauthorized: token expired', 'unauthorized'],
    ['Your access token could not be refreshed: refresh_token reused', 'unauthorized'],
    ['stream disconnected before completion: Connection refused (os error 111)', 'network'],
    ['dns error: failed to lookup address information', 'network'],
    [
      'Error logging in: error sending request for url (https://auth.openai.com/api/accounts/deviceauth/usercode)',
      'network',
    ],
    ['403 Forbidden: {"error":{"code":"unsupported_country_region_territory"}}', 'region-blocked'],
    ['device code request failed with status 403 Forbidden', 'other'],
    ['model gpt-x is not supported', 'other'],
  ])('%s → %s', (text, kind) => {
    expect(classifyCodexError(text).kind).toBe(kind)
  })

  it('names the fix and keeps the original text', () => {
    const info = classifyCodexError('unexpected status 407 Proxy Authentication Required')
    expect(info.message).toContain('Bridge network settings')
    expect(describeCodexError(info)).toBe(`${info.message} (unexpected status 407 Proxy Authentication Required)`)
    expect(describeCodexError(classifyCodexError('plain failure'))).toBe('plain failure')
    expect(loginRequired().message).toContain('dashboard')
  })

  it('explains a thread another Codex process writes instead of passing the raw store error', () => {
    const info = classifyCodexError('thread 0000-fixture already has an active writer')
    expect(info.message).toBe(THREAD_WRITER_BUSY)
    expect(info.detail).toContain('active writer')
    expect(describeCodexError(info)).toBe(THREAD_WRITER_BUSY)
  })

  it('takes only codex\'s own "no rollout found" as a lost thread', () => {
    expect(isThreadNotFound('no rollout found for thread id 0000-fixture')).toBe(true)
    expect(isThreadNotFound('no rollout found for conversation id 0000-fixture')).toBe(true)
    for (const other of [
      'thread 0000-fixture already has an active writer',
      '401 Unauthorized',
      'failed to read thread: io',
    ])
      expect(isThreadNotFound(other), other).toBe(false)
  })

  it('says whether an account is left when the Codex terminal replaced the chat’s app-server', () => {
    const expired = 'unexpected status 401 Unauthorized: token expired'
    expect(describeCodexErrorOnHost(expired, undefined)).toBe(describeCodexError(classifyCodexError(expired)))
    expect(describeCodexErrorOnHost(expired, 'buffer-overflow')).toBe(describeCodexError(classifyCodexError(expired)))
    expect(describeCodexErrorOnHost(expired, 'account-changed')).toBe(`${ACCOUNT_CHANGED} (${expired})`)
    // logout: no new account to continue on.
    const out = describeCodexErrorOnHost(expired, 'signed-out')
    expect(out).toBe(`${ACCOUNT_SIGNED_OUT} (${expired})`)
    expect(out).not.toContain('new account')
    // Not a sign-in failure: told as it is.
    expect(describeCodexErrorOnHost('model gpt-x is not supported', 'signed-out')).toBe('model gpt-x is not supported')
  })
})

describe('VirtualPty', () => {
  it('interrupts on Ctrl+C, stops once on kill and reports the exit once', async () => {
    const stop = vi.fn(async () => 0)
    const interrupt = vi.fn()
    const pty = new VirtualPty({ interrupt, stop }, 80, 24)
    const exits: number[] = []
    pty.onExit(({ exitCode }) => exits.push(exitCode))
    pty.write('hello')
    pty.write('\x03')
    expect(interrupt).toHaveBeenCalledTimes(1)
    pty.resize(100, 30)
    expect([pty.cols, pty.rows]).toEqual([100, 30])
    pty.kill()
    pty.kill('SIGKILL')
    await vi.waitFor(() => expect(exits).toEqual([0]))
    expect(stop).toHaveBeenCalledTimes(1)
    pty.markExited(5)
    pty.write('\x03')
    expect(interrupt).toHaveBeenCalledTimes(1)
    const late: number[] = []
    pty.onExit(({ exitCode }) => late.push(exitCode))
    await vi.waitFor(() => expect(late).toEqual([0]))
  })

  it('reports an engine that died on its own', () => {
    const pty = new VirtualPty({ interrupt: () => {}, stop: async () => 0 })
    const exits: number[] = []
    pty.onExit(({ exitCode }) => exits.push(exitCode))
    pty.markExited(101)
    expect(exits).toEqual([101])
    expect(pty.exited).toBe(true)
  })
})

describe('transcriptEngine', () => {
  it('tells codex projections from Claude transcripts', () => {
    const dir = testDirectorySync(path.join(os.tmpdir(), 'engine-'))
    try {
      const codex = path.join(dir, 'a.jsonl')
      const claude = path.join(dir, 'b.jsonl')
      fs.writeFileSync(codex, '\n{"type":"user","engine":"codex"}\n')
      fs.writeFileSync(claude, '{"type":"user","message":{"role":"user","content":"x"}}\n')
      expect(transcriptEngine(codex)).toBe('codex')
      expect(transcriptEngine(claude)).toBe('claude')
      expect(transcriptEngine(path.join(dir, 'missing.jsonl'))).toBeNull()
      fs.writeFileSync(claude, '')
      expect(transcriptEngine(claude)).toBeNull()
      // Another server's engine is reported as such, never as Claude.
      fs.writeFileSync(codex, '{"type":"user","engine":"future-engine"}\n')
      expect(transcriptEngine(codex)).toEqual({ unknown: 'future-engine' })
      fs.writeFileSync(codex, `{"engine":"future-engine","text":"${'x'.repeat(70 * 1024)}"}\n`)
      expect(transcriptEngine(codex)).toEqual({ unknown: 'future-engine' })
      // A cut first line: only a top-level marker counts. A Claude line whose
      // tool input has its own `engine` key stays Claude.
      const big = 'x'.repeat(70 * 1024)
      fs.writeFileSync(codex, `{"type":"user","uuid":"u","engine":"codex","message":{"content":"${big}"}}\n`)
      expect(transcriptEngine(codex)).toBe('codex')
      fs.writeFileSync(
        claude,
        `{"type":"assistant","message":{"content":[{"type":"tool_use","input":{"engine":"antigravity","s":"a\\"}","t":"${big}"}}]}}\n`,
      )
      expect(transcriptEngine(claude)).toBe('claude')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
