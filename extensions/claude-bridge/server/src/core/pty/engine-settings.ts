// The model and effort of a chat, as the core and an engine's driver exchange them.

/** A model or effort the user picked in a running chat. `exact`: the user named
 *  this very model, so its own effort variant wins over the chat's effort. */
export type SettingsChange = { model: string; exact?: boolean } | { effort: string }

/** What a stopped chat goes on with; absent: nothing on disk says. */
export interface ResumeSettings {
  model?: string | undefined
  effort?: string | undefined
}

export type SettingsOutcome =
  /** Applied in place: `session.model` and `session.effort` hold the new values. */
  | { kind: 'applied' }
  /** The engine takes these only at launch: the core restarts it with them. */
  | { kind: 'restart'; model: string | null; effort: string | null }
  /** Not applied; the reason is shown to the user. */
  | { kind: 'refused'; reason: string }
