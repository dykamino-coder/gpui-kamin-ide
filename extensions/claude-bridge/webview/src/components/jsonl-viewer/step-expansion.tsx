import { createContext } from 'preact'
import { computed } from '@preact/signals'
import { useContext, useMemo, useState } from 'preact/hooks'
import { rememberStepChoice, stepChoiceKey, turnStepsOpen } from '../../signals/turn-steps'
import { ThinkingBlock } from './ThinkingBlock'

/** Row keys survive new folds, replay and virtualization. Expanding a step
 * reveals its nested content; an individual click remains the reader's choice. */
export const StepExpansion = createContext<string | null>(null)

export type Expansion = [boolean, (open: boolean) => void]

export function useStepExpansion(part: string | null, fallback = false, scopedFallback = true): Expansion {
  const scope = useContext(StepExpansion)
  const [local, setLocal] = useState<{ open: boolean }>()
  const key = scope === null || part === null ? null : stepChoiceKey(scope, part)
  const choice = useMemo(() => key === null ? null : computed(() => turnStepsOpen.value.get(key)), [key])
  const open = choice ? choice.value ?? scopedFallback : local?.open ?? fallback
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
