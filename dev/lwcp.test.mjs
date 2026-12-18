import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { lwcpGetCommand, parseLwcpLine, createStateTracker, normalizeLwcpBinding, lwcpLabel, channelsOf, resolveLwcp } from '../src/trigger/index.js';
import { createLwcpClient, POLL_MS, SILENT_MS } from '../src/lwcp-client.js';
import { defaults, sanitizeSettings } from '../src/schema.js';

test('the request and the answer of the console', () => {
  assert.equal(lwcpGetCommand(2), 'GET FaCH#2 ON_State\r\n');
  assert.deepEqual(parseLwcpLine('INDI FaCH#1 ON_State=ON'), { channel: 1, state: 'on' });
  assert.deepEqual(parseLwcpLine('indi fach#12 on_state = off\r'), { channel: 12, state: 'off' });
  for (const bad of ['', 'INDI FaCH#1 ON_State=MAYBE', 'INDI FaCH#0 ON_State=ON', 'INDI FaCH#100 ON_State=ON', 'INDI FaCH#1 Level=-20', 'GET FaCH#1 ON_State', 'OK', null, undefined, 7]) assert.equal(parseLwcpLine(bad), null, String(bad));
});

test('the tracker: the first answer starts nothing, a different one is a change', () => {
  const t = createStateTracker();
  assert.equal(t.update(1, 'on'), null); // already open when we connected
  assert.equal(t.update(1, 'on'), null);
  assert.deepEqual(t.update(1, 'off'), { channel: 1, state: 'off' });
  assert.deepEqual(t.update(1, 'on'), { channel: 1, state: 'on' });
  assert.equal(t.update(2, 'off'), null); // another channel has its own memory
  t.forget(1);
  assert.equal(t.update(1, 'off'), null);
  t.reset();
  assert.equal(t.get(2), undefined);
});

test('bindings, labels and the channels to ask about', () => {
  assert.deepEqual(normalizeLwcpBinding({ channel: 3, state: 'on', extra: 1 }), { channel: 3, state: 'on' });
  for (const bad of [null, {}, { channel: 0, state: 'on' }, { channel: 100, state: 'on' }, { channel: 1.5, state: 'on' }, { channel: 1, state: 'mute' }, 'x']) assert.equal(normalizeLwcpBinding(bad), null);
  assert.equal(lwcpLabel({ channel: 2, state: 'off' }), 'Channel 2 · off');
  assert.equal(lwcpLabel({ channel: 2, state: 'off' }, { channel: 'Canale', on: 'acceso', off: 'spento' }), 'Canale 2 · spento');
  assert.deepEqual(channelsOf({ start: { channel: 2, state: 'on' }, stop: { channel: 2, state: 'off' }, reset: { channel: 1, state: 'on' }, next: null, bogus: { channel: 9, state: 'on' } }), [1, 2]);
  assert.deepEqual(channelsOf(null), []);
});

test('what a change means: a fader that opens starts and closes stops, in either mode', () => {
  const b = { toggle: { channel: 1, state: 'on' }, start: { channel: 2, state: 'on' }, stop: { channel: 2, state: 'off' }, reset: { channel: 3, state: 'on' } };
  assert.equal(resolveLwcp('toggle', b, { channel: 1, state: 'on' }).action, 'toggle');
  assert.equal(resolveLwcp('toggle', b, { channel: 1, state: 'off' }), null);
  assert.equal(resolveLwcp('toggle', b, { channel: 2, state: 'on' }), null);
  assert.equal(resolveLwcp('separate', b, { channel: 2, state: 'on' }).action, 'start');
  assert.equal(resolveLwcp('separate', b, { channel: 2, state: 'off' }).action, 'stop');
  assert.equal(resolveLwcp('separate', b, { channel: 1, state: 'on' }), null);
  assert.equal(resolveLwcp('toggle', b, { channel: 3, state: 'on' }).action, 'reset');
  assert.equal(resolveLwcp('toggle', null, { channel: 1, state: 'on' }), null);
});

test('settings: off by default, port 4010, values checked, a missing address keeps it off', () => {
  const d = defaults().lwcp;
  assert.equal(d.enabled, false);
  assert.equal(d.tcpPort, 4010);
  assert.ok(Object.values(d.bindings).every((v) => v === null));
  const s = sanitizeSettings({ lwcp: { enabled: true, host: '', tcpPort: 0, bindings: { toggle: { channel: 500, state: 'on' }, reset: { channel: 4, state: 'off' } } } });
  assert.equal(s.lwcp.enabled, false);
  assert.equal(s.lwcp.tcpPort, 1);
  assert.equal(s.lwcp.bindings.toggle, null);
  assert.deepEqual(s.lwcp.bindings.reset, { channel: 4, state: 'off' });
  const on = sanitizeSettings({ lwcp: { enabled: true, host: 'console.local' } });
  assert.equal(on.lwcp.enabled, true);
  const kept = sanitizeSettings({ lwcp: { bindings: { start: { channel: 1, state: 'on' } } } }, on);
  assert.equal(kept.lwcp.host, 'console.local');
  assert.equal(sanitizeSettings({ lwcp: { bindings: { start: null } } }, kept).lwcp.bindings.start, null);
  assert.equal(sanitizeSettings({ gpio: { enabled: false } }, kept).lwcp.host, 'console.local'); // the other source does not touch it
});

// ---- the client against a real local server that plays the console ----
function fakeConsole(states) {
  return new Promise((resolve) => {
    const asked = [];
    const sockets = new Set();
    const server = net.createServer((sock) => {
      sockets.add(sock);
      sock.setEncoding('utf8');
      let buf = '';
      sock.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.search(/\r?\n/)) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i).replace(/^\r?\n/, '');
          asked.push(line);
          const m = /^get FaCH#(\d+) ON_State$/i.exec(line);
          if (m && states[m[1]]) sock.write(`INDI FaCH#${m[1]} ON_State=${states[m[1]]}\r\n`);
        }
      });
      sock.on('close', () => sockets.delete(sock));
      sock.on('error', () => {});
    });
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, asked, states, sockets, close: () => { for (const s of sockets) s.destroy(); server.close(); } }));
  });
}
const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };

test('the client asks only about the channels in use, reports only changes, and sends nothing else', async () => {
  const dev = await fakeConsole({ 1: 'ON', 2: 'OFF', 5: 'OFF' });
  const changes = [];
  const states = [];
  const c = createLwcpClient({ host: '127.0.0.1', tcpPort: dev.port, channels: [1, 2], onChange: (x) => changes.push(x), onStatus: (s) => states.push(s.state) });
  c.start();
  await until(() => dev.asked.length >= 2);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(changes, []); // channel 1 was already on: nothing starts
  assert.ok(states.includes('connected'));
  dev.states[2] = 'ON';
  await until(() => changes.length === 1);
  assert.deepEqual(changes[0], { channel: 2, state: 'on' });
  dev.states[2] = 'OFF';
  dev.states[1] = 'OFF';
  await until(() => changes.length === 3);
  assert.deepEqual(changes.slice(1).sort((a, b) => a.channel - b.channel), [{ channel: 1, state: 'off' }, { channel: 2, state: 'off' }]);
  assert.ok(dev.asked.every((l) => /^GET FaCH#[12] ON_State$/.test(l)), [...new Set(dev.asked)].join('|')); // channel 5 never asked, no other command
  c.setChannels([5]);
  await until(() => dev.asked.some((l) => l.includes('#5')));
  c.stop();
  assert.equal(states.at(-1), 'stopped');
  dev.close();
});

test('a console that does not answer is reported as silent, and a dropped connection is retried', async () => {
  let t = 1000;
  const timers = [];
  const dev = await fakeConsole({}); // answers nothing
  const states = [];
  const ticks = [];
  const c = createLwcpClient(
    { host: '127.0.0.1', tcpPort: dev.port, channels: [1], onStatus: (s) => states.push(s.state) },
    { now: () => t, setTick: (fn) => { ticks.push(fn); return ticks.length; }, clearTick: () => {}, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} }
  );
  c.start();
  await until(() => ticks.length === 1);
  t += SILENT_MS + 1;
  ticks[0]();
  assert.ok(states.includes('silent'));
  for (const s of dev.sockets) s.destroy(); // the console drops the connection
  await until(() => states.includes('waiting'));
  assert.equal(timers[0].ms, 2000);
  timers[0].fn();
  await until(() => states.filter((s) => s === 'connecting').length === 2);
  assert.equal(POLL_MS, 500);
  c.stop();
  dev.close();
});
