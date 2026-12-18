import { useBridge } from '../../hooks/useBridge'
import { DownloadJsonlButton } from '../chat-header/DownloadJsonlButton'
import type { JSX } from 'preact'
import { useState, useEffect, useMemo, useRef } from 'preact/hooks'
import { segmentIndexByTab } from '../../signals/all-segments'
import { createAgentTree, parseAgentEntriesInto } from '../../hooks/useAgentTree'
import { adoptChildIndex } from '../../hooks/child-agents'
import { tabAgentTrees, tabAgentHistory, agentIdentity, agentEntriesWithLive, agentTranscriptDownloadId, agentTranscriptSelection, type AgentInfo } from '../../signals/agents'
import { partitionAgents, type PartitionSide, type TeamView } from '../../signals/agent-partition'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { activeTabId, tabs } from '../../signals/tabs'
import { JsonlEntry } from '../jsonl-viewer/JsonlEntry'
import { PanelTabs } from '../ui/PanelTabs'
import type { JsonlEntryData } from '../../types/jsonl'
import styles from './AgentsToolPanel.module.css'

/** Human label for an agent status — `terminated` reads as "kicked" (the lead
 *  shut it down) to distinguish it from a natural `done`. */
const STATUS_LABEL: Record<AgentInfo['status'], string> = {
  running: 'running', done: 'done', error: 'error', stopped: 'stopped', terminated: 'kicked',
}

type PanelView = { tab: 'active' | 'completed'; selected?: string }

/** The Agents tool panel (claudeBridgeAgentsView). A browser for the session's
 *  teammates/subagents rendered as a TREE: each TEAM is a group over its member
 *  rows, plus standalone agents. `Active` and `Completed` are the two sides of
 *  ONE lifecycle partition (`partitionAgents`): every agent is on exactly one
 *  side, a terminal agent moves to `Completed` the moment its status changes,
 *  and each badge equals the rows its tab renders. The 5 s cleanup that moves
 *  finished agents from the tree into history changes storage only — the
 *  partition reads both. Clicking a row reads its chat inline (Back returns). */
export function AgentsToolPanel(): JSX.Element {
  const tabId = activeTabId.value
  const tree = tabId ? tabAgentTrees.value.get(tabId) : undefined
  const history = (tabId ? tabAgentHistory.value.get(tabId) : undefined) ?? []
  const { agentRows: rows, childAgents } = (tabId && segmentIndexByTab.value.get(tabId)) || {}
  const archived = useMemo(() => {
    if (!rows?.length) return []
    const snapshot = createAgentTree()
    parseAgentEntriesInto(snapshot, rows)
    if (childAgents) adoptChildIndex(snapshot, childAgents) // finished children at any depth
    // A receipt alone cannot prove the child is still running after a restart.
    return [...snapshot.pendingAgentCalls.values()].filter(agent => agent.status !== 'running').reverse()
  }, [rows, childAgents])
  const partition = partitionAgents(tree, archived.length ? [...history, ...archived] : history)

  const bridge = useBridge()
  const [views, setViews] = useState(() => new Map<string, PanelView>())
  useEffect(() => bridge.onTabClosed?.((id: string) => {
    setViews(current => {
      if (!current.has(id)) return current
      const next = new Map(current)
      next.delete(id)
      return next
    })
  }), [bridge])
  const { tab = 'active', selected } = (tabId && views.get(tabId)) || {}
  const save = (view: PanelView) => {
    if (tabId) setViews(current => new Map(current).set(tabId, view))
  }
  if (selected) {
    const matches = (agent: AgentInfo) => agentIdentity(agent) === selected
    for (const side of [partition.active, partition.completed]) {
      let info = side.solo.find(matches)
      for (const team of side.teams) {
        if (info) break
        info = team.members.find(matches)
      }
      if (info) return <AgentReader key={tabId} info={info} onBack={() => save({ tab })} />
    }
  }

  if (partition.active.count === 0 && partition.completed.count === 0) {
    return (
      <div class={styles.empty}>
        <span class={styles.emptyHint}>Teammates spawned in this session appear here — click one to read its chat.</span>
      </div>
    )
  }

  const open = (agent: AgentInfo) => save({ tab, selected: agentIdentity(agent) })
  const side = tab === 'active' ? partition.active : partition.completed

  return (
    <div style="display:flex;flex-direction:column;height:100%">
      <PanelTabs
        active={tab}
        onChange={tab => save({ tab })}
        tabs={[
          { key: 'active', label: 'Active', count: partition.active.count },
          { key: 'completed', label: 'Completed', count: partition.completed.count },
        ]}
      />
      <div class={styles.tree} style="flex:1;overflow-y:auto">
        {side.count === 0
          ? <div class={styles.tabEmpty}>{tab === 'active' ? 'No active agents.' : 'Nothing completed yet.'}</div>
          : <SideRows side={side} onOpen={open} />}
      </div>
    </div>
  )
}

/** Children spawned by another agent on the same side, by parent id: they are
 *  drawn under that parent, at any depth, instead of as roots. */
function childrenOf(side: PartitionSide): Map<string, AgentInfo[]> {
  const all = [...side.teams.flatMap((team) => team.members), ...side.solo]
  const ids = new Set(all.map((a) => a.id))
  const kids = new Map<string, AgentInfo[]>()
  for (const a of all) if (a.parentId && a.parentId !== a.id && ids.has(a.parentId)) kids.set(a.parentId, [...(kids.get(a.parentId) ?? []), a])
  return kids
}

type Branch = { kids: Map<string, AgentInfo[]>; onOpen: (agent: AgentInfo) => void }
function AgentBranch({ agent, depth, tree, seen }: { agent: AgentInfo; depth: number; tree: Branch; seen: Set<string> }): JSX.Element | null {
  if (seen.has(agent.id)) return null
  seen.add(agent.id)
  return (
    <>
      <AgentRow agent={agent} depth={depth} onClick={() => { tree.onOpen(agent) }} />
      {(tree.kids.get(agent.id) ?? []).map((kid) => <AgentBranch key={agentIdentity(kid)} agent={kid} depth={depth + 1} tree={tree} seen={seen} />)}
    </>
  )
}

function SideRows({ side, onOpen }: { side: PartitionSide; onOpen: (agent: AgentInfo) => void }): JSX.Element {
  const kids = childrenOf(side)
  const nested = new Set([...kids.values()].flat())
  const tree = { kids, onOpen }
  const seen = new Set<string>()
  const solo = side.solo.filter((a) => !nested.has(a))
  return (
    <>
      {side.teams.map((team) => <TeamGroup key={`team:${team.name}`} team={team} tree={tree} nested={nested} seen={seen} />)}
      {solo.length > 0 && (
        <div class={styles.section}>
          {solo.map((a) => <AgentBranch key={agentIdentity(a)} agent={a} depth={0} tree={tree} seen={seen} />)}
        </div>
      )}
    </>
  )
}

function TeamGroup({ team, tree, nested, seen }: { team: TeamView; tree: Branch; nested: Set<AgentInfo>; seen: Set<string> }): JSX.Element {
  const running = team.members.filter((m) => m.status === 'running').length
  const badge = team.status === 'disbanded'
    ? 'disbanded'
    : running > 0 ? `${running} live` : `${team.members.length} finished`
  return (
    <div class={styles.teamGroup}>
      <div class={styles.teamHeader} title={team.description || team.name}>
        <i class="fas fa-users" style="font-size:11px;flex-shrink:0" aria-hidden="true" />
        <span class={styles.teamName}>{team.name}</span>
        <span class={`${styles.badge} ${team.status === 'disbanded' ? styles.disbanded : ''}`}>{badge}</span>
      </div>
      {team.members.length === 0
        ? <div class={styles.teamEmpty}>no members</div>
        : team.members.filter((a) => !nested.has(a)).map((a) => <AgentBranch key={agentIdentity(a)} agent={a} depth={1} tree={tree} seen={seen} />)}
    </div>
  )
}

function AgentRow({ agent, depth, onClick }: { agent: AgentInfo; depth: number; onClick: () => void }): JSX.Element {
  return (
    <button
      type="button"
      class={`${styles.row} ${depth ? styles.nested : ''}`}
      style={depth > 1 ? `margin-left:${12 * depth}px` : undefined}
      onClick={onClick}
      title={`${agent.name}${agent.agentType ? ` · ${agent.agentType}` : ''}${agent.model ? ` · ${agent.model}` : ''} — ${STATUS_LABEL[agent.status]}${agent.endReason ? `: ${agent.endReason}` : ''}`}
    >
      <span class={`${styles.dot} ${styles[agent.status]}`} aria-hidden="true" />
      <span class={styles.name}>{agent.name}</span>
      {agent.agentType && agent.agentType !== agent.name && <span class={styles.type}>{agent.agentType}</span>}
      {agent.model && <span class={styles.type}>{agent.model}</span>}
      <span class={`${styles.status} ${styles[agent.status]}`}>{STATUS_LABEL[agent.status]}</span>
    </button>
  )
}

function AgentReader({ info, onBack }: { info: AgentInfo; onBack: () => void }): JSX.Element {
  const name = info.name
  const tabId = activeTabId.value
  // Subscribe to the main store so the live streaming stub repaints as it flushes.
  void (tabId ? jsonlEntriesByTab.value.get(tabId)?.length : 0)
  const downloadId = agentTranscriptDownloadId(tabId, name, info.agentType, info.agentId, info.id)
  const entries = agentEntriesWithLive(tabId, name, info.agentType, info.agentId ?? downloadId, info.teamName, info.id) as JsonlEntryData[]
  const bridge = useBridge()
  // The server streams a subagent's file only to a reader that names it.
  const selection = agentTranscriptSelection(downloadId, info.id)
  const [attempt, retry] = useState(0)
  const [delayed, setDelayed] = useState(false)
  const waiting = entries.length === 0 && !!(tabId && selection && bridge.selectSubagent)
  useEffect(() => {
    setDelayed(false)
    if (!waiting) return
    const timer = setTimeout(() => setDelayed(true), 10_000)
    return () => clearTimeout(timer)
  }, [waiting, tabId, selection, attempt])
  useEffect(() => {
    if (!tabId || !selection) return
    bridge.selectSubagent?.(tabId, selection)
    // The agent's chat lives on the server: a chat restored after a restart
    // (not attached yet) attaches now, as typing in it does; the host sends
    // the selection again once it is connected.
    if (tabs.peek().find((t) => t.id === tabId)?.dormant) bridge.warmSession(tabId)
    return () => bridge.selectSubagent?.(tabId, null)
  }, [bridge, tabId, selection, attempt])

  const bodyRef = useRef<HTMLDivElement | null>(null)
  const prevLenRef = useRef(0)
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    if (entries.length > prevLenRef.current) {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      if (atBottom) el.scrollTop = el.scrollHeight
    }
    prevLenRef.current = entries.length
  }, [entries.length])

  return (
    <div class={styles.reader}>
      <div class={styles.readerHeader}>
        <button type="button" class={styles.back} onClick={onBack}>
          <i class="fas fa-arrow-left" aria-hidden="true" />
          <span>Agents</span>
        </button>
        <span class={styles.readerTitle} title={name}>{name}</span>
        <span class={styles.windowLabel} title="The reader keeps a bounded recent window; export includes full history.">Recent messages</span>
        {tabId && downloadId && <DownloadJsonlButton label="Download full agent transcript" onDownload={() => bridge.downloadJsonl(tabId, downloadId)} />}
        {info?.status && <span class={`${styles.status} ${styles[info.status]}`}>{STATUS_LABEL[info.status]}</span>}
      </div>
      <div class={styles.readerBody} ref={bodyRef}>
        {entries.length === 0
          ? <div class={styles.empty}>
              <span role="status" class={styles.emptyHint}>
                {!waiting ? 'No messages from this agent yet.' : delayed ? 'No messages received yet.' : 'Loading agent history…'}
              </span>
              {waiting && delayed && <button type="button" class={styles.back} onClick={() => retry(n => n + 1)}>
                <i class="fas fa-rotate-right" aria-hidden="true" /> Retry
              </button>}
            </div>
          : entries.map((entry, i) => <JsonlEntry key={i} entry={entry} transcriptScope="agent" />)}
      </div>
    </div>
  )
}
