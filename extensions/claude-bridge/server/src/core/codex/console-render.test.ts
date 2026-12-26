import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { withContextBlock, withLeadingContextBlock } from '../engine/context-block'
import { CodexConsoleRenderer, consoleBanner, plainText } from './console-render'

const at = Date.UTC(2026, 10, 12, 10, 0, 0)
const ev = (e: Record<string, unknown>) => ({ threadId: 't', at, ...e }) as AgentEvent

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')

describe('codex console renderer', () => {
  it('shows only the typed message when Bridge adds signed context before and after it', () => {
    const r = new CodexConsoleRenderer()
    const typed = 'Hello 🌍\n<bridge-context>example</bridge-context>'
    const text = withContextBlock(withLeadingContextBlock(typed, 'setup'), '<bridge-context>notice</bridge-context>')
    const user = (text: string) => strip(r.render(ev({ kind: 'message.user', text })))
    expect(user(text)).toBe(user(typed))
    expect(user(withContextBlock('', 'notice'))).toBe('')
    expect(user(text.replace('notice', 'edited'))).toContain('edited')
  })

  it('keeps tool labels distinct and avoids dumping the command when a description exists', () => {
    const r = new CodexConsoleRenderer()
    const tool = { source: 'mcp', name: 'Bash' }
    const input = { command: 'echo example', description: 'Check settings' }
    const out = strip(r.render(ev({ kind: 'tool.started', tool, input })))
    expect(out).toContain('→ Tool · Bash\r\n  Check settings')
    expect(out).not.toContain('echo example')
  })

  it('prints a banner with the thread and model', () => {
    const text = strip(consoleBanner({ threadId: 'th-1', model: 'gpt-6-luna', resumed: true }))
    expect(text).toContain('ChatGPT (codex) resumed thread th-1')
    expect(text).toContain('model gpt-6-luna')
    expect(text).not.toMatch(/[^\r]\n/)
  })

  it('streams a reply on one line and does not repeat it when the final text arrives', () => {
    const r = new CodexConsoleRenderer()
    const out = [
      r.render(ev({ kind: 'turn.started', turnId: 'u' })),
      r.render(ev({ kind: 'turn.requestAccepted', turnId: 'u', requestedEffort: 'xhigh' })),
      r.render(ev({ kind: 'message.user', id: 'm0', turnId: 'u', text: 'hi' })),
      r.render(ev({ kind: 'message.assistant.delta', id: 'm1', turnId: 'u', delta: 'Hel' })),
      r.render(ev({ kind: 'message.assistant.delta', id: 'm1', turnId: 'u', delta: 'lo\nworld' })),
      r.render(ev({ kind: 'message.assistant', id: 'm1', turnId: 'u', text: 'Hello\nworld' })),
      r.render(ev({ kind: 'turn.completed', turnId: 'u', status: 'completed', durationMs: 1500 })),
    ]
      .map(strip)
      .join('')
    expect(out).toBe(
      '10:00:00 ── turn started\r\n' +
        '10:00:00 turn/start accepted · requested effort xhigh\r\n' +
        '\r\n❯ You  10:00:00\r\n  hi\r\n' +
        '\r\n● ChatGPT  10:00:00\r\n  Hello\r\n  world\r\n' +
        '10:00:00 ── turn completed in 1.5 s\r\n',
    )
  })

  it('prints a reply that did not stream, tool calls with a short result, and errors', () => {
    const r = new CodexConsoleRenderer()
    const tool = { source: 'mcp', server: 'bridge', name: 'Read' }
    const out = [
      r.render(ev({ kind: 'message.assistant', id: 'm2', turnId: 'u', text: 'done' })),
      r.render(ev({ kind: 'tool.started', id: 'c1', turnId: 'u', tool, input: { file_path: '/a' } })),
      r.render(
        ev({
          kind: 'tool.completed',
          id: 'c1',
          turnId: 'u',
          tool,
          input: {},
          status: 'completed',
          output: [{ type: 'text', text: 'x'.repeat(1000) }],
        }),
      ),
      r.render(ev({ kind: 'turn.completed', turnId: 'u', status: 'failed', error: { message: 'HTTP 407' } })),
    ]
      .map(strip)
      .join('')
    expect(out).toContain('● ChatGPT  10:00:00\r\n  done\r\n')
    expect(out).toContain('→ Tool · bridge.Read\r\n  /a')
    expect(out).toContain('← Result · bridge.Read completed')
    expect(out).toContain('… (1000 chars)')
    expect(out).toContain('── turn failed: HTTP 407')
  })

  it('streams only public summaries, with separate paragraphs, complete headings and no length cutoff', () => {
    const r = new CodexConsoleRenderer()
    const base = { id: 'rs', turnId: 'u' }
    const deltas = ['*', '*Checking', ' settings*', '*', '\n\n', 'Keep x ** y and a literal *']
    const first = deltas.join('')
    const last = 'Second paragraph ' + 'x'.repeat(240)
    const raw = [
      r.render(ev({ ...base, kind: 'reasoning.delta', channel: 'content', index: 0, delta: 'private' })),
      ...deltas.map((delta) => r.render(ev({ ...base, kind: 'reasoning.delta', channel: 'summary', index: 0, delta }))),
      r.render(ev({ ...base, kind: 'reasoning', summary: [first + '.', last], content: ['private'] })),
      r.render(ev({ ...base, kind: 'message.assistant', text: 'Answer' })),
    ].join('')
    const out = strip(raw)
    expect(raw).toContain('\x1b[1mChecking settings\x1b[0m')
    expect(out.match(/Checking settings/g)).toHaveLength(1)
    expect(out).toContain('Keep x ** y and a literal *.')
    expect(out).toContain('\r\n  ' + last)
    expect(out).toContain('● ChatGPT')
    expect(out).not.toContain('private')
    expect(out).not.toMatch(/[^\r]\n/)
  })

  it('closes a live block around asynchronous notices and preserves a final-only answer suffix', () => {
    const r = new CodexConsoleRenderer()
    const base = { turnId: 'turn', id: 'a' }
    const text = strip(
      r.render(ev({ ...base, kind: 'message.assistant.delta', delta: 'first' })) +
        r.notice('warning', 'still running', at) +
        r.render(ev({ ...base, kind: 'message.assistant', text: 'first final' })),
    )
    expect(text).toContain('first\r\n10:00:00 Bridge · warning')
    expect(text.match(/first/g)).toHaveLength(1)
    expect(text).toContain(' final\r\n')
  })

  it('never passes terminal control sequences from the engine through', () => {
    expect(plainText('a\x1b]0;evil\x07b\x1b[2Jc\r\nd\te')).toBe('a]0;evilb[2Jc\nd\te')
    const r = new CodexConsoleRenderer()
    const out = r.render(ev({ kind: 'message.assistant', id: 'm', turnId: 'u', text: '\x1b]0;title\x07hi' }))
    expect(out).not.toContain('\x07')
    expect(out).not.toContain('\x1b]')
  })
})
