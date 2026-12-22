// SPDX-License-Identifier: GPL-3.0-or-later

function createPlugin(host) {
  'use strict';

  const id = 'scale-battery.reaplugin';
  const pluginsUrl = 'http://localhost:8080/api/v1/plugins';
  let session = null;
  let battery = null;
  let connection = null;
  let inShot = false;

  async function read(url) {
    const response = await fetch(url);
    if (response.status !== 200) throw Error('Plugin read failed');
    return response.json();
  }

  // Never query peers inside /skin: two plugins doing so could wait on each other.
  async function findPosition(current) {
    const plugins = await read(pluginsUrl);
    if (!Array.isArray(plugins)) return 'dose';
    for (const plugin of plugins) {
      if (connection !== current || current.timeout === null) return 'dose';
      if (plugin.id === id || !plugin.loaded || !Array.isArray(plugin.api) ||
          !plugin.api.some(e => e?.id === 'skin' && e.type === 'http')) continue;
      const skin = await read(pluginsUrl + '/' + encodeURIComponent(plugin.id) + '/skin');
      if (skin?.version !== 1 || !Array.isArray(skin.surfaces) ||
          skin.surfaces.some(s => s?.kind === 'shot-strip')) return 'dose';
    }
    return 'weight';
  }

  async function checkPosition(current) {
    // Keep Dose for this connection if discovery fails or takes too long.
    current.timeout = setTimeout(() => { current.timeout = null; }, 5000);
    let next;
    try {
      next = await findPosition(current);
    } catch {
      next = 'dose';
    }
    if (connection !== current || current.timeout === null) return;
    clearTimeout(current.timeout);
    current.timeout = null;
    if (next === current.position) return;
    current.position = next;
    if (battery !== null) refresh();
  }

  function disconnect() {
    if (connection && connection.timeout !== null) clearTimeout(connection.timeout);
    connection = null;
  }

  function refresh() {
    // The stock row adds Puck only during espresso. Subscribe only while replacing it.
    if (battery !== null && connection.position === 'weight') {
      if (!session.shot) {
        session.shot = watch('machine/shotState', frame => {
          const active = frame?.machineState === 'espresso' && frame.event !== 'terminal'
            && frame.state !== 'finished' && frame.state !== 'idle';
          if (inShot === active) return;
          inShot = active;
          host.emit('changed', { what: 'skin' });
        });
      }
    } else if (session.shot) {
      session.shot.stop();
      session.shot = null;
      inShot = false;
    }
    host.emit('changed', { what: 'skin' });
  }

  function update(frame) {
    const value = frame && !frame.status ? frame.battery : null;
    const level = Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;
    if (!frame || frame.status === 'disconnected') {
      disconnect();
    } else if (!connection) {
      // Decaid replays the connection status on load. A snapshot can arrive first.
      const snapshot = !frame.status && (Number.isFinite(frame.weight) || level !== null);
      if (frame.status !== 'connected' && !snapshot) return;
      connection = { position: 'dose', timeout: null };
      checkPosition(connection);
    } else if (frame.status) {
      return;
    }
    if (level === battery) return;
    battery = level;
    refresh();
  }

  function indicator() {
    const icon = battery <= 20 ? '🪫' : '🔋';
    const text = battery + '%';
    if (connection.position === 'dose') {
      return {
        id: 'scale-battery', kind: 'tile-line', tile: 'dose',
        size: 'medium', text: icon + ' ' + text
      };
    }
    return {
      id: 'scale-battery', kind: 'shot-strip', show: 'always', layout: 'row',
      cells: [
        { cell: 'waterTemp', goal: false },
        ...(inShot ? [{ cell: 'puckTemp', goal: false }] : []),
        { cell: 'steamTemp' }, { cell: 'tank' }, { cell: 'clock' },
        { cell: 'weight', goal: false, end: true },
        { label: icon, text }
      ]
    };
  }

  function skin() {
    return {
      version: 1,
      live: { endpoint: 'changed' },
      surfaces: battery === null ? [] : [indicator()]
    };
  }

  function watch(path, receive) {
    const url = 'ws://localhost:8080/ws/v1/' + path;
    let stopped = false;
    let handle = null;
    let timer = null;
    let delay = 1000;

    function close() {
      if (handle !== null) host.transport.close(handle).catch(() => {});
      handle = null;
    }

    function retry() {
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30000);
      receive(null);
    }

    async function connect() {
      if (stopped) return;
      try {
        const { handle: opened } = await host.transport.open({ kind: 'websocket', url });
        handle = opened;
        if (stopped) return close();
        host.transport.onEvent(handle, event => {
          if (stopped || handle !== opened) return;
          if (event.type === 'close' || event.type === 'error') {
            if (event.type === 'error') close();
            handle = null;
            retry();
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
          delay = 1000;
          receive(frame);
        });
      } catch {
        if (stopped) return;
        close();
        retry();
      }
    }

    return {
      ready: connect(),
      stop() {
        stopped = true;
        if (timer !== null) clearTimeout(timer);
        close();
      }
    };
  }

  function stop() {
    if (!session) return;
    disconnect();
    session.scale.stop();
    session.shot?.stop();
    session = null;
    battery = null;
    inShot = false;
  }

  return {
    id,
    version: '0.1.4',
    onLoad() {
      stop();
      session = { scale: watch('scale/snapshot', update), shot: null };
      return session.scale.ready;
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
