import { Button } from '../ui/Button'
import type { JSX } from 'preact'

interface RegenerateTitleButtonProps {
  onClick: () => void
  disabled?: boolean
}

// Asks the CLI to regenerate the session's AI title from the chat (old-Bridge
// "Auto-rename"). The extension clears the user's name-sticky flag first, then
// injects `/rename`; the fresh title lands on the native KaminIDE session row.
export function RegenerateTitleButton({ onClick, disabled }: RegenerateTitleButtonProps): JSX.Element {
  return (
    <Button disabled={disabled} headerLabel="Auto-rename from chat" onClick={onClick}>
      <i class="fas fa-wand-magic-sparkles" />Auto-rename from chat
    </Button>
  )
}
