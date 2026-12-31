import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PtySession } from '../types/pty'
import { copyRowReceipts, flushRowReceipts } from './attachment-storage'
import { promptProjection } from './attachment-rows'
import { maintenanceEntered, noteMaintenanceRows } from './maintenance-rows'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await flushRowReceipts(root)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reload-rows-'))
  roots.push(root)
  const file = path.join(root, 'journal')
  const session = { settingsDir: root, jsonlWatcher: { getFilePath: () => file } } as unknown as PtySession
  return { session, root, file }
}

const command =
  '<command-name>/reload-skills</command-name>\n<command-message>reload-skills</command-message>\n<command-args></command-args>'
const success = '<local-command-stdout>Reloaded skills: 12 skills available</local-command-stdout>'
const row = (uuid: string, content: string, promptId = 'one') => ({
  type: 'system' as const,
  subtype: 'local_command',
  uuid,
  content,
  promptId,
  timestamp: new Date().toISOString(),
})

it('marks only the maintenance pair across batches, replay and a new reader without writing the journal', async () => {
  const { session, root, file } = fixture()
  const old = { ...row('old', command), timestamp: new Date(0).toISOString() }
  fs.writeFileSync(file, JSON.stringify(old))
  maintenanceEntered(session, '/reload-skills')
  const echo = row('a', command)
  const result = row('b', success)
  const manual = [row('c', command, 'two'), row('d', success, 'two')]
  noteMaintenanceRows(session, [old, echo])
  expect(promptProjection(root)(echo).bridgeMaintenance).toBe(true)
  noteMaintenanceRows(session, [echo, result, ...manual])
  const rows = [old, echo, result, ...manual]
  await flushRowReceipts(root)
  expect(
    rows
      .map(promptProjection(root))
      .filter((r) => r.bridgeMaintenance)
      .map((r) => r.uuid),
  ).toEqual(['a', 'b'])
  expect(rows.every((r) => !('bridgeMaintenance' in r))).toBe(true)
  expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(old))
  expect(promptProjection(root)({ ...echo, content: '/model' }).bridgeMaintenance).toBeUndefined()
  const archive = fixture().root
  await copyRowReceipts([root], archive)
  expect(
    rows
      .map(promptProjection(archive))
      .filter((r) => r.bridgeMaintenance)
      .map((r) => r.uuid),
  ).toEqual(['a', 'b'])
})

it('does not take a typed command, an error, or output of another prompt', () => {
  const { session, root } = fixture()
  maintenanceEntered(session, '/reload-skills')
  maintenanceEntered(session)
  const typed = row('typed', command)
  noteMaintenanceRows(session, [typed])
  const show = promptProjection(root)
  expect(show(typed).bridgeMaintenance).toBeUndefined()
  for (const other of [
    row('error', '<local-command-stderr>Reload failed</local-command-stderr>'),
    { ...row('other', success, 'different'), parentUuid: 'echo-other' },
    { ...row('warning', success), level: 'warning' as const },
    row('problem', '<local-command-stdout>Reloaded skills: 1 plugin failed</local-command-stdout>'),
    row('info', '<local-command-stdout>Check the settings</local-command-stdout>'),
  ]) {
    maintenanceEntered(session, '/reload-skills')
    noteMaintenanceRows(session, [row('echo-' + other.uuid, command), other])
    expect(show(other).bridgeMaintenance).toBeUndefined()
  }
})

it('keeps the same command from a later submission or another journal', () => {
  const { session, root } = fixture()
  const typed = { ...row('person', command), submissionId: 'composer' }
  maintenanceEntered(session, '/reload-skills')
  noteMaintenanceRows(session, [typed])
  expect(promptProjection(root)(typed).bridgeMaintenance).toBeUndefined()
  maintenanceEntered(session, '/reload-skills')
  const other = row('other', command)
  Object.assign(session, { jsonlWatcher: { getFilePath: () => 'different' } })
  noteMaintenanceRows(session, [other])
  expect(promptProjection(root)(other).bridgeMaintenance).toBeUndefined()
})

it('recognizes a single local echo with its colored result after a caveat', () => {
  const { session, root } = fixture()
  maintenanceEntered(session, '/reload-skills')
  const caveat = {
    type: 'user' as const,
    uuid: 'hint',
    timestamp: new Date().toISOString(),
    message: { content: '<local-command-caveat>Local only</local-command-caveat>' },
  }
  const all = row('together', command + '\n' + success.replace('12', '\x1b[1m12\x1b[0m'))
  noteMaintenanceRows(session, [caveat, all])
  expect(promptProjection(root)(all).bridgeMaintenance).toBe(true)
})

it('recognizes older user envelopes but leaves plain and quoted text alone', () => {
  const { session, root } = fixture()
  const user = (uuid: string, content: string) => ({
    type: 'user' as const,
    uuid,
    message: { content },
    timestamp: new Date().toISOString(),
  })
  maintenanceEntered(session, '/reload-skills')
  const rows = [user('a', command), user('b', success), user('c', '/reload-skills'), user('d', 'Example: ' + command)]
  noteMaintenanceRows(session, rows)
  expect(
    rows
      .map(promptProjection(root))
      .filter((r) => r.bridgeMaintenance)
      .map((r) => r.uuid),
  ).toEqual(['a', 'b'])
})
