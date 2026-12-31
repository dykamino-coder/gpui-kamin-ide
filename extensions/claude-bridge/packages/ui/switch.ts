// The labelled preference and the dashboard icon are native toggle buttons.
// The model owns the value, including an async save that can fail.
export function switchButton(checked: boolean, disabled: boolean | 'saving', change: (next: boolean) => void) {
  // A temporary native disabled state drops keyboard focus onto the document.
  const pending = disabled === 'saving' || undefined
  return {
    type: 'button',
    role: 'switch',
    'aria-checked': checked,
    disabled: disabled === true,
    'aria-busy': pending,
    'aria-disabled': pending,
    onClick() {
      if (!disabled) return change(!checked)
    },
  } as const
}
