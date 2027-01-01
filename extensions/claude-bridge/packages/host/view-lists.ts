// The list of the chats as each page has it. It goes to every page after a
// change in any chat, and a page of one chat is given only its own row
// (one-chat.ts): a hidden page that has this very list has missed nothing by it.
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

const LIST = 'tab:list-changed'
const listOf = (frame: HostFrame): string | undefined =>
  frame.channel === LIST && Array.isArray(frame.args) ? JSON.stringify(frame.args[0]) : undefined

export class ViewLists<V extends object> {
  private readonly lists = new WeakMap<V, string>()

  /** The page has taken this frame. */
  took(view: V, frame: HostFrame): void {
    const list = listOf(frame)
    if (list !== undefined) this.lists.set(view, list)
  }

  /** The frame is a list the page has. */
  has(view: V, frame: HostFrame): boolean {
    const list = listOf(frame)
    return list !== undefined && this.lists.get(view) === list
  }

  /** The page starts over, or may have taken anything. */
  forget(view: V): void { this.lists.delete(view) }
}