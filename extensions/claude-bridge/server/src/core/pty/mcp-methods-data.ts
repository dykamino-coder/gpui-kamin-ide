import { codexToolCall, hookToolError } from '../hooks/codex-tool-hooks'
import { jsonRpcError, logMcpRequest } from './mcp-request'
import type { McpRequestContext } from './mcp-request-context'
import { matchesResourceTemplate } from './resource-template'
import { sendMcpCall } from './session-manager'

/** Asks the client host for a resource or a prompt. They have their own wire
 *  methods, although Codex exposes resource reads as tools: guard them too. */
async function readClientData(
  { session, sessionId, requestSignal, beforeTool }: McpRequestContext,
  name: string,
  wire: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const hooks = codexToolCall(session, name, input)
  const denied = hooks && (await beforeTool(hooks))
  if (denied) throw new Error(denied)
  let result: unknown
  try {
    result = await sendMcpCall(sessionId, wire, input, requestSignal)
  } catch (error) {
    const failure = hookToolError('Client MCP request failed')
    if (hooks && (await hooks.after(failure)) !== failure)
      throw new Error('Hook withheld the client MCP error.', { cause: error })
    throw error
  }
  if (hooks && (await hooks.after(result)) !== result) throw new Error('Hook withheld the client MCP result.')
  return result
}

export async function handleResourcesList(context: McpRequestContext): Promise<Response> {
  const { body, session, jsonResponse, jsonRpcResponse } = context

  logMcpRequest(session, 'resources/list', 'ok')
  return jsonResponse(
    jsonRpcResponse(body.id, {
      resources: session.registeredResources.map(({ uri, name, description, mimeType }) => ({
        uri,
        name,
        description,
        mimeType,
      })),
    }),
  )
}

export async function handleResourcesTemplatesList(context: McpRequestContext): Promise<Response> {
  const { body, session, jsonResponse, jsonRpcResponse } = context

  logMcpRequest(session, 'resources/templates/list', 'ok')
  return jsonResponse(
    jsonRpcResponse(body.id, {
      resourceTemplates: session.registeredResourceTemplates.map(({ uriTemplate, name, description, mimeType }) => ({
        uriTemplate,
        name,
        description,
        mimeType,
      })),
    }),
  )
}

export async function handleResourcesRead(context: McpRequestContext): Promise<Response> {
  const { body, session, jsonResponse, jsonRpcResponse } = context

  const params = body.params as { uri?: string } | undefined
  const resource = session.registeredResources.find((item) => item.uri === params?.uri)
  const template =
    !resource && typeof params?.uri === 'string'
      ? session.registeredResourceTemplates.find((item) => matchesResourceTemplate(item.uriTemplate, params.uri!))
      : undefined
  if (!resource && !template) {
    logMcpRequest(session, 'resources/read', 'error', 'resource not found')
    return jsonResponse(jsonRpcError(body.id, -32002, `Resource not found: ${params?.uri ?? '(no uri)'}`))
  }
  try {
    const result = await readClientData(
      context,
      'read_mcp_resource',
      '__bridge_mcp_resource_read',
      resource ? { uri: resource.uri } : { uri: params!.uri!, serverId: template!.serverId },
    )
    if (!result || typeof result !== 'object' || !Array.isArray((result as { contents?: unknown[] }).contents)) {
      throw new Error('External MCP server returned an invalid resources/read result')
    }
    logMcpRequest(session, 'resources/read', 'ok')
    return jsonResponse(jsonRpcResponse(body.id, result))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logMcpRequest(session, 'resources/read', 'error', message)
    return jsonResponse(jsonRpcError(body.id, -32002, message))
  }
}

export async function handlePromptsList(context: McpRequestContext): Promise<Response> {
  const { body, session, jsonResponse, jsonRpcResponse } = context

  logMcpRequest(session, 'prompts/list', 'ok')
  return jsonResponse(
    jsonRpcResponse(body.id, {
      prompts: session.registeredPrompts.map(({ name, description, arguments: args }) => ({
        name,
        description,
        arguments: args,
      })),
    }),
  )
}

export async function handlePromptsGet(context: McpRequestContext): Promise<Response> {
  const { body, session, jsonResponse, jsonRpcResponse } = context

  const params = body.params as { name?: string; arguments?: Record<string, unknown> } | undefined
  const prompt = session.registeredPrompts.find((item) => item.name === params?.name)
  if (!prompt) return jsonResponse(jsonRpcError(body.id, -32602, `Prompt not found: ${params?.name ?? '(no name)'}`))
  try {
    const result = await readClientData(context, 'prompts/get', '__bridge_mcp_prompt_get', {
      name: prompt.name,
      arguments: params?.arguments ?? {},
    })
    if (!result || typeof result !== 'object' || !Array.isArray((result as { messages?: unknown[] }).messages)) {
      throw new Error('External MCP server returned an invalid prompts/get result')
    }
    logMcpRequest(session, 'prompts/get', 'ok')
    return jsonResponse(jsonRpcResponse(body.id, result))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logMcpRequest(session, 'prompts/get', 'error', message)
    return jsonResponse(jsonRpcError(body.id, -32603, message))
  }
}
