// Справка и чаты используют результат одной проверки исполняемых файлов.
import { ipcMain } from '@kaminide/host-compat'
import { HostToolCatalog, probeHostDeclaration, type HostTraits } from '../mcp/host-declaration'

export type { HostTraits }

export function registerHostTools(traits: HostTraits) {
  const tools = new HostToolCatalog(async () => {
    const { getRegisteredTools } = await import('../mcp/tool-registry')
    return probeHostDeclaration(getRegisteredTools(), traits)
  })
  ipcMain.handle('tools:available', async () => {
    await tools.prepare()
    return tools.current?.tools ?? null
  })
  return tools
}
