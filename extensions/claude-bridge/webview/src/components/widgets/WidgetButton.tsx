import { Button } from '../ui/Button'
interface WidgetButtonProps {
  variant: 'accept' | 'deny' | 'dismiss'
  onClick: () => void
  label: string
  disabled?: boolean
}

export function WidgetButton({ variant, onClick, label, disabled }: WidgetButtonProps) {
  return (
    <Button variant={variant === 'accept' ? 'primary' : variant === 'deny' ? 'danger' : 'secondary'}
      class={`widget-btn ${variant}`}
      onClick={onClick}
      disabled={disabled}
    >
      {label}
    </Button>
  )
}
