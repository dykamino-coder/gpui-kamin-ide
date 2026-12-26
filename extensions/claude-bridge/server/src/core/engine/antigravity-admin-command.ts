import { agySignInAnswer } from '../pty/antigravity-sign-in-link'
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
          const answer = agySignInAnswer(tail)
          tail = ''
          if (action !== 'status') {
            if (code === 0) observeAntigravitySignIn(action === 'login', 'admin')
          } else if (code === 0 && answer === true) {
            observeAntigravitySignIn(true, 'admin')
          } else if (code === 1 && answer === false) {
            observeAntigravitySignIn(false, 'admin')
          }
        },
      },
    }
  }
}
