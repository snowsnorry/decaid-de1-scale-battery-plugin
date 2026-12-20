// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const source = readFileSync('plugin.js', 'utf8');

function setup() {
  const timers = new Set();
  const createPlugin = runInNewContext(source + '\ncreatePlugin', {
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
  function send(frame) {
    connections.at(-1).send({ type: 'data', dataType: 'text', data: JSON.stringify(frame) });
  }
  async function retry(delay) {
    assert.equal(timers.size, 1);
    const [timer] = timers;
    assert.equal(timer.delay, delay);
    timers.delete(timer);
    await timer.callback();
  }
  return { plugin, skin, send, retry, transport, timers, events, connections, closed };
}

test('one read-only line below the Dose label, only while a percentage is available', async () => {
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
