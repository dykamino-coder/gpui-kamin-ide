#!/usr/bin/env node
// Direct control of the local KaminIDE instance on KAMIN_PROBE_PORT.
// Native sessions persist across launches. A Bridge tab ID is local to one launch.
// Run from the repository with KAMIN_PROBE_PORT and KAMIN_PROBE_TOKEN set.
//   node scripts/bridge-chat.mjs ready  (wait for the active chat at startup and report its tabId)
//   node scripts/bridge-chat.mjs sessions
//   node scripts/bridge-chat.mjs activate SESSION_ID
//   node scripts/bridge-chat.mjs tabs
//   node scripts/bridge-chat.mjs reconnect TAB_ID
//   node scripts/bridge-chat.mjs wait TAB_ID
//   node scripts/bridge-chat.mjs model TAB_ID ENGINE MODEL
//   node scripts/bridge-chat.mjs switch TAB_ID ENGINE MODEL  (wait for a different engine and report timings)
//   node scripts/bridge-chat.mjs send TAB_ID < message.txt
//   node scripts/bridge-chat.mjs status
//   node scripts/bridge-chat.mjs entries TAB_ID
//   node scripts/bridge-chat.mjs stop TAB_ID
//   node scripts/bridge-chat.mjs timeline
// Except for switch, mutations acknowledge dispatch only. Verify tabs/status before the next call.
// wait samples current readiness, including the old turn until a send registers.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { requestProbe } from './probe-client.mjs';

const usage = 'node scripts/bridge-chat.mjs ready|status|tabs|sessions|timeline|activate SESSION_ID|model TAB_ID ENGINE MODEL|switch TAB_ID ENGINE MODEL|reconnect TAB_ID|wait TAB_ID|send TAB_ID < message.txt|stop TAB_ID|entries TAB_ID';

// Runs inside the chat. Keep the identity check and action in the same JS turn.
export function inChat(cmd, action, id, message) {
  if (action === 'tabs') return Promise.resolve(cmd.raw('listTabs')).then(tabs => {
    const { activeTabId } = cmd.state();
    return tabs.map(({ id, engine, model, status, retryAttempt, nextRetryAt }) =>
      ({ id, engine, model, status, retryAttempt, nextRetryAt, active: id === activeTabId }));
  });
  if (action === 'timeline') return cmd.timeline();
  const state = cmd.state();
  if (action === 'status') return state;
  if (!id || id !== state.activeTabId || id !== state.boundTabId || state.settling)
    throw new Error('Target chat is not active and bound');
  if (action === 'entries') return cmd.entries(10);
  if (action === 'reconnect') {
    const tab = cmd.tabs().find(t => t.id === id);
    if (tab?.status !== 'disconnected' || state.working || state.queued)
      throw new Error('Expected a disconnected chat without pending work');
    cmd.raw('reconnectTab', id);
    return { reconnectRequestedFor: id };
  }
  if (action === 'model') {
    const { engine, model } = message;
    if (state.busy || !state.promptReady || state.queued) throw new Error('Chat is not ready to switch');
    if (!engine || !model) throw new Error('Engine and model are required');
    if (typeof cmd.changeModel === 'function') cmd.changeModel(id, model, engine);
    else cmd.raw('changeModel', id, model, engine);
    return { requestedTab: id, engine, model };
  }
  if (action === 'send') {
    if (!message?.trim()) throw new Error('Empty message');
    if (state.busy || !state.promptReady || state.queued) throw new Error('Chat is not ready to send');
    return { submittedTo: cmd.send(message, id) };
  }
  if (action === 'stop') {
    if (!state.working) throw new Error('No active turn');
    cmd.stop();
    return { stopRequestedFor: id };
  }
  throw new Error('Unknown action');
}

// Runs in the same view as inChat. Subscribe before dispatch so even a synchronous
// refusal is observed. Never retry a mutation when the probe loses its reply.
async function switchInChat(cmd, invoke, id, choice) {
  const tab = (await invoke(cmd, 'tabs')).find(t => t.active && t.id === id);
  if (!tab) throw new Error('Target chat is not active');
  if (tab.engine === choice.engine) throw new Error('Already on this engine. Use model for an in-place change');
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  // The mirror can become actionable just before the server starts replay.
  // Resolve that race before subscribing to the destination's history.
  if (cmd.state().settling) {
    await cmd.waitFor(s => {
      if (s.activeTabId !== id) throw new Error('Active chat changed during replay');
      if (s.working || s.queued) throw new Error('Chat is not ready to switch');
      return s.boundTabId === id && !s.settling && s.promptReady && !s.busy;
    }, 3000);
    const source = (await invoke(cmd, 'tabs')).find(t => t.active && t.id === id);
    if (!source || source.engine !== tab.engine) throw new Error('Source chat changed during replay');
  }
  const expectHistory = cmd.state().entryCount > 0;
  let off, offHistory, timer, dispatchMs, sourceStartedMs, historyStartMs, historyDoneMs;
  try {
    offHistory = cmd.raw('onJsonlStatus', (target, status) => {
      if (target !== id) return;
      if (status?.compacted || (status?.status === 'watching' && status.replayComplete === false)) {
        historyStartMs ??= elapsed();
        historyDoneMs = undefined;
      }
      if (historyStartMs !== undefined && status?.replayComplete) historyDoneMs = elapsed();
    });
    const result = await new Promise((resolve, reject) => {
      off = cmd.raw('onSessionRestarted', (target, data) => {
        if (target !== id) return;
        if (data?.inPlace && data.engineNotice && !data.sessionId) return reject(new Error('Engine switch refused'));
        // A late session:started for the leaving engine shares this channel.
        if (data?.inPlace || !data?.engine) return;
        if (!data.engineSwitch && data.engine === tab.engine) {
          if (data.sessionId) sourceStartedMs ??= elapsed();
          return;
        }
        if (data.engine !== choice.engine || !data.sessionId) return reject(new Error('Unexpected engine restart'));
        resolve({ engine: data.engine, model: data.model, restartMs: elapsed(), server: data.engineSwitch });
      });
      timer = setTimeout(() => reject(new Error('No engine restart confirmation within 30 seconds')), Math.max(1, 30000 - elapsed()));
      invoke(cmd, 'model', id, choice);
      dispatchMs = elapsed();
    });
    const ready = await cmd.waitFor(s => {
      if (s.activeTabId !== id) throw new Error('Active chat changed during switch');
      if ((expectHistory || historyStartMs !== undefined) && historyDoneMs === undefined) return false;
      return s.boundTabId === id && !s.settling && !s.busy && s.promptReady && !s.queued;
    }, Math.max(1, 30000 - elapsed()));
    // A transient idle frame can precede the new CLI's first busy signal.
    // Keep the first actionable time separate from the probe's stability check.
    const readyMs = elapsed();
    const stable = await cmd.waitForIdle({ stableMs: 200, timeoutMs: Math.max(1, 30000 - readyMs) }, id);
    return { ...result, dispatchMs, sourceStartedMs, historyStartMs, historyDoneMs, readyMs,
      firstEntries: ready.entryCount, stableMs: elapsed(), entries: stable.entryCount };
  } finally {
    clearTimeout(timer);
    off?.();
    offHistory?.();
  }
}

function pendingPhase(s, target) {
  if (!s) return 'chat commands unavailable';
  if (!s.activeTabId) return 'no active tab';
  if (s.activeTabId !== target) return 'different active tab';
  if (s.retryAttempt) return 'Bridge reconnect';
  if (s.boundTabId !== target) return 'tab binding';
  if (s.replayPct != null) return 'history replay';
  if (s.mcpLoading) return 'MCP startup';
  if (s.settling) return 'history loading';
  if (s.compacting) return 'compaction';
  if (s.working) return 'turn in progress';
  if (!s.promptReady) return 'engine prompt';
  if (s.queued) return 'queued messages';
  return s.busy ? 'busy' : null;
}

export async function runChat(action, id, message, probe = requestProbe) {
  const ask = async (req, timeoutMs) => {
    const result = await probe(req, { timeoutMs });
    if (!result?.ok) throw new Error(result?.err ?? 'Probe failed');
    return result;
  };
  if (action === 'sessions' || action === 'activate') {
    const { result } = await ask({ cmd: 'hostReq', method: 'kamin:sessions:list' });
    if (action === 'sessions') return result.sessions.map(s => ({
      id: s.id, active: s.id === result.activeSessionId, open: s.open, engine: s.metadata?.bridge?.engine,
    }));
    if (!id || !result.sessions.some(s => s.id === id)) throw new Error('Unknown session');
    if (id !== result.activeSessionId) await ask({ cmd: 'emit', kind: 'activateSession', id });
    return { requestedSession: id };
  }
  if (action === 'switch') {
    if (!id || !message?.engine || !message.model) throw new Error(usage);
    const args = JSON.stringify([id, message]);
    const expr = `(${switchInChat.toString()})(window.bridgeCmd,${inChat.toString()},...${args})`;
    return (await ask({ cmd: 'wveval', id: 'claudeBridgeChat', expr, timeoutMs: 32000 }, 33000)).value;
  }
  const simple = ['ready', 'status', 'tabs', 'timeline'].includes(action);
  if (simple ? id !== undefined : !id || !['send', 'stop', 'entries', 'wait', 'model', 'reconnect'].includes(action))
    throw new Error(usage);
  const evaluate = async (expr, timeoutMs) =>
    (await ask({ cmd: 'wveval', id: 'claudeBridgeChat', expr }, timeoutMs)).value;
  if (action !== 'wait' && action !== 'ready') {
    const args = JSON.stringify([action, id, message]);
    return evaluate(`(${inChat.toString()})(window.bridgeCmd,...${args})`);
  }
  const query = action === 'ready' ? 'window.bridgeCmd?.state() ?? null' : 'window.bridgeCmd.state()';
  let phase = 'startup';
  const start = performance.now();
  let timing = {};
  // Sampling itself can stall. Charge that time to the probe, never to the
  // last observed engine state. Phase names are fixed and contain no chat data.
  const phaseMs = {};
  let probeMs = 0, maxProbeMs = 0, last = 0;
  const elapsed = () => Math.round(performance.now() - start);
  while (performance.now() - start < 30000) {
    let s, unavailable;
    const before = elapsed();
    phaseMs[phase] = (phaseMs[phase] ?? 0) + before - last;
    try {
      s = await evaluate(query, Math.max(1, 30000 - (performance.now() - start)));
    } catch (error) {
      if (action !== 'ready' || !/^(view is not live$|connect ECONNREFUSED 127\.0\.0\.1:)/.test(error.message)) throw error;
      unavailable = error.message === 'view is not live' ? 'chat webview unavailable' : 'IDE probe unavailable';
    }
    const ms = elapsed();
    const duration = ms - before;
    probeMs += duration;
    maxProbeMs = Math.max(maxProbeMs, duration);
    last = ms;
    if (action === 'ready' && s?.activeTabId !== timing.tabId) timing = { tabId: s?.activeTabId };
    const target = id ?? timing.tabId;
    phase = unavailable ?? pendingPhase(s, target);
    if (target && s?.activeTabId === target && s.boundTabId === target) {
      timing.boundMs ??= ms;
      if (s.settling) delete timing.settledMs;
      else timing.settledMs ??= ms;
      if (!phase)
        return { ...timing, readyMs: ms, entries: s.entryCount, phaseMs, probeMs, maxProbeMs };
    } else {
      delete timing.boundMs;
      delete timing.settledMs;
    }
    await new Promise(resolve => setTimeout(resolve, s ? 30 : 80));
  }
  throw new Error(`Target tab did not become ready within 30 seconds (waiting for ${phase})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , action, id, engine, model, extra] = process.argv;
    const pick = action === 'model' || action === 'switch';
    if (extra !== undefined || (pick ? !engine || !model : engine !== undefined)) throw new Error(usage);
    if (action === 'send' && (!id || process.stdin.isTTY)) throw new Error(usage);
    const message = action === 'send' ? readFileSync(0, 'utf8') : pick ? { engine, model } : undefined;
    console.log(JSON.stringify(await runChat(action, id, message)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
