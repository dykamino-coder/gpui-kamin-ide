// The history list of a token: the chats the person can open again. Every
// change of it is announced here, so a page never has to guess when to read it.
import type { SavedSession } from '../../shared/types'

const LIMIT = 50
/** Older clients stored `messageCount: 0` in every entry; it never was a count. */
const withoutCount = ({ messageCount: _, ...entry }: SavedSession & { messageCount?: unknown }): SavedSession => entry

export interface SavedSessionData {
  /** The list of clients that did not tell tokens apart. */
  savedSessions: SavedSession[]
  savedSessionsByToken: Record<string, SavedSession[]>
}

export interface SavedSessionPort {
  read(): SavedSessionData
  write(patch: Partial<SavedSessionData>): void | Promise<boolean>
  /** The key of the token in use. */
  token(): string
}

export class SavedSessionList {
  private readonly listeners = new Set<() => void>()

  constructor(private readonly port: SavedSessionPort) {}

  get(): SavedSession[] {
    const { savedSessionsByToken: map, savedSessions: legacy } = this.port.read()
    const own = map[this.port.token()]
    if (own?.length) return own.map(withoutCount)
    if (!legacy.length) return []
    this.port.write({ savedSessionsByToken: { ...map, [this.port.token()]: legacy }, savedSessions: [] })
    return legacy.map(withoutCount)
  }

  /** `continues`: the identity of the same chat this entry takes over. */
  add(session: SavedSession, continues?: string): void {
    const others = this.own().filter(({ conversationId: id }) => id !== session.conversationId && id !== continues)
    this.save([session, ...others].slice(0, LIMIT))
  }

  remove(conversationId: string) {
    const own = this.own()
    const rest = own.filter((entry) => entry.conversationId !== conversationId)
    if (rest.length !== own.length) return this.save(rest)
  }

  /** Called after each change: an entry added, renamed or removed, or the list of another token. */
  onDidChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  changed(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private own(): SavedSession[] {
    return this.port.read().savedSessionsByToken[this.port.token()] ?? []
  }

  private save(own: SavedSession[]) {
    const saved = this.port.write({ savedSessionsByToken: { ...this.port.read().savedSessionsByToken, [this.port.token()]: own } })
    this.changed()
    return saved
  }
}
