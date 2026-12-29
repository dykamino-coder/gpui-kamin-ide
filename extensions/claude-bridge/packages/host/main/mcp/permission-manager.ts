import { clientTool, type ToolCategory } from '@kamin/bridge-contracts/client-tools'

export type PermissionDecision = 'allow' | 'deny' | 'ask'

export type { ToolCategory } from '@kamin/bridge-contracts/client-tools'

// Native tools can also appear in legacy permission messages.
const NATIVE_CATEGORIES: Record<string, ToolCategory> = {
  Agent: 'agent',
  TaskCreate: 'task',
  TaskGet: 'task',
  TaskUpdate: 'task',
  TaskList: 'task',
  TaskOutput: 'task',
  TaskStop: 'task',

  // Teams (auto-allow)
  TeamCreate: 'team',
  TeamDelete: 'team',
  SendMessage: 'team',

  Skill: 'ui',
}

/**
 * Default decisions by category.
 * - read-only: auto-allow (no risk of side-effects)
 * - network: auto-allow (read-only web fetch)
 * - write: ask by default (modifies files)
 * - git: ask by default (modifies repository)
 * - shell: always ask (arbitrary command execution)
 */
const CATEGORY_DEFAULTS: Record<ToolCategory, PermissionDecision> = {
  'read-only': 'allow',
  'network': 'allow',
  'write': 'ask',
  'git': 'ask',
  'shell': 'ask',
  'lsp': 'ask',
  'preview': 'ask',
  'notification': 'ask',
  'todo': 'ask',
  'agent': 'allow',
  'task': 'allow',
  'team': 'allow',
  'ui': 'allow',
  'extension': 'allow', // it asks itself
}

export class PermissionManager {
  /** What the person allowed or denied in this chat. */
  private sessionRules = new Map<string, 'allow' | 'deny'>()

  /**
   * Get the category for a tool.
   */
  getToolCategory(toolName: string): ToolCategory {
    return clientTool(toolName)?.category ??
      (Object.hasOwn(NATIVE_CATEGORIES, toolName) ? NATIVE_CATEGORIES[toolName]! : 'shell')
  }

  /**
   * Check if a tool invocation should be allowed, denied, or requires user approval.
   *
   * A decision of this chat comes first, then the default of the category.
   */
  checkPermission(toolName: string, _input: Record<string, unknown>, acceptFileEdits = false): PermissionDecision {
    const sessionDecision = this.sessionRules.get(toolName)
    if (sessionDecision) return sessionDecision
    const category = this.getToolCategory(toolName)
    return acceptFileEdits && category === 'write' ? 'allow' : CATEGORY_DEFAULTS[category]
  }

  /**
   * Set a decision for this chat. It ends with the chat's tab.
   */
  setSessionPermission(toolName: string, decision: 'allow' | 'deny'): void {
    this.sessionRules.set(toolName, decision)
  }
}
