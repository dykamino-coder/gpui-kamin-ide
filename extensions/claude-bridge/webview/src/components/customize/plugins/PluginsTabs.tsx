import { TextInput } from '../../ui/Field'
import type { JSX } from 'preact'
import { SectionTabs } from '../shared/SectionTabs'
import styles from './PluginsTabs.module.css'

type Tab = 'installed' | 'anthropic' | 'personal'

interface Props {
  activeTab: Tab
  onTabChange: (tab: Tab) => void
  searchValue: string
  onSearchChange: (value: string) => void
}

export function PluginsTabs({ activeTab, onTabChange, searchValue, onSearchChange }: Props): JSX.Element {
  return (
    <div class={styles.tabs}>
      <SectionTabs label="Plugin views"
        tabs={[
          { id: 'installed', label: 'Installed', icon: 'fa-plug' },
          { id: 'anthropic', label: 'By Anthropic', icon: 'fa-star' },
          { id: 'personal', label: 'Personal', icon: 'fa-user' },
        ]}
        active={activeTab}
        onSelect={(id) => onTabChange(id as Tab)}
      />
      <div class={styles.searchWrapper}>
        <i class={`fas fa-search ${styles.searchIcon}`} />
        <TextInput
          type="text"
          class={styles.search}
          placeholder="Search plugins…"
          aria-label="Search plugins"
          value={searchValue}
          onInput={(e) => onSearchChange((e.target as HTMLInputElement).value)}
        />
      </div>
    </div>
  )
}
