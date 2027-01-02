//! Клавиатурой владеет только последнее открытие. Более ранние запросы
//! сохраняют свой текст до ответа хоста, даже если их поля не появятся.
import { signal } from '@preact/signals'
import { chatWriter, letter, resumeChat } from '../../lib/chat-focus'
import { returnToDraft } from '../../lib/draft-owner'
import { draftTab } from '../../lib/input-draft-port'
import { insertTyped } from '../../lib/typed-text'
import { activeTabId } from '../../signals/tabs'

const FIELDS = 'input,textarea,select,[contenteditable=true]'
// Последняя попытка useAutoFocusOnTabSwitch происходит через 500 мс.
const SETTLED_MS = 600
const fieldOf = (target: EventTarget | null): Element | null => target instanceof Element ? target.closest(FIELDS) : null
const isWriter = (target: EventTarget | null): boolean =>
  target instanceof Element && (target.id === 'prompt-input' || target === chatWriter())

type Unopened = { target: string; text: string }
export const unopened = signal<Unopened[]>([])
export function discardUnopened(draft: Unopened): void {
  unopened.value = unopened.peek().filter(item => item !== draft)
}

let release: (() => void) | undefined
export function leaveOpening(): void { release?.() }

/** `coming`: the id of the new chat. The host may bring it to the front before it answers. */
export function keepTyped(destination: string, coming?: string) {
  leaveOpening()
  const opener = document.activeElement
  const from = activeTabId.peek()
  let text = ''
  let chat: string | undefined
  let settled: ReturnType<typeof setTimeout> | undefined

  // Повтор забирает один черновик и только для того же действия и проекта.
  function claim(target: string): void {
    destination = target
    const draft = unopened.peek().find(item => item.target === target)
    if (!draft) return
    text = draft.text + text
    discardUnopened(draft)
  }

  function end(): void {
    if (release === end) {
      release = undefined
      clearTimeout(settled)
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('focusin', focused, true)
      document.removeEventListener('pointerdown', pressed, true)
    }
    if (chat && text) {
      returnToDraft(chat, crypto.randomUUID(), { text, attachments: [] })
      text = ''
    }
  }

  function elsewhere(target: EventTarget | null): boolean {
    const modal = document.querySelector('[aria-modal=true]')
    if (modal && !modal.contains(opener)) return true
    return target !== opener && !isWriter(target) && target instanceof Element &&
      !!target.closest('[role=dialog],dialog,.ws-work-area')
  }

  function key(event: KeyboardEvent): void {
    if (elsewhere(event.target)) return
    const field = fieldOf(event.target)
    if (field && field !== opener && !isWriter(field)) return
    // Команда или уведомление тоже могут переключить чат без нажатия на вкладку.
    const shown = activeTabId.peek()
    if (field && isWriter(field) && shown !== (chat ?? from) && shown !== (chat ?? coming)) { end(); return }
    if (letter(event) && event.key.length === 1 && (text || event.key !== ' ')) text += event.key
    else if (event.key === 'Backspace') text = text.slice(0, -1)
    else if (event.key !== 'Enter') return
    event.preventDefault()
    event.stopPropagation()
  }

  // Фокус сам по себе не определяет адресата. Он может опередить ответ,
  // а при смене вкладки прежний обработчик поля ещё может быть подключён.
  function deliver(target: EventTarget | null): void {
    if (!chat || chat !== activeTabId.peek() || !isWriter(target)) return
    if (target instanceof HTMLTextAreaElement && target.id === 'prompt-input') {
      if (draftTab.has(target) && draftTab.get(target) !== chat) return
      if (text && insertTyped(target, text)) text = ''
    }
    end()
  }
  function focused({ target }: Event): void { deliver(target) }
  function pressed({ target }: Event): void {
    if (target instanceof Element && target.closest('.ws-session-open,.ws-session-tab')) end()
    else if (fieldOf(target)?.matches(':not([role=dialog] *)')) end()
  }

  claim(destination)
  release = end
  document.addEventListener('keydown', key, true)
  document.addEventListener('focusin', focused, true)
  document.addEventListener('pointerdown', pressed, true)
  return {
    claim,
    finish(opened: string | undefined, alreadyActive: boolean) {
      chat = opened
      if (!chat) {
        end()
        if (text) unopened.value = [...unopened.peek(), { target: destination, text }]
        return
      }
      if (release !== end || chat !== activeTabId.peek()) { end(); return }
      if (alreadyActive) deliver(document.activeElement)
      if (release === end && chat === from) { end(); resumeChat(); return }
      if (release === end) settled = setTimeout(end, SETTLED_MS)
    },
  }
}
