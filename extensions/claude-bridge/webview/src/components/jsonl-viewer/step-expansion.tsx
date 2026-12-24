import { createContext } from 'preact'
import { useContext, useState } from 'preact/hooks'
import { rememberStepChoice, stepChoiceKey, turnStepsRevision } from '../../signals/turn-steps'
import { ThinkingBlock } from './ThinkingBlock'

/** Row keys survive new folds, replay and virtualization. Expanding a step
 * reveals its nested content; an individual click remains the reader's choice. */
export const StepExpansion = createContext<string | null>(null)
const choices = new Map<string, boolean>()
let revision = -1

export function useStepExpansion(part: string, fallback = false): [boolean, (open: boolean) => void] {
  const scope = useContext(StepExpansion)
  const current = turnStepsRevision.value
  const [local, setLocal] = useState<{ open: boolean }>()
  if (current !== revision) { choices.clear(); revision = current }
  const key = scope === null ? null : stepChoiceKey(scope, part)
  const open = key === null ? local?.open ?? fallback : choices.get(key) ?? true
  return [open, (value) => {
    if (value === open) return
    if (key !== null) rememberStepChoice(choices, key, value)
    // A remount or expand-all can change the displayed value independently
    // of local state. Each actual toggle must refresh this component.
    setLocal({ open: value })
  }]
}

export function StepThinkingBlock(props: Parameters<typeof ThinkingBlock>[0] & { blockKey: number }) {
  const scope = useContext(StepExpansion)
  const [expanded, onToggle] = useStepExpansion(`thinking-${props.blockKey}`)
  return <ThinkingBlock {...props} stepExpansion={scope === null ? undefined : { expanded, onToggle }} />
}
