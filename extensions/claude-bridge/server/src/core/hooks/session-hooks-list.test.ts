import { afterEach, expect, it } from 'vitest'
import { clearSession, registerSessionHooks } from './registry'
import { describeSessionHooks } from './session-hooks-list'

afterEach(() => clearSession('hooks-list'))

it("lists the engine's registered hooks by event, with matcher, command and source", () => {
  const registered = registerSessionHooks(
    'hooks-list',
    {
      Stop: [{ hooks: [{ type: 'command', command: 'notify-done' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard-bash' }] }],
    },
    { kind: 'user', client: true },
  )
  const [first, second] = [...registered.values()]
  first!.codexToolHook = true
  second!.codexToolHook = true
  expect(describeSessionHooks('hooks-list', (hook) => hook.codexToolHook === true)).toBe(
    [
      'Hooks of this chat (edit them in Customize → Hooks):',
      '• PreToolUse [Bash]: guard-bash (user)',
      '• Stop: notify-done (user)',
    ].join('\n'),
  )
  // Another engine's registrations under the same session are not this chat's.
  expect(describeSessionHooks('hooks-list', () => false)).toContain('No hooks are configured')
})
