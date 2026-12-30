import { words } from './plain.js'

// Bridge serializes the same hook outcomes for all engines. Interpret the
// enclosing sentence only. Stderr may contain a command, JSON or another log.
export function hookWarning(text: string): string | undefined {
  const match = /^Hook (\w+) \(([^)\r\n]+)\) (.*)$/s.exec(text)
  if (!match) return
  const [, event = '', origin = '', result = ''] = match
  const plugin = /^plugin ([\w.-]{1,50})(?:@.*)?$/.exec(origin)?.[1]
  const owner = plugin ? 'The ' + plugin + ' plugin’s' : origin === 'project' ? 'The project’s'
    : origin === 'user' ? 'Your' : 'A'
  const name = event === 'SessionStart' ? 'startup' : event === 'PreToolUse' ? 'pre-tool'
    : event.startsWith('PostToolUse') ? 'post-tool' : words(event).toLowerCase()
  const hook = owner + (name ? ' ' + name : '') + ' hook'
  const outcome = result.split(':', 1)[0]!
  if (outcome.startsWith('stopped this message before the model was called'))
    return hook + ' stopped this message. It will be read with your next message.'
  if (outcome.startsWith('gave no execution receipt'))
    return 'The chat could not confirm whether ' + hook.replace(/^(The|Your|A) /, s => s.toLowerCase()) + ' ran. Check the hook log before retrying.'
  if (result.includes('A startup file or dependency was not found'))
    return hook + ' could not find a file it needs. Check the hook log.'
  const ms = /^failed \(timeout\): exit 124 Hook timeout after (\d{1,9})ms\.?$/.exec(result)?.[1]
  const seconds = ms ? Number(ms) / 1000 : 0
  const duration = seconds ? ' after ' + seconds + (seconds === 1 ? ' second' : ' seconds') : ''
  const cause = /timed out|failed \(timeout\)/.test(outcome) ? ' timed out' + duration
    : /not connected/.test(outcome) ? ' lost its connection' : ' failed'
  const failure = hook + cause + '. '
  if (result.endsWith('the tool was not run, because this hook must check it.'))
    return failure + 'The tool did not run. Check the hook before retrying.'
  if (result.endsWith('the tool ran, but its result was withheld from the model, because this hook must check it.'))
    return failure + 'The tool ran, but the model did not receive the result. Check before retrying.'
  if (result.endsWith('the tool call went on without this check.')) return failure + 'The tool ran without this check.'
  if (result.endsWith('the tool result went on without this check.')) return failure + 'The result was shared without this check.'
  if (event === 'SessionStart' || result.endsWith('the chat went on without it.'))
    return failure + 'You can keep chatting without it.'
  return failure + 'Check the hook log for details.'
}
