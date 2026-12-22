import { stripVTControlCharacters } from 'node:util'
import { shellCommand, type EngineTerminalLaunch } from './admin-driver'

// Observe the native account command already running for the administrator.
// Never start another CLI, inspect credentials, or parse arbitrary interactive output.
export function agyAccountCommand(command: string, action: 'login' | 'logout' | 'status') {
  const launch = shellCommand(command)
  return async (): Promise<EngineTerminalLaunch> => {
    const { observeAntigravitySignIn } = await import('../pty/antigravity-home')
    let tail = ''
    return {
      ...(await launch()),
      observe: {
        output(data) {
          if (action === 'status') tail = (tail + data).slice(-2048)
        },
        exit(code) {
          const answer = stripVTControlCharacters(tail).trim().split(/\r?\n/).at(-1) ?? ''
          tail = ''
          if (action !== 'status') {
            if (code === 0) observeAntigravitySignIn(action === 'login', 'admin')
          } else if (code === 0 && /^Signed in as \S.+/i.test(answer)) {
            observeAntigravitySignIn(true, 'admin')
          } else if (code === 1 && /^Error: not signed in(?:;|$)/i.test(answer)) {
            observeAntigravitySignIn(false, 'admin')
          }
        },
      },
    }
  }
}
