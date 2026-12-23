// What the lifecycle journal records. Anything not listed here never enters the file.
export const EVENTS = new Set([
  'server_start',
  'server_shutdown',
  'db_requests_dedupe',
  'session_create',
  'session_detach',
  'session_reattach',
  'session_destroy',
  'session_finalize',
  'pty_exit',
  'resume_reuse',
  'resume_wait',
  // INC-2026-0070: what the client asked for and which identity it received.
  'session_request',
  // How a request ended when it did not start or reuse a session (or did).
  'session_request_end',
  'conversation_id',
  // INC-2026-0072: a session read another conversation of its project.
  'project_session_access',
  // Idle hibernation: the CLI process stops, the chat stays; a message wakes it.
  'session_hibernate',
  'session_wake',
  // An engine switch: how the joining engine got the conversation; and the
  // background sync of the conversation's other engines (continuation.ts).
  'engine_continue',
  'native_sync',
  // A CLI slash command Bridge typed on its own, with its cause (no argument).
  'bridge_command',
  // The Claude CLI's delivery connection (pty/cli-mod-link.ts): silent past its
  // lease, answering again, never connected after the start, not loaded at all,
  // and a message whose delivery the CLI did not confirm.
  'cli_mod_lost',
  'cli_mod_back',
  'cli_mod_not_connected',
  'cli_mod_not_loaded',
  'cli_mod_unconfirmed',
])

const MOD_SKIPS = new Set(['version', 'probe', 'transport'])
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/

/** The checked fields of the cli_mod_* events. */
export function cliModFields(fields: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  const take = (name: string, valid: (value: string) => boolean) => {
    const value = fields[name]
    if (typeof value === 'string' && valid(value)) out[name] = value
  }
  take('cliState', (value) => /^[A-Za-z]$/.test(value))
  take('modSkip', (value) => MOD_SKIPS.has(value))
  take('cliVersion', (value) => VERSION.test(value))
  take('requiredVersion', (value) => VERSION.test(value))
  return out
}
