import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { ActionItem, ActionMenu } from '../../dropdown/ActionMenu'
import { Dropdown } from '../../dropdown/Dropdown'
import styles from './MarketplaceChip.module.css'

interface Props {
  name: string
  autoUpdate: boolean
  onUpdate: () => void
  onToggleAutoUpdate: (next: boolean) => void
  onSetToken: () => void
  onRemove: () => void
}

export function MarketplaceChipMenu({ name, autoUpdate, onUpdate, onToggleAutoUpdate, onSetToken, onRemove }: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const pick = (act: () => void) => () => { setOpen(false); act() }
  const label = `Actions for ${name}`
  const trigger = (
    <Button data-choice="" size="bare" class={styles.dotsMenu} aria-label={label} aria-haspopup="menu" aria-expanded={open}>
      <i class="fas fa-ellipsis-h" aria-hidden="true" />
    </Button>
  )
  return (
    <Dropdown trigger={trigger} open={open} onToggle={() => setOpen(!open)} placement="auto">
      <ActionMenu label={label}>
        <ActionItem icon="fas fa-sync-alt" onPick={pick(onUpdate)}>Check for updates</ActionItem>
        <ActionItem icon="fas fa-clock" checked={autoUpdate} onPick={() => onToggleAutoUpdate(!autoUpdate)}>
          Auto-update on startup
        </ActionItem>
        <ActionItem icon="fas fa-key" onPick={pick(onSetToken)}>Set access token</ActionItem>
        <ActionItem icon="fas fa-trash" danger onPick={pick(onRemove)}>Remove</ActionItem>
      </ActionMenu>
    </Dropdown>
  )
}
