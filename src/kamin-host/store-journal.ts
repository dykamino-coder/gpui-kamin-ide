//! Журнал разделяет с основным файлом очередь записи, повторы и барьер завершения.
export interface StoreJournal<T> {
  load(state: T, bytes: Buffer | undefined): boolean
  schedule(checkpoint: () => void): void
  change(state: T, ids?: readonly string[]): void
  /** True if a journal write must be folded into a new snapshot. */
  checkpoint(): boolean
  append(state: T): Promise<void> | undefined
  snapshot(state: T): string
  saved(): Promise<void>
}
