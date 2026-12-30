// Native dialogs own the top layer and queue. Controls and colours come from the page.
import { domButton } from '@kamin/bridge-ui/button'
import { domInput } from '@kamin/bridge-ui/field'
import modal from '@kamin/bridge-ui/Modal.module.css'
import effects from './Effects.module.css'
import { noticeStack } from './notice-stack'
import { copyText } from '@kamin/bridge-ui/copy-text'
import { keyboardPasteHint } from '../lib/clipboard'
import { downloadExport } from './download-export'
import { sendToWorkspaceHost, type WebviewApi } from '../lib/webview-api'

interface Effect { id: string; operation: string; payload: Record<string, unknown> }
/** How long a notice without actions stays on screen. */
export const NOTICE_MS = 8000

/** Browser primitives only. Host paths, exports and attachment policy stay in Node. */
export function installBrowserEffects(api: WebviewApi): void {
  const dialogs = new Map<string, () => void>()
  const shortcuts = new Map<string, () => void>()
  const dismiss = new Set<() => void>()
  // Only messages without actions share a counter. Open shortcuts own their replies.
  const notices = new Map<string, { dialog: HTMLDialogElement; increment(): void }>()
  let scroll: number | undefined
  const dispose = () => {
    if (scroll !== undefined) cancelAnimationFrame(scroll)
    scroll = undefined
    for (const close of [...dismiss]) close()
  }
  api.onDisconnect?.(dispose)
  api.onHostMessage?.(frame => {
    const event = frame as { kind?: string; channel?: string; args?: unknown[] }
    if (event?.kind !== 'event') return
    if (event.channel === 'workspace:effect-cancel') {
      const id = String(event.args?.[0])
      const cancel = dialogs.get(id) ?? shortcuts.get(id)
      cancel?.()
      return
    }
    if (event.channel !== 'workspace:effect') return
    const effect = event.args?.[0] as Effect | undefined
    if (!effect || typeof effect.id !== 'string' || !effect.payload) return
    void render(effect).then(value => reply(effect.id, value), error => reply(effect.id, undefined, error instanceof Error ? error.message : 'Browser effect failed'))
  })
  function reply(id: string, value: unknown, error?: string) {
    try { if (error === undefined) sendToWorkspaceHost(api, 'workspace:effect-result', id, value); else sendToWorkspaceHost(api, 'workspace:effect-result', id, value, error) }
    catch { /* A detached view cannot complete an effect. Host rejects on detach. */ }
  }
  async function render({ id, operation, payload }: Effect): Promise<unknown> {
    if (operation === 'clipboard-read' && !navigator.clipboard?.readText) throw new Error(keyboardPasteHint)
    const notice = operation === 'message' && !(Array.isArray(payload.actions) && payload.actions.length)
    const ms = payload.durationMs
    const duration = operation === 'message' && typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0
    const shortcut = duration || (operation === 'message' && payload.shortcut === true)
    if (!notice && !shortcut && dialogs.size >= 32) throw new Error('Browser effect capacity exceeded: too many pending dialogs')
    const noticeKey = notice ? JSON.stringify([payload.level, payload.text, duration]) : ''
    const existing = notice && notices.get(noticeKey)
    if (existing && existing.dialog.isConnected) {
      const { dialog } = existing
      existing.increment()
      const stack = dialog.parentElement!
      if (stack.lastElementChild !== dialog && !dialog.contains(document.activeElement)) stack.append(dialog)
      if (scroll === undefined) scroll = requestAnimationFrame(() => {
        scroll = undefined
        stack.scrollTop = stack.scrollHeight
      })
      return null
    }
    return new Promise((resolve, reject) => {
      const dialog = document.createElement('dialog')
      dialog.setAttribute('aria-label', 'KBridge action')
      dialog.classList.add('browser-effect', modal.modal, effects.action)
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
        try { sendToWorkspaceHost(api, 'workspace:effect-state', id, value) }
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
        shortcuts.delete(id)
        if (notice && notices.get(noticeKey)?.dialog === dialog) notices.delete(noticeKey)
        dismiss.delete(close)
        // Native modal close gives focus back to the opener before removal.
        if (dialog.open && !notice && !shortcut) dialog.close()
        dialog.remove()
        if (error) reject(error)
        else resolve(value)
      }
      function button(label: string, action: () => unknown | Promise<unknown>, cancel = false) {
        const tone = cancel ? 'ghost' : operation === 'message' ? 'secondary' : 'primary'
        const control = domButton(document, tone, notice || shortcut ? 'compact' : undefined)
        control.textContent = label
        if (cancel && label === 'Dismiss') control.classList.add('effect-dismiss')
        control.addEventListener('click', () => {
          control.disabled = true
          human(false)
          try { Promise.resolve(action()).then(value => finish(value), error => finish(undefined, error)) }
          catch (error) { finish(undefined, error) }
        })
        dialog.append(control)
        return control
      }
      if (operation === 'message') {
        for (const action of Array.isArray(payload.actions) ? payload.actions : []) button(String(action), () => action)
      } else if (operation === 'clipboard-read') {
        button('Paste', () => navigator.clipboard.readText())
      } else if (operation === 'clipboard-write') {
        button('Copy', () => copyText(document, String(payload.text ?? '')))
      } else if (operation === 'container-folder') {
        const input = domInput(document, 'Absolute container directory', 'text')
        input.value = String(payload.defaultPath ?? '/workspace')
        dialog.append(input)
        const select = button('Select', () => input.value)
        input.addEventListener('keydown', event => {
          if (event.key === 'Enter' && !event.isComposing && !event.repeat) {
            event.preventDefault()
            select.click()
          }
        })
      } else if (operation === 'upload') {
        const input = domInput(document, 'Attachments', 'file')
        input.multiple = payload.multiple === true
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
        button('Download', () => downloadExport(payload))
      } else if (operation === 'open-external') {
        const link = document.createElement('a')
        link.href = String(payload.url)
        link.textContent = String(payload.url)
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.addEventListener('click', () => finish(true))
        dialog.append(link)
      } else { finish(undefined, new Error('Unknown browser effect')); return }
      const cancel = button(operation === 'message' ? 'Dismiss' : 'Cancel', () => {
        if (['upload', 'container-folder', 'message', 'open-external'].includes(operation)) return null
        throw new Error('Browser action cancelled')
      }, true)
      dialog.addEventListener('cancel', event => { event.preventDefault(); cancel.click() })
      dialog.addEventListener('close', () => finish(undefined, new Error('Browser connection closed')))
      dismiss.add(close)
      // Only actions requiring a decision are modal.
      if (notice || shortcut) {
        dialog.classList.add('browser-notice', effects.notice)
        Object.assign(dialog.style, { position: 'static', margin: '0', maxWidth: '100%', pointerEvents: 'auto', flexShrink: '0' })
        const stack = noticeStack()
        stack.append(dialog)
        const focused = document.activeElement
        try { dialog.show() } catch (error) { finish(undefined, error); return }
        if (focused instanceof HTMLElement && dialog.contains(document.activeElement)) focused.focus({ preventScroll: true })
        if (!notice) {
          shortcuts.set(id, close)
          if (duration) timer = setTimeout(() => finish(null), duration)
          stack.scrollTop = stack.scrollHeight
          return
        }
        const count = document.createElement('span')
        count.className = 'notice-count'
        count.hidden = true
        dialog.append(count)
        let repetitions = 1
        function renew() {
          clearTimeout(timer)
          if (duration || payload.level !== 'error') timer = setTimeout(() => finish(null), duration || NOTICE_MS)
        }
        notices.set(noticeKey, { dialog, increment() {
          count.hidden = false
          count.textContent = `×${++repetitions}`
          count.setAttribute('aria-label', `${repetitions} occurrences`)
          renew()
        } })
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
