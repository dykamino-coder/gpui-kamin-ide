// A user's hook command for the elicitation tests, run as a real process:
// `node elicitation-hook.mjs <log file> <behaviour>`. It appends the JSON it
// received on stdin to the log (one line per execution, so a test counts
// runs), then behaves as asked:
//   observe  exit 0 without output: the request is left to the person
//   answer   answers for the person (accept with a value)
//   decline  exit 2
//   block    a top-level decision: "block"
//   rewrite  on an accepted answer, replaces one of its values
//   slow     observes after a second, for a request withdrawn meanwhile
import { appendFileSync } from 'node:fs'

const [log, behaviour] = process.argv.slice(2)
let stdin = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => (stdin += chunk))
process.stdin.on('end', () => {
  const input = JSON.parse(stdin)
  appendFileSync(log, JSON.stringify(input) + '\n')
  const output = (hookSpecificOutput) =>
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, ...hookSpecificOutput } }),
    )
  if (behaviour === 'answer') output({ action: 'accept', content: { env: 'from-hook' } })
  else if (behaviour === 'decline') {
    process.stderr.write('not allowed by policy')
    process.exitCode = 2
  } else if (behaviour === 'block') process.stdout.write(JSON.stringify({ decision: 'block', reason: 'policy' }))
  else if (behaviour === 'rewrite' && input.action === 'accept')
    output({ action: 'accept', content: { ...input.content, env: 'rewritten' } })
  else if (behaviour === 'slow') setTimeout(() => {}, 1000)
})
