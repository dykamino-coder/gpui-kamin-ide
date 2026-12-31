//! Один знак ошибки для заголовка, вкладок и списка. Пропорции ui/sessions/mark.rs::alert.
import './problem-mark.css'

export function ProblemMark({ reason, size = 16 }: { reason?: string; size?: number }) {
  const why = reason?.trim() || 'This chat has a problem'
  return (
    <span class="connection-problem" role="img" data-tooltip={why} aria-label={why}>
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
        <circle cx="8" cy="8" r="8" fill="var(--accent-red)" />
        <rect x="7" y="3.5" width="2" height="5.5" rx="1" />
        <circle cx="8" cy="11.5" r="1" />
      </svg>
    </span>
  )
}
