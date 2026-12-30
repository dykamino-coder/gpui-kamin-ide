// The engine's model list and the catalog answer shared by its drivers.
import type { NativeCapacity } from '../engine/native-capacity'

/** One model of an engine's selector list (the shape of the codex list). */
export interface EngineModel {
  /** Stable id of the entry (a model family for an engine with effort variants). */
  id: string
  /** The model id a pick sends with session:change-model. */
  model: string
  displayName: string
  description: string
  isDefault: boolean
  defaultReasoningEffort: string | null
  reasoningEfforts: string[]
  capacity?: NativeCapacity
  /** Font Awesome icon of the entry in the selector; absent: the engine's. */
  icon?: string
  /** The model id of each level, for an entry whose levels are variants of its
   *  id: a pick of another entry keeps the chat's level this way. */
  efforts?: Record<string, string>
}

/** ws `engine:models`: the list, or why the engine cannot run here. */
export interface EngineModelCatalog {
  models: EngineModel[]
  /** This server cannot run the engine (not installed, does not start). */
  unavailable?: string | null
  /** The engine's account is not signed in: the reason the chat shows. */
  signedOut?: string | null
  error?: string
}
