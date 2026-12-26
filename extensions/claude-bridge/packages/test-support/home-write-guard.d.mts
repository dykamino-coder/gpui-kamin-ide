export function installHomeWriteGuard(
  realHome: string,
  isolatedHome: string,
  onViolation?: (error: Error) => void,
): () => void
