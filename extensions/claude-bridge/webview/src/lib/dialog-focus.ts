// The keyboard returns to the composer if the opener is gone.
import { useLayoutEffect } from 'preact/hooks'
import { bindDialogFocus } from '@kamin/bridge-ui/dialog-focus'

interface Ref { readonly current: HTMLElement | null }

export function useDialogFocus(open: boolean, dialog: Ref, first: Ref = dialog) {
  useLayoutEffect(() => {
    if (open) return bindDialogFocus(dialog, {
      initial: () => first.current,
      fallback: () => document.getElementById('prompt-input'),
    })
  }, [open])
}
