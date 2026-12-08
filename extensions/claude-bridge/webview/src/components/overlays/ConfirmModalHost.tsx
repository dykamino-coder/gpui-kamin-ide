import type { JSX } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { useSignal } from '@preact/signals'
import { ConfirmModal } from './ConfirmModal'

type ConfirmOptions = { title: string; bodyHtml: string; confirmLabel?: string; isDanger?: boolean }
type ShowConfirm = (opts: ConfirmOptions) => Promise<boolean>

// Owns the imperative confirm-modal state and exposes `window.__showConfirmModal`
// for call sites across the app. Extracted from App.tsx so each decomposed root
// (sidebar / chat iframe) can mount it independently.
//
// Every request ends with an answer: true on confirm, false on cancel, when a
// newer request replaces it, or when this host unmounts. A caller awaiting it
// (a hook or plugin action) always continues. The global handler is published
// and withdrawn together with its owner.
export function ConfirmModalHost(): JSX.Element {
  const confirmModal = useSignal<{
    isOpen: boolean
    title: string
    bodyHtml: string
    confirmLabel: string
    isDanger: boolean
  }>({ isOpen: false, title: '', bodyHtml: '', confirmLabel: 'Delete', isDanger: true })
  // The answer owed to the request on screen.
  const pending = useRef<((answer: boolean) => void) | null>(null)

  const answer = (value: boolean): void => {
    const resolve = pending.current
    pending.current = null
    confirmModal.value = { ...confirmModal.value, isOpen: false }
    resolve?.(value)
  }

  useEffect(() => {
    const show: ShowConfirm = (opts) =>
      new Promise<boolean>((resolve) => {
        const replaced = pending.current
        pending.current = resolve
        replaced?.(false)
        confirmModal.value = {
          isOpen: true,
          title: opts.title,
          bodyHtml: opts.bodyHtml,
          confirmLabel: opts.confirmLabel ?? 'Delete',
          isDanger: opts.isDanger ?? true,
        }
      })
    const w = window as unknown as { __showConfirmModal?: ShowConfirm }
    w.__showConfirmModal = show
    return () => {
      if (w.__showConfirmModal === show) delete w.__showConfirmModal
      const resolve = pending.current
      pending.current = null
      resolve?.(false)
    }
  }, [])

  return (
    <ConfirmModal
      isOpen={confirmModal.value.isOpen}
      title={confirmModal.value.title}
      bodyHtml={confirmModal.value.bodyHtml}
      confirmLabel={confirmModal.value.confirmLabel}
      isDanger={confirmModal.value.isDanger}
      onConfirm={() => { answer(true) }}
      onCancel={() => { answer(false) }}
    />
  )
}
