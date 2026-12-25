// Command line for the headless example:
//   tsx examples/run-headless.ts <server url> <token> <project dir> [engine]
// The token is read from the arguments only and is never printed.
import { runHeadless } from './headless.js'

declare const process: { argv: string[]; exitCode?: number }

const [serverUrl, token, cwd, engine] = process.argv.slice(2)
if (!serverUrl || !token || !cwd) {
  console.error('usage: run-headless.ts <server url> <token> <project dir> [engine]')
  process.exitCode = 2
} else {
  runHeadless({ serverUrl, token, cwd, engine, messages: ['Hello from a script', 'And once more after a reconnect'] }).then(
    (run) => console.log(JSON.stringify(run, null, 2)),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    },
  )
}
