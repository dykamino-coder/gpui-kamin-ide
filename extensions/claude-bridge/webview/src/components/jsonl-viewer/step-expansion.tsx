import { createContext } from 'preact'
import { useContext, useState } from 'preact/hooks'
import { turnStepsRevision } from '../../signals/turn-steps'
import { ThinkingBlock } from './ThinkingBlock'

/** Row keys survive new folds, replay and virtualization. Expanding a step
 * reveals its nested content; an individual click remains the reader's choice. */
export const StepExpansion = createContext<string | null>(null)
const choices = new Map<string, boolean>()
let revision = -1

export function useStepExpansion(part: string, fallback = false): [boolean, (open: boolean) => void] {
  const scope = useContext(StepExpansion)
  const current = turnStepsRevision.value
  const [local, setLocal] = useState(fallback)
  if (current !== revision) { choices.clear(); revision = current }
  const key = scope === null ? null : `${scope}:${part}`
  const open = key === null ? local : choices.get(key) ?? true
  return [open, (value) => {
    if (key !== null) {
      choices.set(key, value)
      if (choices.size > 5000) choices.delete(choices.keys().next().value!)
    }
    setLocal(value)
  }]
}

export function StepThinkingBlock(props: Parameters<typeof ThinkingBlock>[0] & { blockKey: number }) {
  const scope = useContext(StepExpansion)
  const [expanded, onToggle] = useStepExpansion(`thinking-${props.blockKey}`)
  return <ThinkingBlock {...props} stepExpansion={scope === null ? undefined : { expanded, onToggle }} />
}
