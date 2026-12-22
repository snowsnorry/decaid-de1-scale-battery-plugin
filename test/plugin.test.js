// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const source = readFileSync('plugin.js', 'utf8');

const base = 'http://localhost:8080/api/v1/plugins';
const peer = { id: 'peer.reaplugin', loaded: true, api: [{ type: 'http', id: 'skin' }] };
const ok = data => ({ status: 200, json: async () => data });
const settle = () => new Promise(resolve => setImmediate(resolve));

function setup(fetch = async () => { throw Error('offline'); }) {
  const timers = new Set();
  const createPlugin = runInNewContext(source + '\ncreatePlugin', {
    fetch,
    setTimeout(callback, delay) {
      const timer = { callback, delay };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); }
  });
  const events = [];
  const connections = [];
  const closed = [];
  const transport = {
    async open(options) {
      connections.push({ ...options });
      return { handle: String(connections.length) };
    },
    onEvent(handle, callback) { connections[Number(handle) - 1].send = callback; },
    async close(handle) { closed.push(handle); }
  };
  const plugin = createPlugin({
    transport,
    emit(name, payload) { events.push([name, { ...payload }]); }
  });
  function skin() {
    const reply = plugin.__httpRequestHandler({ requestId: 'test', endpoint: 'skin', method: 'GET' });
    assert.equal(reply.requestId, 'test');
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['Cache-Control'], 'no-store');
    return JSON.parse(reply.body);
  }
  function send(frame, path = 'scale/snapshot') {
    connections.findLast(c => c.url.endsWith(path)).send({ type: 'data', dataType: 'text', data: JSON.stringify(frame) });
  }
  async function retry(delay) {
    await settle();
    const matching = [...timers].filter(timer => timer.delay === delay);
    assert.equal(matching.length, 1);
    const [timer] = matching;
    timers.delete(timer);
    await timer.callback();
  }
  return { plugin, skin, send, retry, transport, timers, events, connections, closed };
}

test('when discovery fails, show one read-only line below Dose only with a percentage', async () => {
  const { plugin, skin, send, events, connections } = setup();
  assert.equal(plugin.id, manifest.id);
  assert.equal(plugin.version, manifest.version);
  assert.deepEqual(manifest.permissions, ['api', 'emit', 'network.websocket']);
  await plugin.onLoad();
  assert.equal(connections[0].kind, 'websocket');
  assert.equal(connections[0].url, 'ws://localhost:8080/ws/v1/scale/snapshot');
  send({ status: 'connected' });
  assert.deepEqual(skin(), { version: 1, live: { endpoint: 'changed' }, surfaces: [] });
  for (let weight = 0; weight < 100; weight++) send({ weight, battery: 85 });
  assert.deepEqual(events, [['changed', { what: 'skin' }]]);
  const [line] = skin().surfaces;
  assert.equal(line.kind, 'tile-line');
  assert.equal(line.tile, 'dose');
  assert.equal(line.text, '🔋 85%');
  assert.equal(line.action, undefined);
  send({ status: 'disconnected' });
  assert.deepEqual(skin().surfaces, []);
  assert.equal(events.length, 2);
  send({ status: 'connected' });
  send({ battery: 93 });
  assert.equal(skin().surfaces[0].text, '🔋 93%');
  assert.equal(connections.length, 1);
  assert.equal(plugin.__httpRequestHandler({ endpoint: 'skin', method: 'POST' }).status, 405);
  assert.equal(plugin.__httpRequestHandler({ endpoint: 'unknown' }).status, 404);
});

test('zero and full are valid, missing and invalid readings clear the line', async () => {
  const { plugin, skin, send, connections } = setup();
  await plugin.onLoad();
  for (const [battery, expected] of [[0, '🪫 0%'], [20, '🪫 20%'], [21, '🔋 21%'], [100, '🔋 100%']]) {
    send({ battery });
    assert.equal(skin().surfaces[0].text, expected);
  }
  connections[0].send({ type: 'data', dataType: 'text', data: '{' });
  assert.equal(skin().surfaces[0].text, '🔋 100%');
  for (const battery of [undefined, null, false, '0', -1, 101, 2.5]) {
    send({ battery: 64 });
    send({ weight: 18, battery });
    assert.deepEqual(skin().surfaces, []);
  }
});

test('transport errors clear the value, retry once and ignore retired listeners', async () => {
  const { plugin, skin, send, retry, timers, connections, closed } = setup();
  await plugin.onLoad();
  send({ battery: 20 });
  const old = connections[0].send;
  old({ type: 'error' });
  old({ type: 'close' });
  assert.deepEqual(skin().surfaces, []);
  await retry(1000);
  send({ battery: 42 });
  old({ type: 'close' });
  assert.equal(skin().surfaces[0].text, '🔋 42%');
  plugin.onUnload();
  assert.deepEqual(closed, ['1', '2']);
  send({ battery: 88 });
  assert.deepEqual(skin().surfaces, []);
  assert.equal(timers.size, 0);
});

test('startup failures back off, recovery resets the delay, unload cancels retries', async () => {
  const { plugin, transport, retry, timers, send, connections } = setup();
  const open = transport.open;
  transport.open = async () => { throw Error('server offline'); };
  await plugin.onLoad();
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000]) await retry(delay);
  transport.open = open;
  await retry(30000);
  send({ status: 'connected' });
  connections[0].send({ type: 'close' });
  await retry(1000);
  connections[1].send({ type: 'close' });
  plugin.onUnload();
  assert.equal(timers.size, 0);
});

test('an open completing after unload is closed without attaching a listener', async () => {
  const { plugin, connections, closed } = setup();
  const opening = plugin.onLoad();
  plugin.onUnload();
  await opening;
  assert.deepEqual(closed, ['1']);
  assert.equal(connections[0].send, undefined);
});

const upstream = process.env.STREAMLINE_SURFACES_JS;
test('Streamline discovers the live endpoint and reserves only Dose / label', { skip: !upstream }, async () => {
  const code = readFileSync(upstream, 'utf8').replace(/^export /gm, '');
  const api = runInNewContext(code + '\n({ skinPlugins, parseSkinAnswer, liveEndpoint, slotOwners, pushWants })');
  const { plugin, skin, send, events } = setup();
  await plugin.onLoad();
  const [entry] = api.skinPlugins([{ ...manifest, loaded: true }]);
  assert.equal(api.liveEndpoint(entry, api.parseSkinAnswer(skin()).live), 'changed');
  send({ battery: 85 });
  const answer = api.parseSkinAnswer(skin());
  assert.equal(answer.surfaces.length, 1);
  assert.equal(answer.surfaces[0].text, '🔋 85%');
  const entries = answer.surfaces.map(surface => ({ plugin: entry, surface }));
  assert.deepEqual(Object.keys(api.slotOwners(entries, () => null)), ['dose:label']);
  assert.equal(api.pushWants(events[0][1]).workflow, false);
});

test('free row preserves native cells, includes Puck during espresso and updates only on changes', async () => {
  const calls = [];
  const { plugin, skin, send, events, connections, timers, closed } = setup(async url => {
    calls.push(url);
    if (url === base) return ok([
      { ...manifest, loaded: true }, { ...peer, loaded: false, id: 'disabled' },
      { ...peer, id: 'ws', api: [{ id: 'skin', type: 'websocket' }] }, peer
    ]);
    return ok({ version: 1, surfaces: [{ kind: 'tile-line' }] });
  });
  await plugin.onLoad();
  await settle();
  assert.deepEqual(calls, []);
  send({ status: 'disconnected' });
  await settle();
  assert.equal(timers.size, 0);
  assert.deepEqual(calls, []);
  send({ status: 'connected' });
  await settle();
  assert.deepEqual(calls, [base, base + '/peer.reaplugin/skin']);
  assert.deepEqual(skin().surfaces, []);
  assert.equal(events.length, 0);
  for (let weight = 0; weight < 100; weight++) send({ weight, battery: 85 });
  await settle();
  assert.deepEqual(skin().surfaces, [{
    id: 'scale-battery', kind: 'shot-strip', show: 'always', layout: 'row',
    cells: [
      { cell: 'waterTemp', goal: false }, { cell: 'steamTemp' }, { cell: 'tank' },
      { cell: 'clock' }, { cell: 'weight', goal: false, end: true }, { label: '🔋', text: '85%' }
    ]
  }]);
  assert.equal(calls.length, 2);
  assert.equal(connections.length, 2);
  assert.equal(timers.size, 0);
  assert.equal(events.length, 1);
  for (let i = 0; i < 2; i++) send({ machineState: 'espresso', state: 'pouring' }, 'machine/shotState');
  assert.equal(events.length, 2);
  assert.equal(skin().surfaces[0].cells[1].cell, 'puckTemp');
  send({ state: 'finished', machineState: 'idle' }, 'machine/shotState');
  assert.equal(skin().surfaces[0].cells[1].cell, 'steamTemp');
  for (const battery of [0, 20, 21, 100]) {
    send({ battery });
    assert.deepEqual(skin().surfaces[0].cells.at(-1), {
      label: battery <= 20 ? '🪫' : '🔋', text: battery + '%'
    });
  }
  send({ status: 'disconnected' });
  assert.deepEqual(skin().surfaces, []);
  assert.deepEqual(closed, ['2']);
  assert.equal(calls.length, 2);
  assert.equal(timers.size, 0);
  plugin.onUnload();
  assert.equal(timers.size, 0);
});

test('check once per connection, even if a snapshot arrives before the connected status', async () => {
  let loaded = true;
  let checks = 0;
  const { plugin, skin, send, timers } = setup(async url => {
    if (url !== base) return ok({ version: 1, surfaces: [{ kind: 'shot-strip', show: 'shot' }] });
    checks++;
    return ok([{ ...peer, loaded }]);
  });
  await plugin.onLoad();
  send({ weight: 0 });
  send({ battery: 19 });
  send({ status: 'connected' });
  await settle();
  assert.equal(skin().surfaces[0].tile, 'dose');
  loaded = false;
  send({ weight: 1 });
  send({ battery: 20 });
  send({ status: 'connected' });
  await settle();
  assert.equal(skin().surfaces[0].text, '🪫 20%');
  assert.equal(checks, 1);
  assert.equal(timers.size, 0);
  send({ status: 'disconnected' });
  send({ status: 'connected' });
  send({ battery: 20 });
  await settle();
  assert.equal(skin().surfaces[0].kind, 'shot-strip');
  assert.equal(checks, 2);
  assert.equal(timers.size, 0);
  loaded = true;
  send({ status: 'disconnected' });
  send({ status: 'connected' });
  send({ battery: 20 });
  await settle();
  assert.equal(skin().surfaces[0].tile, 'dose');
  assert.equal(checks, 3);
  plugin.onUnload();
});

test('a connected status replayed on plugin load triggers discovery before the first weight', async () => {
  let checks = 0;
  const { plugin, transport, send, skin, timers } = setup(async () => { checks++; return ok([]); });
  const register = transport.onEvent;
  transport.onEvent = (handle, listener) => {
    register(handle, listener);
    if (handle === '1') send({ status: 'connected' });
  };
  await plugin.onLoad();
  await settle();
  assert.equal(checks, 1);
  assert.deepEqual(skin().surfaces, []);
  send({ battery: 55 });
  assert.equal(skin().surfaces[0].kind, 'shot-strip');
  assert.equal(checks, 1);
  assert.equal(timers.size, 0);
  plugin.onUnload();
});

test('disconnect invalidates an unfinished check before a new one starts on the same socket', async () => {
  let finish;
  let response = new Promise(resolve => { finish = resolve; });
  const { plugin, skin, send, timers } = setup(() => response);
  await plugin.onLoad();
  send({ status: 'connected' });
  assert.equal(timers.size, 1);
  send({ status: 'disconnected' });
  assert.equal(timers.size, 0);
  response = ok([]);
  send({ status: 'connected' });
  send({ battery: 52 });
  await settle();
  assert.equal(skin().surfaces[0].kind, 'shot-strip');
  finish({ status: 503 });
  await settle();
  assert.equal(skin().surfaces[0].kind, 'shot-strip');
  assert.equal(timers.size, 0);
  plugin.onUnload();
});

test('failed or timed-out checks stay on Dose until reconnect and ignore late answers', async () => {
  let response;
  let checks = 0;
  const { plugin, skin, send, retry, timers } = setup(async url => {
    if (url !== base) return response;
    checks++;
    return ok([peer]);
  });
  await plugin.onLoad();
  for (response of [{ status: 503 }, ok({}), ok({ version: 2, surfaces: [] }),
    { status: 200, json: () => { throw SyntaxError(); } }]) {
    send({ status: 'connected' });
    send({ battery: 52 });
    await settle();
    assert.equal(skin().surfaces[0].tile, 'dose');
    assert.equal(timers.size, 0);
    send({ status: 'disconnected' });
  }
  let finish;
  response = new Promise(resolve => { finish = resolve; });
  send({ battery: 52 });
  await retry(5000);
  finish(ok({ version: 1, surfaces: [] }));
  await settle();
  send({ battery: 53 });
  assert.equal(skin().surfaces[0].tile, 'dose');
  assert.equal(checks, 5);
  assert.equal(timers.size, 0);
  plugin.onUnload();
});

test('discovery never blocks /skin and cannot change a new session after unload', async () => {
  let finish;
  let response = new Promise(resolve => { finish = resolve; });
  const { plugin, skin, send, timers } = setup(() => response);
  await plugin.onLoad();
  send({ battery: 50 });
  assert.equal(skin().surfaces[0].tile, 'dose');
  plugin.onUnload();
  assert.equal(timers.size, 0);
  response = { status: 500 };
  await plugin.onLoad();
  send({ battery: 77 });
  finish(ok([]));
  await settle();
  assert.equal(skin().surfaces[0].text, '🔋 77%');
  plugin.onUnload();
  assert.equal(timers.size, 0);
});

test('Streamline parses the entire row without taking the Dose slot', { skip: !upstream }, async () => {
  const code = readFileSync(upstream, 'utf8').replace(/^export /gm, '');
  const api = runInNewContext(code + '\n({ parseSkinAnswer, slotOwners })');
  const { plugin, skin, send } = setup(async () => ok([]));
  await plugin.onLoad();
  send({ battery: 20 });
  await settle();
  const answer = api.parseSkinAnswer(skin());
  assert.equal(answer.surfaces.length, 1);
  const [surface] = answer.surfaces;
  assert.equal(surface.kind, 'shot-strip');
  assert.equal(surface.layout, 'row');
  assert.equal(surface.show, 'always');
  assert.equal(surface.cells.length, 6);
  assert.equal(surface.cells.at(-2).cell, 'weight');
  assert.equal(surface.cells.at(-2).end, true);
  assert.equal(surface.cells.at(-2).noGoal, true);
  assert.equal(surface.cells.at(-2).action, undefined);
  assert.equal(surface.cells.at(-1).label, '🪫');
  assert.equal(surface.cells.at(-1).text, '20%');
  assert.deepEqual(Object.keys(api.slotOwners([{ plugin: manifest, surface }], () => null)), []);
  plugin.onUnload();
});
