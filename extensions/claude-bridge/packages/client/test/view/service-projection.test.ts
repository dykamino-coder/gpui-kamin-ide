//! Одинаковые решения для старых и новых форм записи без изменения оригинала.
import { expect, it } from 'vitest'
import { displayRows, feedKind, hiddenContext, isTurnSteps, serviceLabel, plainNotice, RenderModels, type ChatRow } from '../../chat-view.js'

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

it.each([['deny', 'Action denied'], [undefined, 'Permission request answered']] as const)(
  'reports %s without guessing who answered the permission card', (decision, expected) => {
    for (const toolName of ['Bash', 'ExitPlanMode']) {
      const attachment = { type: 'hook_permission_decision', toolName, decision }
      expect(serviceLabel({ type: 'attachment', attachment })).toBe(expected)
      expect(hiddenContext({ type: 'attachment', attachment })).toBe(false)
    }
  },
)

it('does not tell that an action was allowed when the person has denied it on the card', () => {
  // The hook lets the call go on to the card, and the refusal comes after that.
  expect(hiddenContext({ type: 'attachment', attachment: { type: 'hook_permission_decision', decision: 'allow', hookEvent: 'PermissionRequest' } })).toBe(true)
})

it('reads settings warnings, decisions and subagent outcomes without their transport data', () => {
  expect(serviceLabel({ type: 'system', subtype: 'configWarning', content: '{"message":"Rules were not applied"}' })).toBe('Rules were not applied')
  expect(serviceLabel({ type: 'system', subtype: 'deprecationNotice' })).toBe('A setting is being retired')
  expect(serviceLabel({ type: 'attachment', attachment: { type: 'hook_blocking_error' } })).toBe('A hook blocked the action')
  const row = { type: 'user', message: { content: '<subagent_notification>{"agent_id":"abc","status":{"failed":"bad"}}</subagent_notification>' } }
  expect(feedKind(row)).toBe('system')
  expect(serviceLabel(row)).toBe('Subagent failed')
  expect(feedKind({ type: 'user', message: { content: row.message.content + ' What does this mean?' } })).toBe('human')
})

it('distinguishes an omitted history range from compaction and a retry from an answer', () => {
  const history = '[Bridge history boundary: 8 messages loaded verbatim; 3 earlier messages remain in conversation example-id.]'
  expect(serviceLabel(meta(history))).toBe('Some earlier messages were left out of the model’s context')
  expect(serviceLabel({ type: 'system', subtype: 'history_boundary', content: history })).toBe(serviceLabel(meta(history)))
  expect(serviceLabel({ type: 'system', subtype: 'api_error', retryAttempt: 2, maxRetries: 4 })).toBe('Request failed. Retrying (2 of 4)')
  const notice = { type: 'assistant', message: { model: '<synthetic>', content: '{"message":"Connection restored"}' } }
  expect(feedKind(notice)).toBe('system')
  expect(serviceLabel(notice)).toBe('Connection restored')
  expect(feedKind({ ...notice, message: { ...notice.message, model: 'answer' } })).toBe('assistant')
})

it('keeps the count of tokens the CLI tells the model after each call out of the feed', () => {
  // It came between a finished call and the answer below it, and pushed that down.
  expect(hiddenContext({ type: 'attachment', attachment: { type: 'total_tokens_reminder', text: '<total_tokens>14982544 tokens left</total_tokens>' } })).toBe(true)
})
it('counts only the system events that an opened fold can show', () => {
  const rows = [
    { type: 'user', uuid: 'q', message: { role: 'user', content: 'question' } },
    { type: 'assistant', uuid: 'a', message: { role: 'assistant', id: 'm', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } },
    ...['api-request', 'mode', 'last-prompt', 'a-new-kind-of-telemetry'].map((type) => ({ type })),
    { type: 'user', uuid: 'r', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } },
    { type: 'attachment', uuid: 'n', attachment: { type: 'total_tokens_reminder', text: '<total_tokens>9 tokens left</total_tokens>' } },
    { type: 'attachment', uuid: 'd', attachment: { type: 'thinking_drop', model: 'm', thinkingBlocksSent: 1 } },
    { type: 'attachment', uuid: 'h', attachment: { type: 'hook_cancelled' } },
  ] as ChatRow[]
  const model = new RenderModels().get('count', rows, [{ from: 0, to: rows.length }], 0, 1)
  const fold = displayRows(model, rows, undefined, true, {}).rows.find(isTurnSteps)
  expect(fold?._turnSteps).toMatchObject({ tools: 1, serviceEvents: 1, noticesOnly: false })
})
it('keeps an actionable app notice and hides the empty envelope', () => {
  const attachment = { type: 'claude_app_notice' }
  expect(hiddenContext({ type: 'attachment', attachment })).toBe(true)
  const row = { type: 'attachment', attachment: { ...attachment, message: 'Reconnect the tool' } }
  expect(hiddenContext(row)).toBe(false)
  expect(serviceLabel(row)).toBe('Reconnect the tool')
})
