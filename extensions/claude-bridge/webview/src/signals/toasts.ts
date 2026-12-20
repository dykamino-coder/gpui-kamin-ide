import { signal } from '@preact/signals'
import type { AgentEngine } from '@kamin/bridge-contracts/types'

export interface Toast {
  id: string
  type: 'success' | 'error' | 'info'
  title: string
  message?: string
  engine?: AgentEngine
  duration?: number // ms, 0 = sticky
}

export const toasts = signal<Toast[]>([])

let nextId = 1

// KaminIDE integration: notifications go to the IDE's SHARED notification UI
// (vscode.window.show*Message via the `show-notification` bridge channel), NOT a
// Bridge-owned toast overlay. `showToast` forwards there when the bridge is
// present; the local `toasts` signal + ToastContainer stay only as the standalone
// dashboard fallback (unused in KaminIDE — ToastContainer is not mounted there).
export function showToast(opts: Omit<Toast, 'id'>): string {
  const duration = opts.type === 'error' ? 0 : opts.duration ?? 5000
  const bridge = (window as { kaminBridge?: { showNotification?: (severity: string, message: string, durationMs?: number) => void } }).kaminBridge
  if (bridge?.showNotification) {
    const severity = opts.type === 'error' ? 'error' : 'info'
    try {
      // The duration rides along so the shared toast keeps it (BR-23).
      bridge.showNotification(severity, opts.message ? `${opts.title}: ${opts.message}` : opts.title, duration)
      return ''
    } catch { /* disconnected browser: show the existing local toast instead */ }
  }
  const id = `toast-${nextId++}`
  toasts.value = [...toasts.value, { ...opts, duration, id }]
  if (duration > 0) {
    setTimeout(() => dismissToast(id), duration)
  }
  return id
}

export function dismissToast(id: string): void {
  toasts.value = toasts.value.filter(t => t.id !== id)
}
