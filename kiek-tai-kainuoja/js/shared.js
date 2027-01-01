/* Shared helpers for Kiek tai kainuoja?! — no build step, plain browser JS */
(function () {
  const GP = {};
  GP.ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  GP.DURATION_MS = 30000;
  GP.MIN_DURATION_MS = 5000;
  GP.MAX_DURATION_MS = 300000;
  GP.STAGES = 5;
  GP.PER_STAGE = 20;
  GP.TOTAL = 100;
  GP.TOPIC_ROOT = 'onemancompany/kiek-tai-kainuoja/v1';
  GP.DISCOVERY_TOPIC = GP.TOPIC_ROOT + '/_directory';
  GP.BROKER = 'wss://broker.hivemq.com:8884/mqtt';
  GP.BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
  GP.RELAY_URL = 'wss://thanks-scheduled-economies-practical.trycloudflare.com/ws';
  GP.RELAY_CONFIG = 'relay-config.json';

  GP.topics = function (room) {
    const base = GP.TOPIC_ROOT + '/' + String(room || '').toUpperCase();
    return {
      base,
      state: base + '/state',
      join: base + '/join',
      answer: base + '/answer',
      notice: base + '/notice',
      hb: base + '/hb'
    };
  };

  GP.uuid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  };

  GP.makeRoom = function () {
    let s = '';
    const arr = new Uint32Array(4);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
    for (let i = 0; i < 4; i++) {
      const v = window.crypto && crypto.getRandomValues ? arr[i] : Math.floor(Math.random() * 4294967296);
      s += GP.ROOM_ALPHABET[v % GP.ROOM_ALPHABET.length];
    }
    return s;
  };

  GP.cleanRoom = function (v) {
    return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  };

  GP.cleanName = function (v) {
    return String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 22);
  };
  GP.normName = function (v) {
    return GP.cleanName(v).toLocaleLowerCase('lt');
  };

  GP.playerUrl = function (room) {
    const u = new URL('play.html', location.href);
    u.search = '?room=' + encodeURIComponent(GP.cleanRoom(room)) + '&v=' + Date.now();
    u.hash = '';
    return u.href;
  };
  GP.screenUrl = function (room) {
    const u = new URL('screen.html', location.href);
    u.search = '?room=' + encodeURIComponent(GP.cleanRoom(room)) + '&v=' + Date.now();
    u.hash = '';
    return u.href;
  };

  GP.localGet = function (key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (e) { return fallback; }
  };
  GP.localSet = function (key, val) {
    try { localStorage.setItem(key, val); } catch (e) {}
  };
  GP.localRemove = function (key) {
    try { localStorage.removeItem(key); } catch (e) {}
  };

  GP.formatEUR = function (cents, compact) {
    if (cents === null || cents === undefined || isNaN(cents)) return '—';
    const neg = cents < 0; cents = Math.abs(Math.round(cents));
    const whole = Math.floor(cents / 100);
    const frac = String(cents % 100).padStart(2, '0');
    const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
    if (compact && frac === '00') return (neg ? '−' : '') + grouped + '\u00a0€';
    return (neg ? '−' : '') + grouped + ',' + frac + '\u00a0€';
  };

  GP.parseGuessCents = function (input) {
    let s = String(input || '').trim().replace(/\s+/g, '').replace(/€/g, '').replace(',', '.');
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(s)) return null;
    const n = Number(s);
    if (!isFinite(n)) return null;
    const cents = Math.round(n * 100);
    if (cents < 1 || cents > 9999999) return null; // 0.01 € – 99 999.99 €
    return cents;
  };

  GP.initials = function (name) {
    const p = String(name || '?').trim().split(/\s+/);
    return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase();
  };

  GP.escapeHTML = function (s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };

  GP.avatarColor = function (name) {
    const palette = ['#ffcb45', '#ff6b6b', '#6ee7b7', '#7aa2ff', '#c084fc', '#fb923c', '#38bdf8', '#f472b6'];
    let h = 0; for (const c of String(name || 'x')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return palette[h % palette.length];
  };

  // Convert host-authored endsAt (host epoch ms) into a local deadline, accounting for host clock skew
  // and network delay. Called right when a state message arrives.
  GP.applyStateClock = function (state) {
    if (!state || typeof state !== 'object') return state;
    if (state.phase === 'question' && !state.paused && state.endsAt) {
      const hostNow = Number(state.serverNow) || Date.now();
      state._localEndsAt = Date.now() + Math.max(0, Number(state.endsAt) - hostNow);
    } else {
      state._localEndsAt = 0;
    }
    if (state.autoNextAt) {
      state._localAutoAt = Date.now() + Math.max(0, Number(state.autoNextAt) - (Number(state.serverNow) || Date.now()));
    } else {
      state._localAutoAt = 0;
    }
    return state;
  };
  GP.autoRemainingMs = function (state) {
    if (!state || !state._localAutoAt) return 0;
    return Math.max(0, state._localAutoAt - Date.now());
  };

  GP.remainingMs = function (state) {
    if (!state) return 0;
    if (state.phase !== 'question') return 0;
    if (state.paused) return Math.max(0, Number(state.remainingMs) || 0);
    if (!state._localEndsAt) return 0;
    return Math.max(0, state._localEndsAt - Date.now());
  };
  GP.remainingSec = function (state) {
    const ms = GP.remainingMs(state);
    return ms <= 0 ? 0 : Math.ceil(ms / 1000);
  };
  GP.durationMs = function (state, fallbackMs) {
    const v = state && Number(state.durationMs);
    if (v && isFinite(v)) return Math.max(GP.MIN_DURATION_MS, Math.min(GP.MAX_DURATION_MS, v));
    const f = Number(fallbackMs);
    if (f && isFinite(f)) return Math.max(GP.MIN_DURATION_MS, Math.min(GP.MAX_DURATION_MS, f));
    return GP.DURATION_MS;
  };
  GP.durationSec = function (state, fallbackMs) {
    return Math.round(GP.durationMs(state, fallbackMs) / 1000);
  };

  // Warm the browser cache ahead of the reveal/question so photos are painted instantly.
  GP._preloaded = GP._preloaded || new Map();
  GP.preloadImage = function (src) {
    if (!src || GP._preloaded.has(src)) return;
    const img = new Image();
    img.decoding = 'async';
    try { img.fetchPriority = 'low'; } catch (e) {}
    img.src = src;
    GP._preloaded.set(src, img);
  };
  GP.preloadQuestion = function (q) {
    if (!q) return;
    (q.images || []).forEach(GP.preloadImage);
    if (q.proof) GP.preloadImage(q.proof);
  };

  GP.connectMQTTLegacy = function (clientId, handlers) {
    if (typeof mqtt === 'undefined') throw new Error('MQTT biblioteka neįkelta');
    const subs = new Map();
    const listeners = {};
    const seen = new Map();
    let reconnectEmitted = 0;
    function emit(ev, ...args) {
      (listeners[ev] || []).slice().forEach(fn => { try { fn(...args); } catch (e) {} });
    }
    const wrapper = {
      connected: false,
      on(ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); return wrapper; },
      subscribe(topics, opts) {
        const arr = Array.isArray(topics) ? topics : [topics];
        const o = opts || { qos: 0 };
        arr.forEach(t => subs.set(t, o));
        children.forEach(c => { if (c._isConn) { try { c.subscribe(arr, o); } catch (e) {} } });
      },
      unsubscribe(topics, opts) {
        const arr = Array.isArray(topics) ? topics : [topics];
        arr.forEach(t => subs.delete(t));
        children.forEach(c => { if (c._isConn) { try { c.unsubscribe(arr, opts || {}); } catch (e) {} } });
      },
      publish(topic, payload, opts) {
        const o = opts || { qos: 0 };
        children.forEach(c => { if (c._isConn) { try { c.publish(topic, payload, o); } catch (e) {} } });
      },
      end(force) {
        children.forEach(c => { try { c.end(force !== false); } catch (e) {} });
      }
    };
    const brokerList = (GP.BROKERS && GP.BROKERS.length) ? GP.BROKERS : [GP.BROKER];
    const children = brokerList.map((url, idx) => {
      const c = mqtt.connect(url, {
        clientId: clientId + '-' + idx,
        clean: true,
        reconnectPeriod: 1400,
        connectTimeout: 7000,
        keepalive: 20,
        protocolVersion: 4
      });
      c._isConn = false;
      c._url = url;
      return c;
    });
    children.forEach(c => {
      c.on('connect', () => {
        c._isConn = true;
        const wasAny = wrapper.connected;
        subs.forEach((opts, t) => { try { c.subscribe(t, opts); } catch (e) {} });
        wrapper.connected = true;
        if (!wasAny) emit('connect');
      });
      c.on('message', (topic, payload) => {
        const str = payload && payload.toString ? payload.toString() : String(payload);
        const now = Date.now();
        const key = topic + '\u0000' + str;
        const last = seen.get(key);
        if (last && now - last < 1500) return;
        seen.set(key, now);
        if (seen.size > 600) { for (const [k, v] of seen) { if (now - v > 5000) seen.delete(k); } }
        emit('message', topic, payload);
      });
      const markDown = () => {
        if (c._isConn) c._isConn = false;
        const cnt = children.filter(x => x._isConn).length;
        if (cnt === 0 && wrapper.connected) {
          wrapper.connected = false;
          emit('offline'); emit('close');
        }
      };
      c.on('close', markDown);
      c.on('offline', markDown);
      c.on('reconnect', () => {
        if (!wrapper.connected) {
          const now = Date.now();
          if (now - reconnectEmitted > 2500) { reconnectEmitted = now; emit('reconnect'); }
        }
      });
      c.on('error', err => {
        if (!wrapper.connected) emit('error', err);
        else console.warn('MQTT (' + c._url + ')', err && err.message);
      });
    });
    if (handlers) {
      const map = { onConnect: 'connect', onReconnect: 'reconnect', onOffline: 'offline', onClose: 'close', onError: 'error' };
      Object.keys(map).forEach(k => { if (handlers[k]) wrapper.on(map[k], handlers[k]); });
    }
    return wrapper;
  };

  GP.connectRelay = function (clientId, handlers) {
    const listeners = {};
    const subs = new Map();
    let ws = null, connected = false, closedByUser = false, reconnectTimer = 0;
    let currentUrl = GP.RELAY_URL, urlFetchedAt = 0, resolving = false;
    function emit(ev, ...args) {
      (listeners[ev] || []).slice().forEach(fn => { try { fn(...args); } catch (e) {} });
    }
    function send(obj) {
      if (!connected || !ws || ws.readyState !== 1) return false;
      try { ws.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
    }
    const wrapper = {
      connected: false,
      relay: true,
      dbg: { connects: 0, closes: 0, msgs: 0, url: '', err: '' },
      on(ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); return wrapper; },
      subscribe(topics, opts) {
        const arr = Array.isArray(topics) ? topics : [topics];
        const o = opts || { qos: 0 };
        arr.forEach(t => subs.set(t, o));
        if (connected) send({ op: 'sub', topics: arr });
      },
      unsubscribe(topics) {
        const arr = Array.isArray(topics) ? topics : [topics];
        arr.forEach(t => subs.delete(t));
        if (connected) send({ op: 'unsub', topics: arr });
      },
      publish(topic, payload, opts) {
        const o = opts || { qos: 0 };
        let pl = payload;
        if (typeof pl !== 'string') { try { pl = JSON.stringify(pl); } catch (e) { pl = String(pl); } }
        return send({ op: 'pub', topic: String(topic), payload: pl, retain: !!o.retain });
      },
      end(force) {
        closedByUser = true;
        clearTimeout(reconnectTimer);
        if (ws) { try { ws.close(); } catch (e) {} }
      }
    };
    function scheduleReconnect(ms) {
      if (closedByUser || reconnectTimer) return;
      reconnectTimer = setTimeout(() => { reconnectTimer = 0; open(); }, ms || 600);
    }
    async function refreshRelayUrl() {
      if (resolving || Date.now() - urlFetchedAt < 2500) return;
      resolving = true; urlFetchedAt = Date.now();
      try {
        if (GP.RELAY_CONFIG && typeof fetch !== 'undefined') {
          const r = await fetch(GP.RELAY_CONFIG + '?t=' + Date.now(), { cache: 'no-store' });
          if (r.ok) {
            const j = await r.json();
            if (j && typeof j.url === 'string' && /^wss?:\/\//.test(j.url)) currentUrl = j.url;
          }
        }
      } catch (e) { /* keep currentUrl */ }
      resolving = false;
    }
    function open() {
      if (closedByUser) return;
      if (typeof WebSocket === 'undefined') { emit('error', new Error('WebSocket unavailable')); return; }
      refreshRelayUrl().finally(() => {
        if (closedByUser) return;
        try {
          ws = new WebSocket(currentUrl + '?cid=' + encodeURIComponent(clientId));
        } catch (e) {
          emit('error', e); scheduleReconnect(900); return;
        }
        attachSocket();
      });
    }
    function attachSocket() {
      ws.onopen = () => {
        if (closedByUser) { try { ws.close(); } catch (e) {} return; }
        connected = true; wrapper.connected = true; wrapper.dbg.connects++; wrapper.dbg.url = currentUrl;
        if (subs.size) send({ op: 'sub', topics: Array.from(subs.keys()) });
        emit('connect');
      };
      ws.onmessage = (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (!m || m.op !== 'msg') return;
        wrapper.dbg.msgs++;
        const pl = String(m.payload == null ? '' : m.payload);
        emit('message', m.topic, pl);
      };
      ws.onerror = (e) => { wrapper.dbg.err = 'ws_error'; };
      ws.onclose = () => {
        const was = connected;
        connected = false; wrapper.connected = false; wrapper.dbg.closes++;
        if (was) { emit('offline'); emit('close'); }
        if (!closedByUser) { emit('reconnect'); scheduleReconnect(600); }
      };
    }
    if (handlers) {
      const map = { onConnect: 'connect', onReconnect: 'reconnect', onOffline: 'offline', onClose: 'close', onError: 'error' };
      Object.keys(map).forEach(k => { if (handlers[k]) wrapper.on(map[k], handlers[k]); });
    }
    open();
    return wrapper;
  };

  // Primary realtime transport is our dedicated low-latency relay; legacy public MQTT remains available as fallback only if WebSocket is unavailable.
  GP.connectMQTT = function (clientId, handlers) {
    if (GP.RELAY_URL && typeof WebSocket !== 'undefined') return GP.connectRelay(clientId, handlers);
    return GP.connectMQTTLegacy(clientId, handlers);
  };

  GP.makeQR = function (text, sizePx) {
    // qrcode-generator is loaded from vendor/qrcode.js (global "qrcode")
    if (typeof qrcode === 'undefined') return '';
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 8, margin: 4, scalable: true, alt: 'QR kodas' })
      .replace('<svg ', '<svg style="width:100%;height:100%;display:block" ');
  };

  GP.toast = function (message, kind) {
    let el = document.getElementById('gp-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'gp-toast';
      el.className = 'gp-toast';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.dataset.kind = kind || 'info';
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2800);
  };

  GP.publishJSON = function (client, topic, obj, opts) {
    try { client.publish(topic, JSON.stringify(obj), opts || { qos: 0 }); } catch (e) {}
  };

  window.GP = GP;
})();
