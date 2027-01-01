// The list of the chats as each page has it. It goes to every page after a
// change in any chat, and a page of one chat is given only its own row
// (one-chat.ts): a hidden page that has this very list has missed nothing by it.
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

const LIST = 'tab:list-changed'
const listOf = (frame: HostFrame): string | undefined =>
  frame.channel === LIST && Array.isArray(frame.args) ? JSON.stringify(frame.args[0]) : undefined

type Ticket = { list?: string }

export class ViewLists<V extends object> {
  private readonly lists = new WeakMap<V, Ticket>()

  // Транспорт сохраняет порядок кадров, но ответы могут обогнать друг друга.
  // Сравниваем с концом очереди. Отказ последней отправки потребует повтора,
  // даже если скрытая страница тем временем пропустила такой же список.
  sending(view: V, frame: HostFrame): Ticket | undefined {
    const list = listOf(frame)
    if (list === undefined) return
    const ticket = { list }
    this.lists.set(view, ticket)
    return ticket
  }

  /** Устаревший отказ уже покрыт более поздним списком. */
  refused(view: V, ticket: Ticket): boolean {
    if (this.lists.get(view) !== ticket) return false
    this.forget(view)
    return true
  }

  /** The frame is a list the page has. */
  has(view: V, frame: HostFrame): boolean {
    const list = listOf(frame)
    return list !== undefined && this.lists.get(view)?.list === list
  }

  // После пропуска события нужен следующий список. Отказ текущего всё ещё важен.
  invalidate(view: V): void {
    const ticket = this.lists.get(view)
    if (ticket) ticket.list = undefined
  }

  /** The page starts over. */
  forget(view: V): void { this.lists.delete(view) }
}
