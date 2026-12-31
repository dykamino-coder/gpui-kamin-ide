import { Button } from '../../ui/Button'
import type { JSX } from 'preact'

interface Props {
  label: string
  onClick: () => void
  icon?: string
}

export function ThreeColumnListFooter({ label, onClick, icon = 'fas fa-plus' }: Props): JSX.Element {
  return (
    <Button variant="ghost" style="width:100%;justify-content:flex-start" onClick={onClick}>
      <i class={icon} />
      {label}
    </Button>
  )
}
