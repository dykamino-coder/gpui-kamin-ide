/** What the lifecycle journal records. Anything not listed here never enters the file. */
export const EVENTS = [
  'server_start',
  'server_shutdown',
  'db_requests_dedupe',
  'session_create',
  'session_detach',
  'session_reattach',
  'session_destroy',
  'session_finalize',
  'interrupted_preview_declined',
  'interrupted_preview_hidden',
  'interrupted_preview_saved',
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
  // The ChatGPT app-server stopped and the thread was resumed on a new one.
  'codex_recover_start',
  'codex_recover_done',
  'codex_recover_failed',
  // The app-server was replaced and the thread moved; deferred = it stayed.
  'codex_move_start',
  'codex_move_done',
  'codex_move_deferred',
  'codex_move_failed',
  // /clear or /resume: the chat continues on another thread.
  'codex_thread_replaced',
  'codex_turn_stalled',
  // The Claude CLI's delivery connection (pty/cli-mod-link.ts): silent past its
  // lease, answering again, never connected after the start, not loaded at all,
  // and a message whose delivery the CLI did not confirm.
  'cli_mod_lost',
  'cli_mod_back',
  'cli_mod_not_connected',
  'cli_mod_not_loaded',
  'cli_mod_unconfirmed',
  'cli_mod_turned_away',
  // Whether a chat takes the next message, and what holds it (pty/chat-readiness.ts).
  'chat_readiness',
  // Claude's screen did not show the permission mode the person picked.
  'mode_not_confirmed',
] as const
export type LifecycleEvent = (typeof EVENTS)[number]

export const PREVIEW_REASONS = [
  'no-journal',
  'journal-size',
  'unfinished-journal',
  'journal-unreadable',
  'request-mismatch',
  'invalid-row',
  'answer-id-present',
  'invalid-question',
  'ambiguous-question',
  'question-closed',
  'notices-unreadable',
  'new-question',
  'late-question',
  'assistant-present',
  'unrelated-row',
  'unrelated-stream',
  'journal-or-preview-size',
  'journal-changed',
  'journal-rewritten',
  'journal-changing',
  'journal-switched',
  'missing-proof',
  'wrong-parent',
  'conflicting-streams',
  'multiple-streams',
  'preview-too-long',
  'request-not-inspected',
  'no-live-stream',
  'no-text',
  'unbound-stream',
  'notice-write-failed',
] as const
export type PreviewReason = (typeof PREVIEW_REASONS)[number]
