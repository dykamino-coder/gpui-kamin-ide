/** What a caught value says to a person: its message, never its object. */
export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
