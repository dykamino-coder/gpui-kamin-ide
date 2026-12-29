// Готовые сочетания общих классов для нативных элементов панели управления.
import strip from '@kamin/bridge-ui/Strip.module.css'
import button from '@kamin/bridge-ui/Button.module.css'
export { default as field } from '@kamin/bridge-ui/Field.module.css'

const compact = `${button.btn} ${button.compact}`
const icon = `${button.btn} ${button.iconButton}`
export const action = {
  group: strip.group,
  option: `${compact} ${button.ghost} ${strip.item}`,
  bare: button.bare,
  primary: `${button.btn} ${button.primary}`,
  secondary: `${button.btn} ${button.secondary}`,
  ghost: `${button.btn} ${button.ghost}`,
  compact: `${compact} ${button.secondary}`,
  quiet: `${compact} ${button.ghost}`,
  danger: `${compact} ${button.danger}`,
  icon: `${icon} ${button.ghost}`,
  deleteIcon: `${icon} ${button.danger}`,
}
