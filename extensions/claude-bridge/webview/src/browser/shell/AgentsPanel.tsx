import { AgentsToolPanel } from '../../components/agent-tiles/AgentsToolPanel'
import { PlanList } from '../../components/right-panel/PlanList'
import { TodoList } from '../../components/right-panel/TodoList'
import { PanelTabs } from '../../components/ui/PanelTabs'

export type AgentSection = 'agents' | 'plan' | 'todos'

// Selection is local to this window. The shared dock still moves as one unit.
export function AgentsPanel({ section, select }: { section: AgentSection; select: (next: AgentSection) => void }) {
  return <>
    <div class="ws-agent-sections">
      <PanelTabs<AgentSection> label="Agent views" active={section} onChange={select} tabs={[
        { key: 'agents', label: 'Agents' }, { key: 'plan', label: 'Plan' }, { key: 'todos', label: 'Todos' },
      ]} />
    </div>
    <div class="ws-agents">
      {section === 'agents' ? <AgentsToolPanel /> : section === 'plan' ? <PlanList /> : <TodoList />}
    </div>
  </>
}
