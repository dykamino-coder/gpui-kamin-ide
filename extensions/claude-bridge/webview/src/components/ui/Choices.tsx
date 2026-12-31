// One moving choice and one pointer highlight for a list or a wrapping row.
import type { ComponentChildren, ComponentProps } from 'preact'
import { Button } from './Button'
import { Strip } from './Strip'
import strip from '@kamin/bridge-ui/Strip.module.css'

interface Group {
  label: string
  children: ComponentChildren
  class?: string
  vertical?: boolean
}

export function Choices({ label, children, class: cls, vertical }: Group) {
  return (
    <div role="group" aria-label={label} class={[strip.group, cls].filter(Boolean).join(' ')}
      data-vertical={vertical || undefined}>
      <Strip items="[data-choice]" />
      {children}
    </div>
  )
}

type Option = Omit<ComponentProps<typeof Button>, 'size' | 'aria-pressed'> & { chosen: boolean }

export function Choice({ chosen, class: cls, ...props }: Option) {
  return <Button {...props} size="bare" data-choice="" aria-pressed={chosen}
    class={[strip.item, cls].filter(Boolean).join(' ')} />
}
