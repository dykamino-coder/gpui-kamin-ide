import type { SessionConfig } from '../types/pty'
import { sessionInstructions } from './session-instructions'

export function developerInstructions(config: SessionConfig): string {
  // Same session context every engine receives; a resumed thread that was not
  // given the synced files gets them with its next turn.
  return sessionInstructions(config, 'codex', [
    'Bridge MCP tools access the user workspace on a remote client host. ' +
      'The Bridge tool gateway enforces the selected workspace permission policy and presents any required approval card. ' +
      'The app-server filesystem and its local writable roots do not describe the remote client filesystem. ' +
      'Use Bridge tools for workspace operations; native execution tools are disabled.',
  ])
}
