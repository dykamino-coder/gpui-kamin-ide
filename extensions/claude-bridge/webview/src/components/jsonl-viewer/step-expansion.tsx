import { createContext } from 'preact'
import { computed } from '@preact/signals'
import { useContext, useMemo, useState } from 'preact/hooks'
import { rememberStepChoice, stepChoiceKey, turnStepsOpen } from '../../signals/turn-steps'
import { ThinkingBlock } from './ThinkingBlock'

/** Row keys survive new folds, replay and virtualization. Expanding a step
 * reveals its nested content; an individual click remains the reader's choice. */
export const StepExpansion = createContext<string | null>(null)

export function useStepExpansion(part: string, fallback = false): [boolean, (open: boolean) => void] {
  const scope = useContext(StepExpansion)
  const [local, setLocal] = useState<{ open: boolean }>()
  const key = scope === null ? null : stepChoiceKey(scope, part)
  const choice = useMemo(() => computed(() => key === null ? undefined : turnStepsOpen.value.get(key)), [key])
  const open = key === null ? local?.open ?? fallback : choice.value ?? true
  return [open, (value) => {
    if (value === open) return
    if (key !== null) rememberStepChoice(key, value)
    else setLocal({ open: value })
  }]
}

export function StepThinkingBlock(props: Parameters<typeof ThinkingBlock>[0] & { blockKey: number }) {
  const scope = useContext(StepExpansion)
  const [expanded, onToggle] = useStepExpansion(`thinking-${props.blockKey}`)
  return <ThinkingBlock {...props} stepExpansion={scope === null ? undefined : { expanded, onToggle }} />
}
