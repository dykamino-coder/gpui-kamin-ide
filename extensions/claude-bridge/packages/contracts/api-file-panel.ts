/** The file panel: its terminals, file viewer and project tree. */
export interface FilePanelApi {
  // ─── FilePanel terminal (PTY) ────────────────────────
  shellsList(): Promise<
    Array<{
      id: string
      label: string
      command: string
      args: string[]
      icon?: string
    }>
  >
  ptySpawn(opts: { shellId?: string; cwd: string; cols: number; rows: number; tabId?: string }): Promise<{
    ptyId: string
    profile: {
      id: string
      label: string
      command: string
      args: string[]
      icon?: string
    }
  }>
  ptyWrite(ptyId: string, data: string): void
  ptyResize(ptyId: string, cols: number, rows: number): void
  ptyKill(ptyId: string): void
  onPtyData(callback: (e: { ptyId: string; data: string }) => void): () => void
  onPtyExit(callback: (e: { ptyId: string; exitCode: number; signal?: number }) => void): () => void
  // ─── FilePanel file viewer ───────────────────────────
  fileViewerRead(filePath: string): Promise<{ content: string; mtimeMs: number; size: number }>
  fileViewerReadBinary(filePath: string): Promise<{ base64: string; mtimeMs: number; size: number }>
  fileViewerWrite(filePath: string, content: string, expected?: { content: string; mtimeMs: number; size: number }): Promise<{ mtimeMs: number; size: number }>
  fileViewerWatch(filePath: string): void
  fileViewerUnwatch(filePath: string): void
  onFileViewerExternalChange(callback: (e: { path: string; content: string; mtimeMs: number }) => void): () => void
  // ─── FilePanel project tree ──────────────────────────
  fileTreeListDir(dir: string): Promise<
    Array<{
      name: string
      path: string
      isDir: boolean
      mtimeMs: number
      size: number
    }>
  >
  fileTreeRename(oldPath: string, newPath: string): Promise<{ mtimeMs: number; size: number }>
  fileTreeWatch(root: string): void
  fileTreeUnwatch(root: string): void
  onFileTreeChange(callback: (e: { root: string; changedDir: string; changedPath?: string }) => void): () => void
}
