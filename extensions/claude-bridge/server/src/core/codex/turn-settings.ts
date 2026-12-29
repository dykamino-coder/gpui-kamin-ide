import type { ChatPermissionPolicy } from '@kamin/bridge-contracts/permission-policy'
import type { CollaborationMode } from './collaboration-modes'
import type { ThreadStartResponse } from './protocol'
import type { CodexSessionOptions } from './session-options'
import { codexWorkspacePermissions } from './workspace-permissions'

/** Reasoning summary requested on every turn: what the chat shows as thinking.
 *  The bundled catalog defaults every model to `none`, and the app-server then
 *  never streams one (the CLI only shows it when its config asks). */
export const CODEX_REASONING_SUMMARY = 'auto' as const

/** What a thread and each of its turns run with: model, effort, mode, permissions. */
export class TurnSettings {
  /** Model of the thread, or the one picked for the next turn. */
  model: string | null = null
  /** Reasoning effort of the next and later turns. */
  effort: string | undefined
  /** The host's current policy, for the next and later turns. */
  permission: ChatPermissionPolicy | undefined
  private pickedModel: string | undefined
  private mode: CollaborationMode | undefined

  constructor(private readonly options: CodexSessionOptions) {
    this.effort = options.effort
    this.permission = options.workspacePermission
    const { collaborationMode: mode } = options
    this.mode = mode === 'default' && !this.offers(mode) ? undefined : mode
  }

  private offers(mode: CollaborationMode): boolean {
    return !!this.options.availableModes?.includes(mode)
  }

  /** For thread/start and thread/resume. */
  forThread() {
    const o = this.options
    const policy = this.permission && codexWorkspacePermissions(this.permission)
    return {
      model: o.model ?? null,
      cwd: o.cwd,
      approvalPolicy: policy ? policy.approvalPolicy : (o.approvalPolicy ?? 'never'),
      sandbox: policy ? policy.sandbox : (o.sandbox ?? 'read-only'),
      ...(o.threadConfig ? { config: o.threadConfig } : {}),
      ...(o.developerInstructions ? { developerInstructions: o.developerInstructions } : {}),
    }
  }

  /** What codex opened the thread with. No chosen effort: the thread runs on the
   *  one its config resolves (a user's config may set it below the model's
   *  default), and every turn then names it, so that all show the same. */
  opened(response: ThreadStartResponse): void {
    this.model = response.model ?? response.thread.model ?? null
    if (!this.effort && response.reasoningEffort) this.effort = response.reasoningEffort
  }

  /** For turn/start; `taken` is called once codex took them. */
  forTurn() {
    const { effort, mode, model, pickedModel } = this
    if (mode && (!model || !this.offers(mode)))
      throw new Error('The selected Codex collaboration mode is unavailable for this thread.')
    // /plan can start a turn before the client hears the mode change.
    const permission = mode === 'plan' ? 'readOnly' : this.permission
    const policy = permission && codexWorkspacePermissions(permission)
    return {
      effort,
      model,
      params: {
        ...(policy ? { approvalPolicy: policy.approvalPolicy, sandboxPolicy: policy.sandboxPolicy } : {}),
        ...(pickedModel ? { model: pickedModel } : {}),
        ...(effort ? { effort } : {}),
        summary: CODEX_REASONING_SUMMARY,
        // Null instructions select the app-server's own versioned mode prompt.
        // Use this chat's model and effort; the Plan preset otherwise suggests Medium.
        ...(mode
          ? {
              collaborationMode: {
                mode,
                settings: { model, reasoning_effort: effort ?? null, developer_instructions: null },
              },
            }
          : {}),
      },
      // A model picked while the request was under way goes with the next turn.
      taken: () => {
        if (this.pickedModel === pickedModel) this.pickedModel = undefined
      },
    }
  }

  /** turn/start.model applies to that turn and all later ones; codex inserts the switch itself. */
  pickModel(model: string): void {
    this.pickedModel = model
    this.model = model
  }

  get collaboration() {
    return { selected: this.mode ?? 'default', available: this.options.availableModes ?? [] }
  }

  chooseMode(mode: CollaborationMode): boolean {
    if (mode === 'default' && !this.offers(mode)) {
      this.mode = undefined
      return true
    }
    if (!this.model || !this.offers(mode)) return false
    this.mode = mode
    return true
  }
}
