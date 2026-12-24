import type { JSX } from 'preact'
import { signal } from '@preact/signals'
import { SectionTabs } from '../shared/SectionTabs'
import { ActiveHooks } from './ActiveHooks'
import { LibraryHooks, LogPane } from './HooksLibraryAndLog'

type Tab = 'active' | 'library' | 'log'
const activeTab = signal<Tab>('active')

export function HooksPanel(): JSX.Element {
  const tab = activeTab.value
  const tabs = [
    { id: 'active', label: 'Active', icon: 'fa-link' },
    { id: 'library', label: 'Library', icon: 'fa-box-archive' },
    { id: 'log', label: 'Log', icon: 'fa-clock-rotate-left' },
  ]
  return (
    <div style="display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden">
      <header style="display:flex;gap:12px 20px;flex-wrap:wrap;align-items:center;padding:16px 24px;border-bottom:1px solid var(--bg-surface);flex-shrink:0">
        <h2 style="font-size:var(--fs-lg);font-weight:600;color:var(--text-primary);margin:0">Hooks</h2>
        <SectionTabs label="Hook views" tabs={tabs} active={tab} onSelect={(id) => { activeTab.value = id as Tab }} />
      </header>
      {tab === 'active' && <ActiveHooks />}
      {tab === 'library' && <LibraryHooks />}
      {tab === 'log' && <LogPane />}
    </div>
  )
}
