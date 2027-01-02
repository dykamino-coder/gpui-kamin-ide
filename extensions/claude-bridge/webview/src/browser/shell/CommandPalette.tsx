//! Оболочка слушает сочетание клавиш. Только открытая палитра читает команды и сигналы чатов.
import { TextInput } from '../../components/ui/Field'
import type { JSX, RefObject } from 'preact'
import { useSignal, type Signal } from '@preact/signals'
import { createPortal } from 'preact/compat'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useCommandWindow, rowHeight } from './command-window'
import './CommandPalette.css'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
import { plural } from '@kamin/bridge-contracts/number-format'

export interface WorkspaceCommand {
  id: string
  title: string
  category?: string
  /** Said at the right in place of an id that means nothing to a person, and searched in its place. */
  place?: string
  run(): void | Promise<unknown>
  /** Once the palette has given the keyboard back. */
  after?(): void
}

export function CommandPalette({ commands }: { commands: () => WorkspaceCommand[] }): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const pending = useSignal(false)
  const input = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  function dismiss() {
    if (panel.current?.contains(document.activeElement)) opener.current?.focus()
    setOpen(false)
  }
  useEscapeLayer(open, escapePriority.dialog, dismiss, () => panel.current)

  useEffect(() => {
    const show = () => {
      if (panel.current?.contains(document.activeElement)) { input.current?.focus(); return }
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setOpen(true)
    }
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.key.toLowerCase() !== 'p') return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat) show()
    }
    window.addEventListener('workspace:command-palette', show)
    document.addEventListener('keydown', shortcut, true)
    return () => {
      window.removeEventListener('workspace:command-palette', show)
      document.removeEventListener('keydown', shortcut, true)
    }
  }, [])

  return open ? <Picker commands={commands()} {...{ pending, input, panel, dismiss }} /> : null
}

interface PickerProps {
  commands: WorkspaceCommand[]
  pending: Signal<boolean>
  input: RefObject<HTMLInputElement | null>
  panel: RefObject<HTMLDivElement | null>
  dismiss(): void
}

function Picker({ commands, pending, input, panel, dismiss }: PickerProps) {
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const busy = pending.value
  const rows = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return commands.filter(command => !command.id.startsWith('_') && command.id !== 'setContext'
      && (!needle || [command.title, command.place ?? command.id, command.category ?? ''].some(value => value.toLocaleLowerCase().includes(needle))))
  }, [commands, query])
  const { list, active, select, reset, scroll, start, end } = useCommandWindow(rows)

  async function execute(command: WorkspaceCommand | undefined) {
    if (!command || pending.value) return
    pending.value = true
    setError('')
    try {
      await command.run()
      dismiss()
      command.after?.()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Command failed')
    } finally {
      pending.value = false
    }
  }

  useLayoutEffect(() => {
    input.current?.focus()
  }, [])

  useLayoutEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || !['Enter', 'ArrowDown', 'ArrowUp', 'Tab'].includes(event.key)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.key === 'Enter' && !event.repeat) void execute(rows[active])
      if (event.key === 'Tab') input.current?.focus()
      if (event.key === 'ArrowDown') select(rows.length ? (active + 1) % rows.length : 0)
      if (event.key === 'ArrowUp') select(rows.length ? (active + rows.length - 1) % rows.length : 0)
    }
    document.addEventListener('keydown', keydown, true)
    return () => document.removeEventListener('keydown', keydown, true)
  }, [rows, active])

  return createPortal(
    <div class="workspace-palette-scrim" onMouseDown={event => {
      if (event.target === event.currentTarget) { event.preventDefault(); dismiss() }
    }}>
      <div ref={panel} class="workspace-palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div class="workspace-palette-input-row">
          <i class="fa-solid fa-magnifying-glass" aria-hidden="true" />
          <TextInput inputRef={input} role="combobox" aria-label="Type a command" aria-autocomplete="list"
            aria-expanded="true" aria-controls="workspace-command-list" aria-activedescendant={rows.length ? `workspace-command-${active}` : undefined}
            placeholder="Type a command..." value={query} onInput={event => { setQuery(event.currentTarget.value); reset(); setError('') }} />
          <kbd>Esc</kbd>
        </div>
        <div id="workspace-command-list" class="workspace-palette-list" role="listbox" aria-label="Commands" aria-busy={busy}
          ref={list} onScroll={scroll} style={{ '--command-height': rowHeight + 'px' }}>
          <div style={{ paddingTop: start * rowHeight + 'px', paddingBottom: (rows.length - end) * rowHeight + 'px' }}>
            {rows.slice(start, end).map((command, offset) => {
              const index = start + offset
              return <div key={command.id} id={`workspace-command-${index}`} role="option"
                aria-posinset={index + 1} aria-setsize={rows.length} aria-selected={active === index} aria-disabled={busy}
                class="workspace-palette-command" title={[command.title, command.place ?? command.id].filter(Boolean).join(' · ')}
                onMouseMove={event => {
                  if (event.movementX !== 0 || event.movementY !== 0) select(index)
                }}
                onMouseDown={event => event.preventDefault()} onClick={() => void execute(command)}>
                <span class="workspace-palette-title">{command.category && <span class="workspace-palette-category">{command.category}: </span>}{command.title}</span>
                <span class="workspace-palette-id">{command.place ?? command.id}</span>
              </div>
            })}
          </div>
          {!rows.length && <div class="workspace-palette-empty">No commands match "{query}"</div>}
        </div>
        {error && <div class="workspace-palette-error" role="alert">{error}</div>}
        <div class="workspace-palette-footer">{plural(rows.length, 'command')} · {busy ? 'Running...' : 'Enter to run'}</div>
      </div>
    </div>, document.body,
  )
}
