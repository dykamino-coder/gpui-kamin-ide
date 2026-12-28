import type { JSX } from 'preact'

/** CLI's newer per-task API (TaskCreate / TaskUpdate / TaskList / etc.
 *  in src/tools/TaskCreateTool) emits ONE call per task, unlike the
 *  batched TodoWrite. Each TaskCreate looks like:
 *
 *    { subject, description, activeForm }
 *
 *  and TaskUpdate like:
 *
 *    { taskId, status }
 *
 *  We render each as a compact "to-do card" so the user sees the agent's
 *  plan items unfolding one by one, instead of a dump of raw JSON. */

export function TaskCreateRender({ input }: { input: { subject?: string; description?: string; activeForm?: string } }): JSX.Element {
  return (
    <div style="padding:8px 14px">
      <div style="display:flex;align-items:center;gap:10px">
        <i class="fa-regular fa-square" style="color:var(--text-muted);font-size:15px;flex-shrink:0" />
        <div style="flex:1;min-width:0">
          <div style="font-size:13.5px;color:var(--text-primary);line-height:1.4">
            {input.subject || <span style="color:var(--text-disabled);font-style:italic">(no subject)</span>}
          </div>
          {input.description && (
            <div style="font-size:12.8px;color:var(--text-secondary);line-height:1.45;margin-top:3px">
              {input.description}
            </div>
          )}
          {input.activeForm && input.activeForm !== input.subject && (
            <div style="font-size:var(--fs-xs);color:var(--text-muted);font-style:italic;margin-top:4px">
              → {input.activeForm}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export function TaskUpdateRender({ input }: { input: { taskId?: string; status?: string } }): JSX.Element {
  const status = input.status ?? 'pending'
  const { icon, color, label } = ({
    pending: { icon: 'fa-regular fa-square', color: 'var(--text-muted)', label: 'pending' },
    in_progress: { icon: 'fas fa-circle-half-stroke', color: 'var(--accent-yellow)', label: 'in progress' },
    completed: { icon: 'fa-regular fa-square-check', color: 'var(--accent-green)', label: 'completed' },
    cancelled: { icon: 'fas fa-ban', color: 'var(--accent-red)', label: 'cancelled' },
    failed: { icon: 'fas fa-triangle-exclamation', color: 'var(--accent-red)', label: 'failed' },
    deleted: { icon: 'fas fa-trash', color: 'var(--text-muted)', label: 'deleted' },
  } as Record<string, { icon: string; color: string; label: string }>)[status] ?? { icon: 'fas fa-arrow-right', color: 'var(--accent-primary)', label: status }

  return (
    <div style="padding:8px 14px">
      <div style={`display:flex;align-items:center;gap:10px;padding:5px 0`}>
        <i class={icon} style={`color:${color};font-size:15px;flex-shrink:0`} />
        <div style="flex:1;min-width:0;font-size:13px;color:var(--text-secondary)">
          Task <span style="font-family:var(--font-mono);color:var(--text-primary)">#{input.taskId ?? '?'}</span>
          <span style="margin:0 6px;color:var(--text-muted)">→</span>
          <span style={`color:${color}`}>{label}</span>
        </div>
      </div>
    </div>
  )
}
