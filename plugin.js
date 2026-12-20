// SPDX-License-Identifier: GPL-3.0-or-later

function createPlugin(host) {
  'use strict';

  const url = 'ws://localhost:8080/ws/v1/scale/snapshot';
  let battery = null;
  let session = null;

  function update(value) {
    const level = Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;
    if (level === battery) return;
    battery = level;
    // Weight arrives many times a second. Only refresh when the battery changes.
    host.emit('changed', { what: 'skin' });
  }

  function skin() {
    return {
      version: 1,
      // Keep listening even when the scale is off and the slot is free.
      live: { endpoint: 'changed' },
      surfaces: battery === null ? [] : [{
        id: 'scale-battery',
        kind: 'tile-line',
        tile: 'dose',
        size: 'medium',
        text: (battery <= 20 ? '🪫' : '🔋') + ' ' + battery + '%'
      }]
    };
  }

  function close(handle) {
    // Decaid may already have released a failed or unloaded transport.
    host.transport.close(handle).catch(() => {});
  }

  function retry(state) {
    if (session !== state) return;
    state.timer = setTimeout(() => connect(state), state.delay);
    state.delay = Math.min(state.delay * 2, 30000);
    update(null);
  }

  async function connect(state) {
    if (session !== state) return;
    try {
      const { handle } = await host.transport.open({ kind: 'websocket', url });
      if (session !== state) return close(handle);
      state.handle = handle;
      host.transport.onEvent(handle, event => {
        if (session !== state || state.handle !== handle) return;
        if (event.type === 'close' || event.type === 'error') {
          state.handle = null;
          if (event.type === 'error') close(handle);
          retry(state);
          return;
        }
        if (event.type !== 'data' || event.dataType !== 'text') return;
        let frame;
        try {
          frame = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!frame || typeof frame !== 'object') return;
        state.delay = 1000;
        // Both status messages start with no trusted reading. The same socket
        // stays open across scale changes and sends new weight snapshots.
        if (frame.status) update(null);
        else update(frame.battery);
      });
    } catch {
      if (session !== state) return;
      if (state.handle !== null) close(state.handle);
      state.handle = null;
      retry(state);
    }
  }

  function stop() {
    const state = session;
    session = null;
    battery = null;
    if (!state) return;
    if (state.timer !== null) clearTimeout(state.timer);
    if (state.handle !== null) close(state.handle);
  }

  return {
    id: 'scale-battery.reaplugin',
    version: '0.1.2',
    onLoad() {
      stop();
      session = { handle: null, timer: null, delay: 1000 };
      return connect(session);
    },
    onUnload: stop,
    onEvent() {},
    __httpRequestHandler(request) {
      function reply(status, body) {
        return {
          requestId: request.requestId,
          status,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify(body)
        };
      }
      if (request.endpoint !== 'skin') return reply(404, { error: 'not_found' });
      if (request.method && request.method !== 'GET') return reply(405, { error: 'read_only' });
      return reply(200, skin());
    }
  };
}
