// The shell owns persisted dimensions. Preview the split locally during the drag.
import { useLayoutEffect, useRef } from 'preact/hooks'
import { shellBounds } from '@kamin/bridge-contracts/workspace-shell'
import { bindDivider } from '../divider'
import { shellState, updateShell } from './state'

const directions = {
  sidebarWidth: { edge: 'right', label: 'Resize sessions sidebar', className: 'ws-sidebar-resize' },
  mainRatio: { edge: 'bottom', label: 'Resize console area', className: 'ws-dock-split ws-bottom-split' },
  rightWidth: { edge: 'left', label: 'Resize agents area', className: 'ws-dock-split ws-right-split' },
} as const

function range(size: keyof typeof directions, value: number) {
  const scale = size === 'mainRatio' ? 100 : 1
  const [min, max] = shellBounds[size]
  return { min: min * scale, max: max * scale, value: value * scale }
}

export function ShellDivider({ size }: { size: keyof typeof directions }) {
  const ref = useRef<HTMLDivElement>(null)
  const divider = useRef<ReturnType<typeof bindDivider> | null>(null)
  const current = shellState.value[size]
  useLayoutEffect(() => {
    const element = ref.current!
    const host = element.closest<HTMLElement>(size === 'sidebarWidth' ? '.ws-shell' : '.ws-dock')!
    const { edge, label } = directions[size]
    const ratio = size === 'mainRatio'
    const scale = ratio ? 100 : 1
    divider.current = bindDivider(element, {
      edge, label, step: ratio ? 2 : undefined,
      pixelsPerUnit() {
        if (!ratio) return 1
        // Only the flexible rows share the ratio. Exclude the two heads and separator.
        const heads = host.querySelectorAll<HTMLElement>('.ws-slot-main, .ws-slot-bottom')
        let room = host.clientHeight - element.offsetHeight
        heads.forEach(head => { room -= head.offsetHeight })
        return room / scale
      },
      show(value) {
        if (ratio) {
          host.style.setProperty('--ws-main-ratio', value / scale + 'fr')
          host.style.setProperty('--ws-bottom-ratio', 1 - value / scale + 'fr')
        } else host.style.setProperty(size === 'sidebarWidth' ? '--ws-sidebar-width' : '--ws-right-width', value + 'px')
      },
      save: value => updateShell({ type: 'resize', [size]: value / scale }),
    }, range(size, shellState.value[size]))
    return () => divider.current?.dispose()
  }, [size])
  useLayoutEffect(() => {
    divider.current?.sync(range(size, current))
  }, [size, current])
  return <div ref={ref} class={directions[size].className} />
}
