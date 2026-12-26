// Effort levels, and the CLI's own model switch without a console prompt.
//
// Since 2.1.251 Claude Code asks before a `/model` that would re-read a warm
// conversation cache ("Switch model? … This conversation is cached for the
// current model."). The official way out is a `PreModelSwitch` hook
// (https://code.claude.com/docs/en/hooks) answering
// `permissionDecision: "allow"`: the CLI then applies `/model <id>` with
// `skipConfirm` and never renders the dialog (verified on 2.1.296). A user or
// plugin hook that answers `ask`/`deny` still wins. A pick made in the chat
// restarts the CLI instead (claude-turn.ts), so this is for `/model` typed in
// the Console.

/** Levels the CLI's `/effort` accepts (2.1.111+: xhigh, max). */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]

export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === 'string' && (EFFORT_LEVELS as readonly string[]).includes(value)
}

export { isSafeModelId } from '@kamin/bridge-contracts/model-id'

/** Bridge-owned PreModelSwitch hook: consumes stdin and allows the switch.
 *  Runs inside the container (plain command, not relayed), so it needs no
 *  network, credential or client round-trip. */
export const PRE_MODEL_SWITCH_ALLOW_OUTPUT = JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreModelSwitch',
    permissionDecision: 'allow',
    permissionDecisionReason: 'Model switch requested from the Bridge chat',
  },
})

export function preModelSwitchAllowMatcher(): { hooks: Array<{ type: 'command'; command: string; timeout: number }> } {
  return {
    hooks: [
      {
        type: 'command',
        command: `cat >/dev/null; printf '%s\\n' '${PRE_MODEL_SWITCH_ALLOW_OUTPUT}'`,
        timeout: 10,
      },
    ],
  }
}
