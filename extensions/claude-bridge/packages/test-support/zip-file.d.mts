/** What to write otherwise than a packer would: not compressed, or false facts. */
export interface ZipQuirks { stored?: boolean; flags?: number; mode?: number; size?: number; crc?: number }
export function zipFile(files: Record<string, string | [text: string, quirks: ZipQuirks]>): Buffer
