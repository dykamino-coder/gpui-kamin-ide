import { isHookEvent, type HookEvent } from '@kamin/bridge-contracts/hook-events'
import { formatReviewText } from './hook-approval-display'

const EVENT_HINTS: Record<HookEvent, string> = {
  SessionStart: 'when a session starts',
  SessionEnd: 'when a session ends',
  Stop: 'when a reply ends',
  SubagentStop: 'when a subagent finishes',
  UserPromptSubmit: 'when you send a message',
  PreToolUse: 'before a tool runs',
  PostToolUse: 'after a tool runs',
  Notification: 'on a notification',
  PreCompact: 'before the conversation is compacted',
  PostCompact: 'after the conversation is compacted',
  PostToolUseFailure: 'when a tool fails',
  PostToolBatch: 'after a group of tools runs',
  UserPromptExpansion: 'when a prompt is expanded',
  StopFailure: 'when a reply ends in an error',
  SubagentStart: 'when a subagent starts',
  PermissionRequest: 'when an agent asks for permission',
  PermissionDenied: 'when permission is denied',
  MessageDisplay: 'when a message is displayed',
  Elicitation: 'when a server asks for input',
  ElicitationResult: 'when a server receives an answer',
  TaskCreated: 'when a task is created',
  TaskCompleted: 'when a task is completed',
  TeammateIdle: 'when a teammate becomes idle',
  Setup: 'during setup',
  DirectoryAdded: 'when a folder is added',
  InstructionsLoaded: 'when instructions are loaded',
  ConfigChange: 'when settings change',
  CwdChanged: 'when the working folder changes',
  FileChanged: 'when a file changes',
  WorktreeCreate: 'when a worktree is created',
  WorktreeRemove: 'when a worktree is removed',
  BridgeReconnect: 'when KBridge reconnects',
  MicAudioDetected: 'when the microphone picks up sound',
  ConnectorStatusChanged: 'when a connector changes status',
  AutoUpdateAvailable: 'when an update is available',
  PluginInstalled: 'when a plugin is installed',
  PluginUninstalled: 'when a plugin is removed',
  MarketplaceUpdated: 'when a marketplace is updated',
}

/** Plain-language moment a hook event fires at; empty for unknown events. */
export function eventHint(event: string): string {
  return isHookEvent(event) ? EVENT_HINTS[event] : ''
}

export function hookCondition(event: string, matcher: string): string {
  if (event === 'PreToolUse' || event === 'PostToolUse') {
    const when = event === 'PreToolUse' ? 'Before' : 'After'
    if (matcher === 'Edit|Write' || matcher === 'Write|Edit') return `${when} editing or writing a file`
    if (matcher === 'Write') return `${when} writing a file`
    if (matcher === 'Edit') return `${when} editing a file`
    if (matcher === 'Bash') return `${when} running a Bash command`
    if (matcher === 'Read') return `${when} reading a file`
  }
  const hint = eventHint(event)
  const name = hint ? hint.charAt(0).toUpperCase() + hint.slice(1) : formatReviewText(event)
  return matcher ? `${name} · ${matcher}` : name
}
