// The connection to the device (TCP, LWRP). Read only: it sends "ADD GPI" or "ADD GPO" and listens; it never sends
// LOGIN or any command that changes the device. If the connection drops it tries again, waiting longer each time
// (2 s up to 30 s). The decisions about the lines are in src/trigger/lwrp.js.
import net from 'node:net';
import { parseGpioLine, changesOf, createLineSplitter } from './trigger/lwrp.js';

export const RETRY_MS = [2000, 4000, 8000, 15000, 30000];

// opts: { host, tcpPort, kind: 'GPI'|'GPO', port, onChange({pin, edge}), onStatus({state, detail}) }
//   state: 'connecting' | 'connected' | 'waiting' (retry pending) | 'stopped'
// deps (for tests): { connect(port, host) -> socket, setTimer, clearTimer }
export function createLwrpClient(opts, deps = {}) {
  const connect = deps.connect || ((port, host) => net.connect({ port, host }));
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  let socket = null;
  let timer = null;
  let attempt = 0;
  let stopped = true;
  let gotLine = false;
  const split = createLineSplitter();
  const status = (state, detail = '') => opts.onStatus?.({ state, detail });

  function scheduleRetry(detail) {
    if (stopped) return;
    const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
    attempt += 1;
    status('waiting', detail);
    timer = setTimer(open, wait);
  }

  function open() {
    if (stopped) return;
    status('connecting');
    split.reset();
    gotLine = false;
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
      status('connected');
      s.write(`ADD ${opts.kind}\r\n`); // upper case: the device wants it
    });
    s.on('data', (chunk) => {
      for (const line of split.push(chunk)) {
        const p = parseGpioLine(line);
        if (!p) continue;
        gotLine = true;
        if (p.kind !== opts.kind || p.port !== opts.port) continue;
        for (const c of changesOf(p)) opts.onChange?.(c);
      }
    });
    let ended = false;
    const lost = (detail) => {
      if (ended || socket !== s) return;
      ended = true;
      socket = null;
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
    stop() {
      stopped = true;
      clearTimer(timer);
      timer = null;
      const s = socket;
      socket = null;
      s?.destroy?.();
      status('stopped');
    },
    get gotLine() { return gotLine; }
  };
}
