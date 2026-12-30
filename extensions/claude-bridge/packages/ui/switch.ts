// The labelled preference and the dashboard icon are native toggle buttons.
// The model owns the value, including an async save that can fail.
export function switchButton(checked: boolean, disabled: boolean, change: (next: boolean) => void) {
  return {
    type: 'button',
    role: 'switch',
    'aria-checked': checked,
    disabled,
    onClick() {
      if (!disabled) change(!checked)
    },
  } as const
}
