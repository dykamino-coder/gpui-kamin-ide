// The render models of this page's chats; the rules are the client library's.
import { RenderModels } from '@kamin/bridge-client/chat-view'
import { prependedSince } from './jsonl-structure'

const models = new RenderModels(prependedSince)

export const getRenderModel = models.get.bind(models)
export const dropRenderModelCache = models.drop.bind(models)
export const getToolResults = models.results.get.bind(models.results)
export const dropToolResults = models.results.drop.bind(models.results)