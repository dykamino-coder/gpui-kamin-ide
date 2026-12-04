import { useLayoutEffect, useRef } from 'preact/hooks'
import { registerEscapeLayer } from '../../shared/escape-router'
export { escapePriority, retainEscapeRouter, routeEscape, registerEscapeLayer } from '../../shared/escape-router'

export function useEscapeLayer(open: boolean, priority: number, close: () => boolean | void, root?: () => Element | null): void {
  const latest = useRef(close)
  const latestRoot = useRef(root)
  latest.current = close
  latestRoot.current = root
  useLayoutEffect(() => open ? registerEscapeLayer(priority, () => latest.current(), () => latestRoot.current?.() ?? null) : undefined, [open, priority])
}
