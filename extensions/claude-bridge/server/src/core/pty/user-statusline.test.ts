import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cancelSessionLocalExecs, handleLocalHookResponse } from '../hooks/dispatcher'
import { createHooksRoutes } from '../hooks/routes'
import type { PtySession } from '../types/pty'
import { sessions } from './session-core'
import { writeStatusLineScript } from './session-statusline'
import {
  declareUserStatusLine,
  forgetUserStatusLine,
  readUserStatusLine,
  runUserStatusLine,
  USER_STATUSLINE_EVENT,
} from './user-statusline'

const id = 'user-statusline'
let tmp: string | null = null

function dir(): string {
  tmp = testDirectorySync(path.join(os.tmpdir(), 'bridge-user-statusline-'))
  return tmp
}

function settings(name: string, value: unknown): string {
  const file = path.join(tmp ?? dir(), name)
  fs.writeFileSync(file, JSON.stringify(value))
  return file
}

/** A client that answers every command with `print(frame)`; frames are kept. */
function client(print: (frame: Record<string, unknown>) => string, delayMs = 0) {
  const frames: Array<Record<string, unknown>> = []
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    send: vi.fn((raw: string) => {
      const frame = JSON.parse(raw) as Record<string, unknown>
      frames.push(frame)
      const reply = () =>
        handleLocalHookResponse(ws, frame.requestId as string, {
          stdout: print(frame),
          stderr: '',
          exitCode: 0,
          outcome: 'success',
          durationMs: 1,
        })
      if (delayMs) setTimeout(reply, delayMs)
      else reply()
    }),
  })
  return { ws, frames }
}

function session(ws: unknown): PtySession {
  const value = { id, ws, mcpToken: 'synthetic', cwd: 'C:\\work\\project', state: 'running' } as unknown as PtySession
  sessions.set(id, value)
  return value
}

afterEach(() => {
  cancelSessionLocalExecs(id)
  forgetUserStatusLine(id)
  sessions.delete(id)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  tmp = null
})

describe('the status line the user declared', () => {
  it('is read from the settings, the project file winning over the user file', () => {
    const user = settings('user.json', { statusLine: { type: 'command', command: 'user-line', padding: 2 } })
    const project = settings('project.json', { statusLine: { type: 'command', command: 'project-line' } })
    const none = settings('none.json', { model: 'x' })

    expect(readUserStatusLine([user, none])).toEqual({ command: 'user-line', padding: 2 })
    expect(readUserStatusLine([user, project])).toEqual({ command: 'project-line' })
    expect(readUserStatusLine([none, path.join(tmp!, 'absent.json')])).toBeUndefined()
    expect(
      readUserStatusLine([settings('empty.json', { statusLine: { type: 'command', command: ' ' } })]),
    ).toBeUndefined()
  })

  it('runs on the client with the snapshot, the project folder as the client knows it', async () => {
    const { ws, frames } = client(() => 'main * 12%')
    declareUserStatusLine(id, { command: 'my-line.sh' })

    const text = await runUserStatusLine(session(ws), {
      cwd: '/home/bridge/work',
      model: { display_name: 'Sonnet' },
      workspace: { current_dir: '/home/bridge/work', project_dir: '/home/bridge/work', added_dirs: [] },
    })

    expect(text).toBe('main * 12%')
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({
      type: 'hook:execute',
      sessionId: id,
      command: 'my-line.sh',
      cwd: 'C:\\work\\project',
      payload: {
        cwd: 'C:\\work\\project',
        model: { display_name: 'Sonnet' },
        workspace: { current_dir: 'C:\\work\\project', project_dir: 'C:\\work\\project', added_dirs: [] },
      },
    })
  })

  it('runs nothing when the user declared no status line', async () => {
    const { ws, frames } = client(() => 'never')
    expect(await runUserStatusLine(session(ws), {})).toBe('')
    expect(frames).toHaveLength(0)
  })

  it("gives snapshots that arrive during a run that run's line", async () => {
    const { ws, frames } = client(() => 'one run', 20)
    declareUserStatusLine(id, { command: 'slow-line' })
    const live = session(ws)

    const lines = await Promise.all([
      runUserStatusLine(live, {}),
      runUserStatusLine(live, {}),
      runUserStatusLine(live, {}),
    ])

    expect(lines).toEqual(['one run', 'one run', 'one run'])
    expect(frames).toHaveLength(1)
    await runUserStatusLine(live, {})
    expect(frames).toHaveLength(2)
  })

  it('keeps the last line while no client is attached and shows nothing for a failed command', async () => {
    const { ws } = client(() => 'last line')
    declareUserStatusLine(id, { command: 'my-line' })
    const live = session(ws)
    expect(await runUserStatusLine(live, {})).toBe('last line')

    ;(live as { ws: unknown }).ws = null
    expect(await runUserStatusLine(live, {})).toBe('last line')

    const failing = Object.assign(new EventEmitter(), {
      readyState: 1,
      send(raw: string) {
        const frame = JSON.parse(raw) as { requestId: string }
        handleLocalHookResponse(failing, frame.requestId, {
          stdout: 'usage: my-line',
          stderr: 'boom',
          exitCode: 2,
          outcome: 'error',
          durationMs: 1,
        })
      },
    })
    ;(live as { ws: unknown }).ws = failing
    expect(await runUserStatusLine(live, {})).toBe('')
  })

  it('is served by the session relay route under the session credential', async () => {
    const { ws } = client((frame) => `line for ${(frame.payload as { model: string }).model}`)
    declareUserStatusLine(id, { command: 'my-line' })
    session(ws)
    const app = createHooksRoutes()
    const post = (token: string) =>
      app.request(`/api/hooks/${id}/${USER_STATUSLINE_EVENT}/user`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Bridge-Hook-Relay': 'command',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model: 'opus' }),
      })

    const ok = await post('synthetic')
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { result: { stdout: string } }).result.stdout).toBe('line for opus')
    expect((await post('wrong')).status).toBe(401)
  })
})

describe('the status-line script of a session', () => {
  function run(command: string[], input: string, env: NodeJS.ProcessEnv): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(command[0]!, command.slice(1), { env }, (error, stdout, stderr) => {
        if (error) reject(error)
        else resolve(stdout + stderr)
      })
      child.stdin!.end(input)
    })
  }

  async function relay(answer: (body: string, auth: string | undefined) => { status: number; body: string }) {
    const seen: Array<{ body: string; auth: string | undefined }> = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        seen.push({ body, auth: req.headers.authorization })
        const out = answer(body, req.headers.authorization)
        res.writeHead(out.status, { 'Content-Type': 'application/json' }).end(out.body)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    return { url: `http://127.0.0.1:${port}/api/hooks/s/StatusLine/user`, seen, close: () => server.close() }
  }

  const INPUT = JSON.stringify({ model: { display_name: 'Sonnet' }, context_window: { used_percentage: 12 } })

  it("prints what the user's command printed and still records what the chat needs", async () => {
    const home = dir()
    const hub = await relay(() => ({
      status: 200,
      body: JSON.stringify({ result: { stdout: 'main * 12%', stderr: '', exitCode: 0 } }),
    }))
    try {
      const setting = writeStatusLineScript(home, hub.url, 1)
      expect(setting.padding).toBe(1)
      const script = path.join(home, 'bridge-statusline.cjs')
      const result = path.join(home, 'bridge-statusline.json')

      const out = await run([process.execPath, script, result, hub.url], INPUT, {
        ...process.env,
        CLAUDE_BRIDGE_HOOK_TOKEN: 'synthetic',
      })

      expect(out).toBe('main * 12%')
      expect(hub.seen).toEqual([{ body: INPUT, auth: 'Bearer synthetic' }])
      expect(fs.existsSync(result)).toBe(true)
      expect(setting.command).toContain(hub.url)
    } finally {
      hub.close()
    }
  })

  it('prints nothing for a refused or broken relay, and nothing without one', async () => {
    const home = dir()
    const hub = await relay(() => ({ status: 401, body: JSON.stringify({ error: 'Unauthorized' }) }))
    try {
      const plain = writeStatusLineScript(home)
      expect(plain).toEqual({ type: 'command', command: plain.command })
      const script = path.join(home, 'bridge-statusline.cjs')
      const result = path.join(home, 'bridge-statusline.json')
      const env = { ...process.env, CLAUDE_BRIDGE_HOOK_TOKEN: 'synthetic' }

      expect(await run([process.execPath, script, result, hub.url], INPUT, env)).toBe('')
      expect(await run([process.execPath, script, result, 'http://127.0.0.1:1/x'], INPUT, env)).toBe('')
      expect(await run([process.execPath, script, result], INPUT, env)).toBe('')
      expect(hub.seen).toHaveLength(1)
    } finally {
      hub.close()
    }
  })
})
