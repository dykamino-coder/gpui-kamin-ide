/** The top-right column non-blocking notices stack in, one under another. */
export function noticeStack(): HTMLElement {
  const existing = document.querySelector<HTMLElement>('.browser-notices')
  if (existing) return existing
  const stack = document.createElement('div')
  stack.className = 'browser-notices'
  Object.assign(stack.style, {
    position: 'fixed', top: '8px', right: '8px', zIndex: '1000', display: 'flex', flexDirection: 'column', gap: '6px',
    maxWidth: 'min(420px, calc(100vw - 16px))', maxHeight: 'calc(100vh - 16px)', overflowY: 'auto', pointerEvents: 'none',
  })
  document.body.append(stack)
  return stack
}
