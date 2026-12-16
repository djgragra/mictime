import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { parseGpioLine, changesOf, createLineSplitter, normalizeGpioBinding, resolveGpio, gpioLabel, cleanHost } from '../src/trigger/index.js';
import { createLwrpClient } from '../src/lwrp-client.js';
import { defaults, sanitizeSettings } from '../src/schema.js';

test('lines of the protocol: state lines are parsed, everything else is ignored', () => {
  assert.deepEqual(parseGpioLine('GPO 1 hHhlh'), { kind: 'GPO', port: 1, pins: 'hHhlh' });
  assert.deepEqual(parseGpioLine('gpi 16 lllll\r'), { kind: 'GPI', port: 16, pins: 'lllll' });
  for (const bad of ['BEGIN', 'END', '', 'GPO 0 hhhhh', 'GPO x hhhhh', 'GPO 1 hhzhh', 'GPO 1 CMD:"a b"', 'ERROR 5', null, undefined, 42]) assert.equal(parseGpioLine(bad), null, String(bad));
});

test('only the pins written in capitals changed; L = closed (active low), H = open', () => {
  assert.deepEqual(changesOf(parseGpioLine('GPO 1 hHhlh')), [{ pin: 2, edge: 'open' }]);
  assert.deepEqual(changesOf(parseGpioLine('GPO 1 LhhlH')), [{ pin: 1, edge: 'closed' }, { pin: 5, edge: 'open' }]);
  assert.deepEqual(changesOf(parseGpioLine('GPI 3 lllll')), []); // the block sent after "ADD" changes nothing
  assert.deepEqual(changesOf(null), []);
});

test('the line splitter handles chunks, CRLF and runaway data', () => {
  const sp = createLineSplitter(20);
  assert.deepEqual(sp.push('GPO 1 hh'), []);
  assert.deepEqual(sp.push('hhh\r\nGPO 2 lll'), ['GPO 1 hhhhh']);
  assert.deepEqual(sp.push('ll\nEND\r'), ['GPO 2 lllll', 'END']);
  assert.deepEqual(sp.push('x'.repeat(100)), []); // no end of line, too long: dropped
  assert.deepEqual(sp.push('\nGPO 1 hhhhh\n'), ['GPO 1 hhhhh']);
});

test('bindings are checked; labels use the words given', () => {
  assert.deepEqual(normalizeGpioBinding({ pin: 2, edge: 'closed', extra: 1 }), { pin: 2, edge: 'closed' });
  for (const bad of [null, {}, { pin: 0, edge: 'open' }, { pin: 6, edge: 'open' }, { pin: 1.5, edge: 'open' }, { pin: 1, edge: 'low' }, 'x']) assert.equal(normalizeGpioBinding(bad), null);
  assert.equal(gpioLabel({ pin: 3, edge: 'open' }), 'Pin 3 · open');
  assert.equal(gpioLabel({ pin: 3, edge: 'open' }, { pin: 'Pin', closed: 'chiuso', open: 'aperto' }), 'Pin 3 · aperto');
  assert.equal(gpioLabel(null), '');
});

test('what a pin change means: one signal, two signals, a gate on one pin, program actions', () => {
  const b = { toggle: { pin: 1, edge: 'closed' }, start: { pin: 2, edge: 'closed' }, stop: { pin: 2, edge: 'open' }, reset: { pin: 3, edge: 'closed' }, next: { pin: 4, edge: 'closed' } };
  assert.deepEqual(resolveGpio('toggle', b, { pin: 1, edge: 'closed' }), { action: 'toggle', name: 'toggle' });
  assert.equal(resolveGpio('toggle', b, { pin: 1, edge: 'open' }), null); // releasing the button does nothing
  assert.equal(resolveGpio('toggle', b, { pin: 2, edge: 'closed' }), null); // start/stop are not used in toggle mode
  assert.equal(resolveGpio('separate', b, { pin: 1, edge: 'closed' }), null);
  assert.equal(resolveGpio('separate', b, { pin: 2, edge: 'closed' }).action, 'start');
  assert.equal(resolveGpio('separate', b, { pin: 2, edge: 'open' }).action, 'stop'); // a gate on one pin
  assert.equal(resolveGpio('toggle', b, { pin: 3, edge: 'closed' }).action, 'reset');
  assert.equal(resolveGpio('separate', b, { pin: 4, edge: 'closed' }).action, 'next');
  assert.equal(resolveGpio('toggle', null, { pin: 1, edge: 'closed' }), null);
});

test('device addresses: IPv4, IPv6 and names pass; schemes, paths and ports do not', () => {
  for (const ok of ['192.0.2.10', 'mixer-1.local', 'studio', '2001:db8::1']) assert.equal(cleanHost(ok), ok);
  for (const bad of ['', '  ', 'http://192.0.2.10', '192.0.2.10:93', 'a/b', 'a b', '-x', 'x'.repeat(300), null, 5]) assert.equal(cleanHost(bad), '', String(bad));
  assert.equal(cleanHost('  192.0.2.10 '), '192.0.2.10');
});

test('settings: GPIO is off by default, values are clamped, a missing address keeps it off', () => {
  const d = defaults().gpio;
  assert.equal(d.enabled, false);
  assert.equal(d.tcpPort, 93);
  assert.equal(d.kind, 'GPO');
  assert.ok(Object.values(d.bindings).every((v) => v === null));
  const s = sanitizeSettings({ gpio: { enabled: true, host: '', tcpPort: 99999, port: 40, kind: 'x', bindings: { toggle: { pin: 9, edge: 'open' }, reset: { pin: 2, edge: 'open' } } } });
  assert.equal(s.gpio.enabled, false);
  assert.equal(s.gpio.tcpPort, 65535);
  assert.equal(s.gpio.port, 16);
  assert.equal(s.gpio.kind, 'GPO');
  assert.equal(s.gpio.bindings.toggle, null);
  assert.deepEqual(s.gpio.bindings.reset, { pin: 2, edge: 'open' });
  const on = sanitizeSettings({ gpio: { enabled: true, host: '192.0.2.10' } });
  assert.equal(on.gpio.enabled, true);
  // a patch keeps what it does not mention
  const kept = sanitizeSettings({ gpio: { bindings: { stop: { pin: 1, edge: 'open' } } } }, on);
  assert.equal(kept.gpio.host, '192.0.2.10');
  assert.deepEqual(kept.gpio.bindings.stop, { pin: 1, edge: 'open' });
  assert.equal(sanitizeSettings({ gpio: { bindings: { stop: null } } }, kept).gpio.bindings.stop, null);
});

// ---- the client against a real local server (no device needed) ----
function fakeDevice(onLine) {
  return new Promise((resolve) => {
    const sockets = new Set();
    const server = net.createServer((sock) => {
      sockets.add(sock);
      sock.setEncoding('utf8');
      let buf = '';
      sock.on('data', (d) => { buf += d; let i; while ((i = buf.search(/\r?\n/)) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n/, ''); onLine(line, sock); } });
      sock.on('close', () => sockets.delete(sock));
      sock.on('error', () => {});
    });
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, sockets, close: () => { for (const s of sockets) s.destroy(); server.close(); } }));
  });
}
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };

test('the client subscribes with ADD, reports only the changes of its port and kind, and sends nothing else', async () => {
  const got = [];
  const dev = await fakeDevice((line, sock) => {
    got.push(line);
    if (line === 'ADD GPO') sock.write('BEGIN\r\nGPO 1 hhhhh\r\nGPO 2 hhhhh\r\nEND\r\n');
  });
  const changes = [];
  const states = [];
  const c = createLwrpClient({ host: '127.0.0.1', tcpPort: dev.port, kind: 'GPO', port: 2, onChange: (x) => changes.push(x), onStatus: (s) => states.push(s.state) });
  c.start();
  await until(() => got.length > 0);
  assert.deepEqual(got, ['ADD GPO']);
  const [sock] = dev.sockets;
  sock.write('GPO 1 Lhhhh\r\nGPI 2 Lhhhh\r\nGPO 2 hH'); // other port, other kind: ignored; the last line is split
  sock.write('hhh\r\nGPO 2 LhhhH\r\n');
  await until(() => changes.length >= 3);
  assert.deepEqual(changes, [{ pin: 2, edge: 'open' }, { pin: 1, edge: 'closed' }, { pin: 5, edge: 'open' }]);
  assert.ok(states.includes('connected'));
  assert.deepEqual(got, ['ADD GPO']); // no LOGIN, nothing written
  c.stop();
  dev.close();
});

test('the client tries again after the connection drops, and stop() ends it for good', async () => {
  let connections = 0;
  const timers = [];
  const dev = await fakeDevice((line, sock) => { if (line.startsWith('ADD')) { connections += 1; if (connections === 1) sock.destroy(); } });
  const states = [];
  const c = createLwrpClient(
    { host: '127.0.0.1', tcpPort: dev.port, kind: 'GPI', port: 1, onStatus: (s) => states.push(s.state) },
    { setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} }
  );
  c.start();
  await until(() => states.includes('waiting'));
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 2000);
  timers[0].fn();
  await until(() => connections === 2);
  assert.equal(states.filter((s) => s === 'connected').length, 2);
  c.stop();
  assert.equal(states.at(-1), 'stopped');
  dev.close();
});

test('an unreachable device is reported as waiting, with longer pauses each time', async () => {
  const timers = [];
  const states = [];
  const c = createLwrpClient(
    { host: '127.0.0.1', tcpPort: 1, kind: 'GPO', port: 1, onStatus: (s) => states.push(s) },
    { setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} }
  );
  c.start();
  await until(() => timers.length === 1);
  timers[0].fn();
  await until(() => timers.length === 2);
  assert.ok(timers[1].ms > timers[0].ms);
  assert.equal(states.filter((s) => s.state === 'waiting').length, 2);
  assert.ok(states.find((s) => s.state === 'waiting').detail);
  c.stop();
});
