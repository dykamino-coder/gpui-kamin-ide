// What this client uploads of ~/.kbridge and each project's .claude
// (packages/host/main/sync/home-sync-control.ts): the whole upload and each
// category. Turning it off also removes the server's earlier copy.
import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { Switch } from '../../ui/Switch'
import type { HomeSyncView } from '@kamin/bridge-contracts/api-app'

export type { HomeSyncView }

function isView(value: unknown): value is HomeSyncView {
  const view = value as HomeSyncView | null
  return !!view && typeof view.enabled === 'boolean' && Array.isArray(view.off) && Array.isArray(view.categories)
}

export function HomeSyncSettings({ onChanged, onKnown }: { onChanged: () => void; onKnown: () => void }): JSX.Element | null {
  const bridge = useBridge()
  const [view, setView] = useState<HomeSyncView | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void bridge.getHomeSync().then(value => { if (isView(value)) setView(value); onKnown() }, onKnown)
  }, [bridge])

  if (!view) return null
  const change = (patch: { enabled?: boolean; off?: string[] }) => {
    setBusy(true)
    void bridge.setHomeSync(patch)
      .then(value => { if (isView(value)) setView(value) }, (error: unknown) => setView({ ...view, error: String(error) }))
      .finally(() => { setBusy(false); onChanged() })
  }
  const where = view.server || 'the Bridge server'

  return (
    <div style="display:flex;flex-direction:column;gap:6px;padding:8px;background:var(--bg-sidebar);border:1px solid var(--ring-soft);border-radius:var(--radius-md)">
      <Switch
        checked={view.enabled}
        disabled={busy}
        onChange={enabled => change({ enabled })}
        label={`Send skills, agents, hooks and instructions to ${where}`}
        description={view.enabled
          ? 'Sent from ~/.kbridge and the project when a chat connects, for the engines on the server. Keys and sign-ins of Bridge stay on this computer.'
          : view.error ? 'Nothing is sent.' : 'Nothing is sent, and the server keeps no earlier copy.'}
      />
      {view.enabled && (
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:2px 12px;padding-left:12px">
          {view.categories.map(category => (
            <Switch
              key={category.id}
              checked={!view.off.includes(category.id)}
              disabled={busy}
              onChange={on => change({ off: on ? view.off.filter(id => id !== category.id) : [...view.off, category.id] })}
              label={category.label}
            />
          ))}
        </div>
      )}
      {view.error && (
        <div style="color:var(--accent-red);font-size:var(--fs-sm)">
          <i class="fas fa-triangle-exclamation" style="margin-right:8px" />{view.error}
        </div>
      )}
    </div>
  )
}
