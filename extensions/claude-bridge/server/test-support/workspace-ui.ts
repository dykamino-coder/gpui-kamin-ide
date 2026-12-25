import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import type WebSocket from 'ws'
import { expect, vi } from 'vitest'
import { antigravityDriver } from '../src/core/pty/antigravity-driver'
import { NativeModeControl } from '../src/core/pty/native-mode-control'
import { observeEngineMode } from '../src/core/pty/permission-modes'
import type { PtySession } from '../src/core/types/pty'
import type { Call } from './workspace-tools'

export async function verifyWorkspaceUi(
  session: PtySession,
  socket: WebSocket,
  call: Call,
  post: (method: string, params: unknown, id?: number) => Promise<Response>,
) {
  let id = 3000
  const frames: { channel: string; args: any[] }[] = []
  const observe = (data: WebSocket.RawData) => {
    const frame = JSON.parse(data.toString())
    if (frame.kind === 'event') frames.push(frame)
  }
  socket.on('message', observe)
  const send = (channel: string, ...args: unknown[]) => socket.send(JSON.stringify({ kind: 'send', channel, args }))
  async function event(channel: string, match: string) {
    const find = () => frames.find((frame) => frame.channel === channel && JSON.stringify(frame.args).includes(match))
    await expect.poll(find, { timeout: 3000, message: channel + ' ' + match }).toBeDefined()
    return find()!.args
  }

  const initial = session.engine
  const launch = session.launchConfig!
  const previous = launch.permissionMode
  const modes = session.permissionModes
  const remote = createServer((_req, res) => res.end('/* fixture entry */'))
  remote.listen(0, '127.0.0.1')
  await once(remote, 'listening')
  try {
    const answer = call(id++, 'AskUserQuestion', {
      questions: [{ question: 'Выбрать режим?', options: [{ label: 'Один' }, { label: 'Два' }] }],
    })
    const [tab, question] = await event('ask-user-question', 'Выбрать режим?')
    send('ask-user-response', question.requestId, 'Один', 'wrong-tab')
    send('ask-user-response', question.requestId, 'Два', tab)
    expect((await answer).content[0]!.text).toContain('Два')
    expect((await call(id++, 'PushNotification', { message: 'Готово 3000' })).isError).not.toBe(true)
    const [notice] = await event('workspace:effect', 'Готово 3000')
    send('workspace:effect-result', notice.id, null)
    const entry = 'http://127.0.0.1:' + (remote.address() as AddressInfo).port + '/remoteEntry.js'
    const mount = await call(id++, 'preview_mount', {
      name: 'remote',
      entry,
      exposedModule: './Panel',
      props: { label: 'one' },
    })
    expect(mount.isError, mount.content[0]!.text).not.toBe(true)
    const descriptor = JSON.parse(mount.content[0]!.text)
    expect(descriptor).toMatchObject({ entry: '/preview/remotes/remote/remoteEntry.js', props: { label: 'one' } })
    const update = await call(id++, 'preview_update', { props: { label: 'два' } })
    expect(JSON.parse(update.content[0]!.text)).toEqual({ ...descriptor, props: { label: 'два' } })
    expect((await call(id++, 'preview_unmount', {})).isError).not.toBe(true)
    expect((await call(id++, 'preview_update', { props: {} })).isError).toBe(true)

    session.engine = 'antigravity'
    launch.permissionMode = 'acceptEdits'
    session.permissionModes = ['acceptEdits', 'plan']
    // Only the terminal is synthetic. A keypress alone must not confirm a mode.
    const native = new NativeModeControl((key) => {
      expect(key).toBe('\x1b[Z')
      const next = launch.permissionMode === 'plan' ? 'acceptEdits' : 'plan'
      queueMicrotask(() => {
        observeEngineMode(session, next)
        native.observe(next)
      })
    }, new AbortController().signal)
    native.observe('acceptEdits')
    const change = vi.spyOn(antigravityDriver, 'planModeGateway').mockImplementation(async (s, mode, signal) => {
      expect(s).toBe(session)
      await native.change(mode, signal)
    })
    try {
      expect((await call(id++, 'EnterPlanMode', {})).isError).not.toBe(true)
      expect(launch.permissionMode).toBe('plan')
      for (const action of ['deny', 'cancel', 'accept']) {
        const plan = 'Тестовый план ' + action
        const request = id++
        const pending = call(request, 'ExitPlanMode', { plan })
        const [owner, card] = await event('elicitation-request', plan)
        expect(owner).toBe(tab)
        expect(card.toolName).toBe('ExitPlanMode')
        if (action === 'cancel') {
          await (await post('notifications/cancelled', { requestId: request })).text()
        } else send('elicitation-response', card.requestId, action, {}, owner)
        const reply = await pending
        expect(!!reply.isError, reply.content[0]!.text).toBe(action === 'cancel')
        expect(session.pendingElicitations.size).toBe(0)
        expect(launch.permissionMode).toBe(action === 'accept' ? 'acceptEdits' : 'plan')
      }
      expect(change.mock.calls.map(([, mode]) => mode)).toEqual(['plan', 'acceptEdits'])
    } finally {
      change.mockRestore()
    }
  } finally {
    session.permissionModes = modes
    launch.permissionMode = previous
    session.engine = initial
    socket.off('message', observe)
    remote.close()
    await once(remote, 'close')
  }
}
