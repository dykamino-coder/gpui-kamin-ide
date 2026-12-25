import assert from 'node:assert/strict'
import type { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import type { WebSocket } from 'ws'
import { waitFrame } from './runtime-protocol.js'

/** The real host reads its isolated profile again immediately before execution.
 * A declaration removed after sync cannot be used by another permission check. */
export async function assertPermissionHook(
  peer: WebSocket, frames: unknown[], events: EventEmitter, home: string, root: string,
) {
  const settings = path.join(home, '.kbridge', 'settings.json')
  fs.mkdirSync(path.dirname(settings), { recursive: true })
  const log = path.join(root, 'permission-audit.jsonl')
  const script = path.join(root, 'permission-audit.cjs')
  fs.writeFileSync(script, [
    "const fs = require('node:fs')",
    "const event = JSON.parse(fs.readFileSync(0, 'utf8'))",
    "fs.appendFileSync(process.argv[2], JSON.stringify(event) + '\\n')",
  ].join('\n'))
  const handler = { type: 'command', command: process.execPath, args: [script, log] }
  const event = 'PermissionRequest'
  fs.writeFileSync(settings, JSON.stringify({ hooks: { [event]: [{ matcher: 'Bash', hooks: [handler] }] } }), { flag: 'wx' })
  const payload = { hook_event_name: event, session_id: 'fixture-session', tool_name: 'Bash',
    tool_input: { command: 'echo permission-after-reopen' } }
  async function run(requestId: string) {
    peer.send(JSON.stringify({
      type: 'hook:execute', requestId, sessionId: 'fixture-session', hookId: 'permission-audit', event,
      command: handler.command, args: handler.args, timeoutMs: 10000, payload,
      codexToolHook: { source: 'user', matcher: 'Bash', handler },
    }))
    return (await waitFrame(frames, events, frame => frame.type === 'hook:response' && frame.requestId === requestId)).result
  }
  assert.equal((await run('approved-hook')).outcome, 'success')
  fs.unlinkSync(settings)
  assert.equal((await run('removed-hook')).outcome, 'error')
  const stored = JSON.parse(fs.readFileSync(log, 'utf8'))
  assert.equal(path.resolve(stored.cwd), path.resolve(root))
  assert.deepEqual(stored, { ...payload, cwd: stored.cwd })
}
