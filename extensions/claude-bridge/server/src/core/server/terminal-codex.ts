/** Fixed argv only: account writes belong to the shared app-server API. */
export function codexTerminalArgs(command: string): string[] {
  switch (command) {
    case 'interactive':
    case 'usage':
      // Bridge owns this PTY; no background codex daemon may outlive it.
      return ['--no-daemon']
    case 'resume':
      // codex 0.170.0 `resume --last` picks the newest thread whose cwd is the
      // console's (tui/src/lib.rs latest_session_cwd_filter); the console runs in
      // the home directory and Bridge chats' threads in their session
      // directories, so it never takes a running chat's thread.
      return ['--no-daemon', 'resume', '--last']
    case 'status':
      return ['login', 'status']
    default:
      throw new Error('Unknown Codex terminal command')
  }
}
