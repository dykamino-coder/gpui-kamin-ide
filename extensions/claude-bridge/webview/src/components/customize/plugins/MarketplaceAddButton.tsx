import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { isBrowserHost } from '../../../lib/webview-api'
import { ActionItem, ActionMenu } from '../../dropdown/ActionMenu'
import { Dropdown } from '../../dropdown/Dropdown'
import styles from './MarketplaceAddButton.module.css'

interface Props {
  onGithubOrUrl: () => void
  onLocal: () => void
}

const LABEL = 'Add plugin or marketplace'

export function MarketplaceAddButton({ onGithubOrUrl, onLocal }: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const pick = (act: () => void) => () => { setOpen(false); act() }
  const browser = isBrowserHost()
  const trigger = (
    <button type="button" class={styles.btn} aria-label={LABEL} title={LABEL} aria-haspopup="menu" aria-expanded={open}>
      <i class="fas fa-plus" aria-hidden="true" />
    </button>
  )
  return (
    <Dropdown trigger={trigger} open={open} onToggle={() => setOpen(!open)} placement="auto">
      <ActionMenu label={LABEL}>
        {!browser && <ActionItem icon="fab fa-github" onPick={pick(onGithubOrUrl)}>Add marketplace from GitHub</ActionItem>}
        <ActionItem icon="fas fa-link" onPick={pick(onGithubOrUrl)}>
          {browser ? 'Add marketplace from GitHub or Git URL' : 'Add marketplace by URL'}
        </ActionItem>
        <ActionItem icon="fas fa-folder-open" onPick={pick(onLocal)}>
          {browser ? 'Add plugin from container directory' : 'Add plugin from local folder'}
        </ActionItem>
      </ActionMenu>
    </Dropdown>
  )
}