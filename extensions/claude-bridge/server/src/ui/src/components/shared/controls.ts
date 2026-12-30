// Готовые сочетания общих классов для нативных элементов панели управления.
import strip from '@kamin/bridge-ui/Strip.module.css'
import { buttonClass } from '@kamin/bridge-ui/button'
export { default as field } from '@kamin/bridge-ui/Field.module.css'

const quiet = buttonClass('ghost', 'compact')
export const action = {
  group: strip.group,
  option: [quiet, strip.item].join(' '),
  bare: buttonClass('ghost', 'bare'),
  primary: buttonClass('primary'),
  secondary: buttonClass('secondary'),
  ghost: buttonClass('ghost'),
  compact: buttonClass('secondary', 'compact'),
  quiet,
  danger: buttonClass('danger', 'compact'),
  icon: buttonClass('ghost', 'icon'),
  deleteIcon: buttonClass('danger', 'icon'),
}
