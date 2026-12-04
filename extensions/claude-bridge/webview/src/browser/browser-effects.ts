import type { WebviewApi } from '../lib/webview-api'

interface Effect { id: string; operation: string; payload: Record<string, unknown> }

/** How long a notice without actions stays on screen. */
export const NOTICE_MS = 8000

/** The top-right column non-blocking notices stack in, one under another. */
function noticeStack(): HTMLElement {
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

/** The look of the workspace's dialogs and notices: the chat's own theme
 *  tokens, as its toasts (ToastContainer) use, instead of the browser's bare
 *  dialog over the page. Added once per document. */
const EFFECT_STYLE = `
dialog.browser-effect{background:var(--bg-primary);color:var(--text-primary);border:1px solid var(--bg-surface);
border-radius:var(--radius-sm);box-shadow:var(--shadow-toast,var(--shadow-dropdown));
padding:10px 12px;font:inherit;font-size:var(--fs-sm,12px);max-width:min(420px,calc(100vw - 32px));box-sizing:border-box}
dialog.browser-effect[open]{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
dialog.browser-effect::backdrop{background:rgba(0,0,0,.45)}
dialog.browser-effect p{flex:1 1 100%;margin:0;line-height:1.45;overflow-wrap:anywhere}
dialog.browser-effect.browser-notice p{flex:1 1 0;min-width:0}
dialog.browser-effect input{flex:1 1 100%;min-width:0;font:inherit;color:var(--text-primary);background:var(--bg-mantle);
border:1px solid var(--bg-surface);border-radius:var(--radius-xs,4px);padding:4px 8px}
dialog.browser-effect a{color:var(--accent-blue);overflow-wrap:anywhere}
dialog.browser-effect button{font:inherit;color:var(--text-primary);background:var(--bg-surface);border:1px solid transparent;
border-radius:var(--radius-xs,4px);padding:3px 10px;cursor:pointer}
dialog.browser-effect button:hover{background:var(--bg-surface-hover)}
dialog.browser-effect button:focus-visible{outline:2px solid var(--accent-primary);outline-offset:1px}
dialog.browser-effect button:disabled{opacity:.6;cursor:default}
dialog.browser-effect.browser-notice button.effect-dismiss{background:none;color:var(--text-muted);padding:2px 6px;pointer-events:auto}
dialog.browser-effect.browser-notice button.effect-dismiss:hover{color:var(--text-primary);background:var(--bg-overlay-hover,var(--bg-surface))}
`
function effectStyles(): void {
  if (document.getElementById('browser-effect-style')) return
  const style = document.createElement('style')
  style.id = 'browser-effect-style'
  style.textContent = EFFECT_STYLE
  document.head.append(style)
}

/** Browser primitives only. Host paths, exports and attachment policy stay in Node. */
export function installBrowserEffects(api: WebviewApi): void {
  const dialogs = new Map<string, () => void>()
  const dismiss = new Set<() => void>()
  let lastNotice: { key: string; dialog: HTMLDialogElement; increment(): void } | undefined
  const dispose = () => { for (const close of [...dismiss]) close() }
  api.onDisconnect?.(dispose)
  api.onHostMessage?.(frame => {
    const event = frame as { kind?: string; channel?: string; args?: unknown[] }
    if (event?.kind !== 'event') return
    if (event.channel === 'workspace:effect-cancel') {
      dialogs.get(String(event.args?.[0]))?.()
      return
    }
    if (event.channel !== 'workspace:effect') return
    const effect = event.args?.[0] as Effect | undefined
    if (!effect || typeof effect.id !== 'string' || !effect.payload) return
    const notice = effect.operation === 'message' && !(Array.isArray(effect.payload.actions) && effect.payload.actions.length)
    if (!notice && dialogs.size >= 32) { reply(effect.id, undefined, 'Browser effect capacity exceeded: too many pending dialogs'); return }
    void render(effect).then(value => reply(effect.id, value), error => reply(effect.id, undefined, error instanceof Error ? error.message : 'Browser effect failed'))
  })
  function reply(id: string, value: unknown, error?: string) {
    try { api.postMessage({ kind: 'send', channel: 'workspace:effect-result', args: error === undefined ? [id, value] : [id, value, error] }) }
    catch { /* A detached view cannot complete an effect. Host rejects on detach. */ }
  }
  async function render({ id, operation, payload }: Effect): Promise<unknown> {
    const notice = operation === 'message' && !(Array.isArray(payload.actions) && payload.actions.length)
    const noticeKey = JSON.stringify([payload.level, payload.text])
    if (notice && lastNotice?.key === noticeKey && lastNotice.dialog.isConnected) {
      lastNotice.increment()
      const stack = noticeStack()
      stack.scrollTop = stack.scrollHeight
      return null
    }
    lastNotice = undefined
    return new Promise((resolve, reject) => {
      effectStyles()
      const dialog = document.createElement('dialog')
      dialog.setAttribute('aria-label', 'Bridge workspace action')
      dialog.classList.add('browser-effect')
      if (payload.level === 'error' || payload.level === 'warning') dialog.classList.add(`level-${payload.level}`)
      const title = document.createElement('p')
      title.textContent = operation === 'message' ? String(payload.text ?? '') : ({
        upload: 'Upload attachments to the workspace', download: `Download ${String(payload.name)}`,
        'clipboard-read': 'Paste from your clipboard', 'clipboard-write': 'Copy to your clipboard',
        'container-folder': 'Choose a container directory', 'open-external': 'Open external link',
      } as Record<string, string>)[operation] ?? 'Workspace action'
      dialog.append(title)
      let completed = false
      let waiting = false
      function human(value: boolean) {
        if (waiting === value) return
        waiting = value
        try { api.postMessage({ kind: 'send', channel: 'workspace:effect-state', args: [id, value] }) }
        catch { /* Detached views reject their pending effects in the host. */ }
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const close = () => finish(undefined, new Error('Browser connection closed'))
      function finish(value: unknown, error?: unknown) {
        if (completed) return
        completed = true
        human(false)
        clearTimeout(timer)
        dialogs.delete(id)
        dismiss.delete(close)
        dialog.remove()
        if (error) reject(error)
        else resolve(value)
      }
      function button(label: string, action: () => unknown | Promise<unknown>) {
        const control = document.createElement('button')
        control.type = 'button'
        control.textContent = label
        if (label === 'Dismiss') control.classList.add('effect-dismiss')
        control.addEventListener('click', () => {
          control.disabled = true
          human(false)
          try { Promise.resolve(action()).then(value => finish(value), error => finish(undefined, error)) }
          catch (error) { finish(undefined, error) }
        })
        dialog.append(control)
      }
      if (operation === 'message') {
        for (const action of Array.isArray(payload.actions) ? payload.actions : []) button(String(action), () => action)
      } else if (operation === 'clipboard-read') {
        button('Paste', () => navigator.clipboard.readText())
      } else if (operation === 'clipboard-write') {
        button('Copy', () => navigator.clipboard.writeText(String(payload.text ?? '')))
      } else if (operation === 'container-folder') {
        const input = document.createElement('input')
        input.setAttribute('aria-label', 'Absolute container directory')
        input.value = String(payload.defaultPath ?? '/workspace')
        dialog.append(input)
        button('Select', () => input.value)
      } else if (operation === 'upload') {
        const input = document.createElement('input')
        input.type = 'file'
        input.multiple = payload.multiple === true
        input.setAttribute('aria-label', 'Attachments')
        if (payload.filters && typeof payload.filters === 'object') {
          input.accept = Object.values(payload.filters).flat().filter((ext): ext is string => typeof ext === 'string').map(ext => `.${ext}`).join(',')
        }
        dialog.append(input)
        button('Upload', async () => {
          const files = [...(input.files ?? [])]
          if (!files.length) return null
          const results = []
          let total = 0
          for (const file of files) {
            total += file.size
            // The whole result must also fit the bounded WebSocket frame.
            if (total > Number(payload.maxBytes)) throw new Error('Upload selection exceeds 8 MiB')
            const base64 = await new Promise<string>((done, fail) => {
              const reader = new FileReader()
              reader.onload = () => done(String(reader.result).split(',')[1] ?? '')
              reader.onerror = () => fail(new Error('Cannot read selected file'))
              reader.readAsDataURL(file)
            })
            results.push({ name: file.name, base64 })
          }
          return results
        })
      } else if (operation === 'download') {
        button('Download', () => {
          const bytes = Uint8Array.from(atob(String(payload.base64)), character => character.charCodeAt(0))
          const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
          const link = document.createElement('a')
          link.download = String(payload.name)
          link.href = url
          link.click()
          setTimeout(() => URL.revokeObjectURL(url), 30_000)
          return true
        })
      } else if (operation === 'open-external') {
        const link = document.createElement('a')
        link.href = String(payload.url)
        link.textContent = String(payload.url)
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.addEventListener('click', () => finish(true))
        dialog.append(link)
      } else { finish(undefined, new Error('Unknown browser effect')); return }
      button(operation === 'message' ? 'Dismiss' : 'Cancel', () => {
        if (['upload', 'container-folder', 'message', 'open-external'].includes(operation)) return null
        throw new Error('Browser action cancelled')
      })
      dialog.addEventListener('cancel', event => { event.preventDefault(); finish(undefined, new Error('Browser action cancelled')) })
      dialog.addEventListener('close', () => finish(undefined, new Error('Browser connection closed')))
      dismiss.add(close)
      // Notification severity does not require a decision. Keep the page
      // usable, including Stop and recovery actions, while failures remain
      // visible until dismissed. Only effects requiring input are modal.
      if (notice) {
        dialog.classList.add('browser-notice')
        Object.assign(dialog.style, { position: 'static', margin: '0', maxWidth: '100%', pointerEvents: 'auto', flexShrink: '0' })
        const stack = noticeStack()
        stack.append(dialog)
        try { dialog.show() } catch (error) { finish(undefined, error); return }
        const count = document.createElement('span')
        count.className = 'notice-count'
        count.hidden = true
        dialog.append(count)
        let repetitions = 1
        function renew() {
          clearTimeout(timer)
          if (payload.level !== 'error') timer = setTimeout(() => finish(null), NOTICE_MS)
        }
        lastNotice = { key: noticeKey, dialog, increment() {
          count.hidden = false
          count.textContent = `×${++repetitions}`
          count.setAttribute('aria-label', `${repetitions} occurrences`)
          renew()
        } }
        renew()
        stack.scrollTop = stack.scrollHeight
        resolve(null)
      } else {
        dialogs.set(id, close)
        document.body.append(dialog)
        try { dialog.showModal(); human(true) } catch (error) { finish(undefined, error) }
      }
    })
  }
}
