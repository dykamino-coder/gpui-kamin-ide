// The browser transfers individual uploads and downloads through the workspace host.
const fileMiB = 8
export const BROWSER_FILE_BYTES = fileMiB * 1024 * 1024
export const BROWSER_UPLOAD_ERROR = `Upload exceeds the ${fileMiB} MiB per-file limit`
export const BROWSER_DOWNLOAD_ERROR = `Download exceeds the ${fileMiB} MiB per-file limit`
