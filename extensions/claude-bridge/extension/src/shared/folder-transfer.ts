export const FOLDER_CHUNK_BYTES = 1024 * 1024
export const FOLDER_BATCH = 128
export interface FolderItem {
  path: string[]
  // Absent for an empty directory. Empty string means an empty file.
  data?: string
  offset?: number
}

export type FolderRequest =
  | { op: 'begin'; name: string }
  | { op: 'write'; id: string; items: FolderItem[] }
  | { op: 'finish' | 'abort'; id: string }
