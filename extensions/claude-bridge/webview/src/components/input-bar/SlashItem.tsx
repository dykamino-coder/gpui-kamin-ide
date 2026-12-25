import type { JSX } from 'preact'

interface SlashItemProps {
  name: string
  description: string
  /** A user command hidden by the engine's own command of that name: why. */
  shadowed?: string
  isSelected: boolean
  onClick: () => void
  onMouseEnter: () => void
}

export function SlashItem({ name, description, shadowed, isSelected, onClick, onMouseEnter }: SlashItemProps): JSX.Element {
  return (
    <div
      class={`slash-item${isSelected ? ' selected' : ''}${shadowed ? ' shadowed' : ''}`}
      title={shadowed}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
    >
      <span class="slash-item-cmd">{name}</span>
      <span class="slash-item-desc">
        {description}
        {shadowed ? <span class="slash-item-shadowed">{shadowed}</span> : null}
      </span>
    </div>
  )
}
