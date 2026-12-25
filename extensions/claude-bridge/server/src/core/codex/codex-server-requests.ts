import { JsonRpcError, METHOD_NOT_FOUND } from './jsonrpc'

const DECLINED = 'Bridge does not let codex run this itself; Bridge tools are the only way to act.'

/**
 * Answers for codex→Bridge requests. Built-in exec/patch are already removed
 * by config; declining their approvals is the second line. An MCP server's
 * question that no chat card can take (CodexHost.answerRequest) and
 * request_user_input are declined, and Bridge
 * registers no dynamic tools (every tool is Bridge MCP, which survives resume).
 */
export function answerServerRequest(method: string): unknown {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: 'decline' }
    case 'execCommandApproval':
    case 'applyPatchApproval':
      return { decision: { denied: { rejection: DECLINED } } }
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null }
    case 'item/tool/call':
      return {
        success: false,
        contentItems: [{ type: 'inputText', text: 'No dynamic tools are registered by Bridge.' }],
      }
    default:
      throw new JsonRpcError(METHOD_NOT_FOUND, `${method} is not supported by Bridge`)
  }
}
