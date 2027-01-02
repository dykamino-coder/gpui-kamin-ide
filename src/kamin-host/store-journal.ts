//! Журнал разделяет с основным файлом очередь записи, повторы и барьер завершения.
export interface StoreJournal<T> {
  load(state: T, bytes: Buffer | undefined): boolean
  schedule(checkpoint: () => void): void
  change(state: T, ids?: readonly string[]): void
  checkpoint(): void
  append(state: T): Promise<void> | undefined
  snapshot(state: T): string
  saved(): Promise<void>
}
