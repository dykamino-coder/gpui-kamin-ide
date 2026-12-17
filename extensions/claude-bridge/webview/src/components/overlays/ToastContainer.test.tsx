import { afterEach, expect, it } from 'vitest'
import { KNOWN_ENGINES } from '@kamin/bridge-contracts/types'
import { toasts } from '../../signals/toasts'
import { EngineIcon } from '../common/EngineIcon'
import { ToastContainer } from './ToastContainer'

afterEach(() => { toasts.value = [] })

it.each(KNOWN_ENGINES)('uses the shared $name icon for an engine notice', info => {
  toasts.value = [{ id: 'engine', type: 'info', title: 'Agent', engine: info.id }]
  const notice = ToastContainer().props.children[0]
  const icon = notice.props.children[0]
  expect(icon.type).toBe(EngineIcon)
  expect(icon.props.engine).toBe(info.id)
  expect(EngineIcon(icon.props).props.style.color).toBe(info.brandIcon!.color)
})
