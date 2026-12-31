// Preset chip row of the connector form.
// Hides chips whose preset name collides with an already-installed
// connector — caller passes that filter in via `presets`.

import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import type { PresetDefinition } from './add-server-presets'

interface Props {
  presets: PresetDefinition[]
  onApply: (preset: PresetDefinition) => void
}

export function PresetButtonRow({ presets, onApply }: Props): JSX.Element | null {
  if (presets.length === 0) return null
  return (
    <div style="margin-bottom:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <span style="font-size:var(--fs-xs);color:var(--text-muted);letter-spacing:0.5px">Presets:</span>
      {presets.map(p => (
        <Button size="compact"
          key={p.key}
          onClick={() => onApply(p)}
          data-tooltip={`${p.label} preset — one click to fill all fields`}
        >
          <i class={p.icon} />{p.label}
        </Button>
      ))}
    </div>
  )
}
