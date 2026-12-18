// The connection to the console (TCP, LWCP). Read only: every POLL_MS it asks for the state of the channels in use
// ("GET FaCH#n ON_State") and listens; it sends nothing else. If the connection drops it tries again, waiting longer each
// time (2 s up to 30 s). The decisions about the lines are in src/trigger/lwcp.js.
import net from 'node:net';
import { lwcpGetCommand, parseLwcpLine, createStateTracker } from './trigger/lwcp.js';
import { createLineSplitter } from './trigger/lwrp.js';

export const POLL_MS = 500;
export const SILENT_MS = 4000; // connected but no valid answer for this long: say so
export const RETRY_MS = [2000, 4000, 8000, 15000, 30000];

// opts: { host, tcpPort, channels: [n…], onChange({channel, state}), onStatus({state, detail}) }
//   state: 'connecting' | 'connected' | 'silent' (connected, no answer) | 'waiting' (retry pending) | 'stopped'
// deps (for tests): { connect(port, host) -> socket, setTimer, clearTimer, setTick, clearTick, now }
export function createLwcpClient(opts, deps = {}) {
  const connect = deps.connect || ((port, host) => net.connect({ port, host }));
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  const setTick = deps.setTick || setInterval;
  const clearTick = deps.clearTick || clearInterval;
  const now = deps.now || (() => Date.now());
  let channels = [...(opts.channels || [])];
  let socket = null;
  let retry = null;
  let tick = null;
  let attempt = 0;
  let stopped = true;
  let lastAnswer = 0;
  let connectedAt = 0;
  let shown = '';
  const split = createLineSplitter();
  const tracker = createStateTracker();
  const status = (state, detail = '') => {
    if (state === shown && state !== 'waiting') return;
    shown = state;
    opts.onStatus?.({ state, detail });
  };

  function poll() {
    if (!socket) return;
    for (const c of channels) socket.write(lwcpGetCommand(c));
    if (channels.length && now() - Math.max(lastAnswer, connectedAt) > SILENT_MS) status('silent');
  }

  function scheduleRetry(detail) {
    if (stopped) return;
    const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
    attempt += 1;
    shown = '';
    status('waiting', detail);
    retry = setTimer(open, wait);
  }

  function open() {
    if (stopped) return;
    shown = '';
    status('connecting');
    split.reset();
    tracker.reset();
    lastAnswer = 0;
    let s;
    try {
      s = connect(opts.tcpPort, opts.host);
    } catch (err) {
      scheduleRetry(err?.code || 'error');
      return;
    }
    socket = s;
    s.setEncoding?.('utf8');
    s.setKeepAlive?.(true, 10000);
    s.on('connect', () => {
      attempt = 0;
      connectedAt = now();
      status('connected');
      poll();
      tick = setTick(poll, POLL_MS);
    });
    s.on('data', (chunk) => {
      for (const line of split.push(chunk)) {
        const p = parseLwcpLine(line);
        if (!p || !channels.includes(p.channel)) continue;
        lastAnswer = now();
        status('connected');
        const change = tracker.update(p.channel, p.state);
        if (change) opts.onChange?.(change);
      }
    });
    let ended = false;
    const lost = (detail) => {
      if (ended || socket !== s) return;
      ended = true;
      socket = null;
      clearTick(tick);
      tick = null;
      s.destroy?.();
      scheduleRetry(detail);
    };
    s.on('error', (err) => lost(err?.code || 'error'));
    s.on('close', () => lost('closed'));
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      attempt = 0;
      open();
    },
    // The channels in use changed (an assignment was edited): no new connection, the next request asks about the new list.
    setChannels(list) {
      const next = [...list];
      for (const c of channels) if (!next.includes(c)) tracker.forget(c);
      channels = next;
    },
    stop() {
      stopped = true;
      clearTimer(retry);
      retry = null;
      clearTick(tick);
      tick = null;
      const s = socket;
      socket = null;
      s?.destroy?.();
      shown = '';
      status('stopped');
    }
  };
}
