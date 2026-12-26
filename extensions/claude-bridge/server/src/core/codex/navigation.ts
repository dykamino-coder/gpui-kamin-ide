import { randomUUID } from 'node:crypto'
import type { HistoryPage, HistoryTurn } from './thread-history'
import { JsonRpcError } from './jsonrpc'
import { NavigationStore, type NavigationChoice } from './navigation-store'
import type { NavigationPanel } from '@kamin/bridge-submissions/navigation'

interface HistoryApi {
  history(cursor?: string): Promise<HistoryPage>
  historyTurn(id: string): Promise<HistoryTurn>
  revert(id: string): Promise<void>
}
export interface NavigationHooks {
  busy(): boolean
  hold(): Promise<() => void>
  prepare(turnId: string): string[] | Promise<string[]>
  apply(): void | Promise<void>
}
const title = 'Return to a prompt'
const panel = (detail: string): NavigationPanel => ({ title, detail })

/** Only a response to our mutation confirms it. Notifications merely invalidate
 * history. A lost response is reconciled without repeating the mutation. */
export class CodexNavigation {
  private choices: Map<string, NavigationChoice>
  private cursors = new Map<string, string>()
  private working = false
  private mutating = false
  constructor(
    readonly store: NavigationStore,
    private api: () => HistoryApi,
    private hooks: NavigationHooks,
  ) {
    this.choices = new Map(Object.entries(store.state.view?.choices ?? {}))
    this.cursors = new Map(Object.entries(store.state.view?.cursors ?? {}))
  }
  get blocked(): boolean {
    return this.mutating || !!this.store.state.intent
  }

  current(): NavigationPanel | undefined {
    return this.offer() ?? this.store.state.view?.panel
  }

  offer(): NavigationPanel | undefined {
    const offer = this.store.state.offer
    if (!offer) return
    return {
      id: offer.requestId,
      title,
      detail: offer.uncertain
        ? 'The RPC response was lost. The shortened history was observed and synchronized; authorship of the change is unconfirmed. Files were not reverted.'
        : 'Returned to the selected prompt. That whole turn and all later turns were removed. Files were not reverted.',
      restore: {
        requestId: offer.requestId,
        draft: offer.draft,
        acknowledge: `/rewind acknowledge ${offer.requestId}`,
      },
      choices: [{ label: 'Keep my current draft', command: `/rewind dismiss ${offer.requestId}` }],
    }
  }

  async run(args: string, requestId: string): Promise<NavigationPanel> {
    if (this.working) return panel('History navigation is already in progress.')
    this.working = true
    try {
      const result = await this.execute(args, requestId)
      const next = { ...result, id: result.id ?? requestId }
      this.store.update((state) => {
        state.view = {
          panel: next,
          choices: Object.fromEntries(this.choices),
          cursors: Object.fromEntries(this.cursors),
        }
      })
      return next
    } finally {
      this.working = false
      this.mutating = false
    }
  }

  private async execute(args: string, requestId: string): Promise<NavigationPanel> {
    const [action, token = '', owner = ''] = args.trim().split(/\s+/)
    if (this.store.state.intent) {
      if (action === 'accept-history' && token === this.store.state.intent.requestId) {
        this.store.update((state) => {
          delete state.intent
        })
        this.choices.clear()
        this.cursors.clear()
        return panel('Actual engine history accepted. No return is claimed. Sending is available again.')
      }
      return await this.reconcile()
    }
    if (action === 'claim') {
      const offer = this.store.state.offer
      if (!owner || offer?.requestId !== token || (offer.claimedBy && offer.claimedBy !== owner))
        return panel('This restoration offer expired or belongs to another window.')
      this.store.update((state) => {
        state.offer!.claimedBy = owner
      })
      return { ...panel('Original reserved for this window.'), restoreGrant: { requestId: token, draft: offer.draft } }
    }
    if (action === 'dismiss' && this.store.state.offer?.requestId === token) {
      this.store.update((state) => {
        delete state.offer
      })
      return panel('Current draft kept. Restoration offer closed.')
    }
    if (action === 'acknowledge') {
      if (this.store.state.offer?.requestId === token) {
        this.store.update((state) => {
          delete state.offer
        })
        return panel('Draft restoration acknowledged.')
      }
      return this.current() ?? panel('This restoration offer expired.')
    }
    if (action === 'cancel') {
      if (token !== this.store.state.view?.panel.id)
        return this.current() ?? panel('This choice expired. Open /rewind again.')
      this.choices.clear()
      this.cursors.clear()
      return panel('Return cancelled. History was not changed.')
    }
    if (!action && this.offer()) return this.offer()!
    if (action === 'confirm') return await this.commit(token, requestId)
    if (action === 'pick') {
      const choice = this.choices.get(token)
      if (!choice) return panel('This choice expired. Open /rewind again.')
      const original = this.store.source(choice.turnId)
      if (!original) return panel('This original is no longer available. Open /rewind again.')
      const source = original[1]
      return {
        title,
        cancel: `/rewind cancel ${requestId}`,
        detail: `Remove the whole turn beginning with “${source.draft.text.slice(0, 160)}” and ALL later turns, including steered messages. Files will not be reverted.`,
        choices: [{ label: 'Remove this turn and later turns', command: `/rewind confirm ${token}` }],
      }
    }
    if (action === 'page' && !this.cursors.has(token)) return panel('This page expired. Open /rewind again.')
    return {
      ...(await this.list(action === 'page' ? this.cursors.get(token) : undefined)),
      cancel: `/rewind cancel ${requestId}`,
    }
  }

  private async list(cursor?: string): Promise<NavigationPanel> {
    const page = await this.api().history(cursor)
    // Each page is bounded. Summary turns do not require loading old items.
    const head = cursor ? (await this.api().history()).data[0]?.id : page.data[0]?.id
    this.choices.clear()
    this.cursors.clear()
    const choices: NonNullable<NavigationPanel['choices']> = []
    for (let i = 0; i < page.data.length; i++) {
      const turn = page.data[i]!
      const source = this.store.source(turn.id)
      if (!source || !head || !['completed', 'failed', 'interrupted'].includes(turn.status ?? '')) continue
      const first = (await this.api().historyTurn(turn.id)).items?.[0]
      if (first?.type !== 'userMessage' || first.clientId !== source[0]) continue
      let previous = page.data[i + 1]?.id ?? null
      if (!previous && page.nextCursor) previous = (await this.api().history(page.nextCursor)).data[0]?.id ?? null
      const token = randomUUID()
      this.choices.set(token, { turnId: turn.id, baseline: head, previous, firstId: first.id, cursor })
      choices.push({ label: source[1].draft.text.slice(0, 100) || '[Attachments]', command: `/rewind pick ${token}` })
    }
    if (page.nextCursor) {
      const token = randomUUID()
      this.cursors.set(token, page.nextCursor)
      choices.push({ label: 'Older turns', command: `/rewind page ${token}` })
    }
    return {
      title,
      detail: choices.length
        ? 'Choose the first prompt of a completed turn. Steered messages are part of that turn.'
        : !cursor && !page.data.length
          ? 'This chat has no turns yet: send a message first.'
          : 'No eligible Bridge originals on this page. Older or legacy prompts cannot be reconstructed safely.',
      choices,
    }
  }

  private async commit(token: string, requestId: string): Promise<NavigationPanel> {
    const choice = this.choices.get(token)
    if (!choice) return panel('This choice expired. Open /rewind again.')
    if (this.hooks.busy()) return panel('Wait for the current delivery or turn before returning.')
    this.mutating = true
    const release = await this.hooks.hold()
    try {
      const headPage = await this.api().history()
      const head = headPage.data[0]?.id
      if (head !== choice.baseline) return panel('History changed. Open /rewind again to choose a current boundary.')
      const page = choice.cursor ? await this.api().history(choice.cursor) : headPage
      const summary = page.data.find((turn) => turn.id === choice.turnId)
      const turn = await this.api().historyTurn(choice.turnId)
      const first = turn.items?.[0]
      const source = this.store.source(choice.turnId)
      if (
        !['completed', 'failed', 'interrupted'].includes(summary?.status ?? '') ||
        first?.type !== 'userMessage' ||
        first.id !== choice.firstId ||
        first.clientId !== source?.[0]
      )
        return panel('History changed. Open /rewind again to choose a current boundary.')
      const draft = source![1].draft
      const discardedTurns = await this.hooks.prepare(choice.turnId)
      const ids = Object.entries(this.store.state.sources)
      // The transcript orders originals and steers independently of their acknowledgements.
      const discarded = ids
        .filter(([, value]) => value.turnId && discardedTurns.includes(value.turnId))
        .map(([id]) => id)
      this.store.update((state) => {
        state.intent = { requestId, ...choice, draft, discarded }
      })
      try {
        await this.api().revert(choice.turnId)
      } catch (error) {
        if (error instanceof JsonRpcError) {
          this.store.update((state) => {
            delete state.intent
          })
          return panel(`The engine refused the return: ${error.message}. History was not changed.`)
        }
        return panel(
          'The RPC response was lost. Outcome is unconfirmed; sending and engine switching are paused. Open /rewind to reconcile without repeating the operation.',
        )
      }
      this.store.update((state) => {
        state.intent!.confirmed = true
      })
      return await this.finish(false)
    } finally {
      release()
    }
  }

  private async reconcile(): Promise<NavigationPanel> {
    if (this.hooks.busy()) return panel('Wait for the current delivery or turn before reconciling.')
    this.mutating = true
    const intent = this.store.state.intent!
    const release = await this.hooks.hold()
    try {
      if (intent.confirmed) return await this.finish(false)
      const head = (await this.api().history()).data[0]?.id ?? null
      if (head === intent.previous) return await this.finish(true)
      if (head === intent.baseline) {
        this.store.update((state) => {
          delete state.intent
        })
        return panel(
          'The RPC response was lost; current history is unchanged. No return is claimed. Sending is available again.',
        )
      }
      return {
        ...panel(
          'The RPC response was lost and history differs from both recorded boundaries. No mutation was repeated. You can explicitly accept the actual history to release sending.',
        ),
        choices: [
          {
            label: 'Accept actual history without claiming a return',
            command: `/rewind accept-history ${intent.requestId}`,
          },
        ],
      }
    } finally {
      release()
    }
  }

  private async finish(uncertain: boolean): Promise<NavigationPanel> {
    const intent = this.store.state.intent!
    await this.hooks.apply()
    this.store.update((state) => {
      state.offer = { requestId: intent.requestId, draft: intent.draft, uncertain }
      for (const id of intent.discarded) delete state.sources[id]
      delete state.intent
    })
    this.choices.clear()
    this.cursors.clear()
    return this.offer()!
  }
}
