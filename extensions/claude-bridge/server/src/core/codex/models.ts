// The models of the signed-in account, as the app-server lists them.
import { observationTime } from '../engine/observation'
import type { CodexHost } from './codex-host'
import type { ModelCatalog } from './model-catalog'
import { fetchModelList, type CodexModelOption, type ModelObservation } from './model-list'

const RECENT_MS = 10 * 60_000

export class CodexModels {
  private last?: ModelObservation
  private reading?: Promise<ModelObservation>

  constructor(
    private readonly host: () => Promise<CodexHost>,
    private readonly catalog: () => Promise<ModelCatalog> | undefined,
  ) {}

  async list(): Promise<CodexModelOption[]> {
    return (await this.read()).list
  }

  private async read(): Promise<ModelObservation> {
    if (this.reading) return this.reading
    const read = this.host().then(async (host) => {
      const list = await fetchModelList(host, await this.catalog())
      // A reply from an earlier sign-in must not repopulate the selector.
      if (this.reading !== read) throw new Error('Codex account changed while loading models')
      return (this.last = { at: Date.now(), observedAt: observationTime(), list })
    })
    this.reading = read
    try {
      return await read
    } finally {
      if (this.reading === read) this.reading = undefined
    }
  }

  /** The last list when it is recent (the selector usually just read it), else a new one. */
  async recent(): Promise<ModelObservation> {
    return this.last && Date.now() - this.last.at < RECENT_MS ? this.last : this.read()
  }

  /** The entry of `model` in the last list read, if any. */
  known(model: string | null | undefined): CodexModelOption | undefined {
    if (!model) return undefined
    return this.last?.list.find((m) => m.model === model || m.id === model)
  }

  /** Another account can have other models. */
  forget(): void {
    this.last = undefined
    this.reading = undefined
  }
}
