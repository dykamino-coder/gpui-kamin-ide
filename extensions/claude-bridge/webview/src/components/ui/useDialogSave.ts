//! Блокировка действует уже до перерисовки кнопки и только до ответа этой форме.
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { errorText } from '../../lib/own-errors'

export function useDialogSave(report?: (message: string) => void) {
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useLayoutEffect(() => () => { pending.current = false }, [])

  async function submit<T>(request: () => Promise<T>, success: (result: T) => void): Promise<void> {
    if (pending.current) return
    pending.current = true
    setSaving(true)
    setError('')
    try {
      const result = await request()
      if (pending.current) success(result)
    } catch (cause) {
      if (pending.current) {
        const message = errorText(cause)
        if (report) report(message)
        else setError(message)
      }
    } finally {
      if (pending.current) {
        pending.current = false
        setSaving(false)
      }
    }
  }
  return { submit, saving, error }
}
