//! Одинаковые решения для старых и новых форм записи без изменения оригинала.
import { expect, it } from 'vitest'
import { feedKind, hiddenContext, serviceLabel, plainNotice, RenderModels, type ChatRow } from '../../chat-view.js'

const meta = (content: string): ChatRow => ({ type: 'user', isMeta: true, message: { content } })
const restart = '[Notice] All your subagents and background tasks have been stopped due to server restart. Check running work.'
const envelope = (sender: string, content: string) =>
  'SYSTEM_MESSAGE: The following is a <SYSTEM_MESSAGE> not actually sent by the user.\r\n<SYSTEM_MESSAGE>\r\n[Message] timestamp=2026 sender=' +
  sender + ' priority=MESSAGE_PRIORITY_LOW content=' + content + '\r\n</SYSTEM_MESSAGE>'

it.each([meta(envelope('system', restart)), { ...meta('<agent-message from="system">' + restart + '</agent-message>'),
  origin: { kind: 'peer', from: 'system' } }])('reads system deliveries without a phantom teammate', row => {
  const original = JSON.stringify(row)
  expect(feedKind(row)).toBe('system')
  expect(serviceLabel(row)).toBe('Background tasks were stopped when the server restarted')
  expect(JSON.stringify(row)).toBe(original)
})

it('keeps a real report and a quoted envelope separate', () => {
  expect(feedKind(meta(envelope('helper', 'Done')))).toBe('teammate')
  expect(feedKind({ type: 'user', message: { content: 'Explain ' + envelope('system', restart) } })).toBe('human')
  expect(serviceLabel(meta(envelope('system', '[Notice] All your background tasks have been stopped due to inactivity. Interrupted subagents are being resumed automatically.')))).toContain('resuming automatically')
})

it('does not turn setup into an empty chat turn', () => {
  const rows = [meta('CONFIG: settings'), meta('DIRECTORY_RULES: secret'), meta('<system-reminder>test</system-reminder>'),
    { type: 'attachment', attachment: { type: 'instructions' } }, { type: 'system', subtype: 'engine_switch', content: '→ Initial' }]
  expect(new RenderModels().get('fresh', rows, [], 0, 1).visibleMerged).toEqual([])
  expect(hiddenContext({ type: 'attachment', attachment: { type: 'hook_non_blocking_error' } })).toBe(false)
})

it.each([
  ['<update><id>secret</id>Cache cleared</update>', 'Cache cleared'],
  ['{"id":"secret","message":"Files indexed"}', 'Files indexed'],
  ['[Notice] sender=system priority=low content=Index ready', 'Index ready'],
  ['{"id":"secret","type":"new_service_event"}', 'New service event'],
  ['{"id":"secret"', 'System update'],
])('cleans unknown notices %s', (raw, expected) => expect(plainNotice(raw)).toBe(expected))

it('reads settings warnings, decisions and subagent outcomes without their transport data', () => {
  expect(serviceLabel({ type: 'system', subtype: 'configWarning', content: '{"message":"Rules were not applied"}' })).toBe('Rules were not applied')
  expect(serviceLabel({ type: 'system', subtype: 'deprecationNotice' })).toBe('A setting is being retired')
  expect(serviceLabel({ type: 'attachment', attachment: { type: 'hook_permission_decision', decision: 'deny' } })).toBe('A hook denied the action')
  const row = { type: 'user', message: { content: '<subagent_notification>{"agent_id":"abc","status":{"failed":"bad"}}</subagent_notification>' } }
  expect(feedKind(row)).toBe('system')
  expect(serviceLabel(row)).toBe('Subagent failed')
  expect(feedKind({ type: 'user', message: { content: row.message.content + ' What does this mean?' } })).toBe('human')
})
