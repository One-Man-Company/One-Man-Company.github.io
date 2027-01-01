(function () {
  // Hardcoded organizer password — as requested.
  const HOST_PASSWORD = 'secret123';
  const AUTH_KEY = 'gp_host_auth';
  const LOCAL_AUTH = 'gp_host_auth_ls';
  const LAST_ROOM = 'gp_host_last_room';
  const $ = (id) => document.getElementById(id);
  const esc = GP.escapeHTML;

  const els = {
    loginView: $('loginView'), hostApp: $('hostApp'), loginForm: $('loginForm'), pwInput: $('pwInput'),
    pwToggle: $('pwToggle'), pwError: $('pwError'), loginBtn: $('loginBtn'),
    roomCode: $('roomCode'), copyPlayerBtn: $('copyPlayerBtn'), openQrBtn: $('openQrBtn'),
    screenFrame: $('screenFrame'), openScreenLink: $('openScreenLink'), screenLinkSmall: $('screenLinkSmall'),
    logoutBtn: $('logoutBtn'), hostLive: $('hostLive'),
    ctrlPhase: $('ctrlPhase'), ctrlQnum: $('ctrlQnum'), ctrlQuestionBlock: $('ctrlQuestionBlock'),
    ctrlTimerBox: $('ctrlTimerBox'), ctrlTimer: $('ctrlTimer'), ctrlPlayers: $('ctrlPlayers'), ctrlAnswered: $('ctrlAnswered'),
    ctrlMiniBoard: $('ctrlMiniBoard'), ctrlActions: $('ctrlActions'), ctrlHint: $('ctrlHint'),
    qrModal: $('qrModal'), qrModalImage: $('qrModalImage'), qrModalCode: $('qrModalCode'), qrModalClose: $('qrModalClose'),
    durationBox: $('durationBox'), durationInput: $('durationInput'),
    modeBox: $('modeBox'), modeNote: $('modeNote'),
    countBox: $('countBox'), countInput: $('countInput'), statusEndBtn: $('statusEndBtn'),
    hostQrCard: $('hostQrCard'), hostQrImage: $('hostQrImage'), hostQrRoom: $('hostQrRoom'), hostQrTest: $('hostQrTest')
  };

  const DURATION_MS = 30000;
  const MIN_DURATION_S = 5, MAX_DURATION_S = 300;
  const TOTAL = 100, PER_STAGE = 20, STAGES = 5, MIN_TOTAL_Q = 5;
  const REVEAL_GRACE_MS = 2200;
  function totalQ() { return Math.max(MIN_TOTAL_Q, Math.min(TOTAL, Math.round(Number(h && h.totalQuestions) || TOTAL))); }
  function clampTotal(v) { return Math.max(MIN_TOTAL_Q, Math.min(TOTAL, Math.round(Number(v) || TOTAL))); }

  let meta = null;
  let questions = null; // array
  let dataLoaded = false;
  let entered = false;

  let room = '';
  let T = null;
  let client = null;
  let hostConnected = false;
  let awaitingAdopt = false;
  let adoptBest = null;
  let endingGame = false;
  const FRESH_START = new URLSearchParams(location.search).has('new');
  window.__hdbg = { connect: 0, offline: 0, close: 0, answerMsg: 0, accepted: 0, reject: {} };
  let lastLocalAdopt = 0;
  let adoptTimer = null;
  let hostReady = false;
  let h = null;
  let answers = {};
  let rrIndex = -1;
  let tickStarted = false;
  let lastBroadcast = 0;

  // ---------- persistence helpers ----------
  function sessionGet(key) { try { return sessionStorage.getItem(key); } catch (e) { return null; } }
  function sessionSet(key, val) { try { sessionStorage.setItem(key, val); } catch (e) {} }
  function sessionRemove(key) { try { sessionStorage.removeItem(key); } catch (e) {} }

  function savedKey(r) { return 'gp_host_' + r; }
  function saveHost() {
    if (!room || !h) return;
    try { GP.localSet(savedKey(room), JSON.stringify({ v: 1, host: h, answers })); GP.localSet(LAST_ROOM, room); } catch (e) {}
  }
  function loadSaved(r) {
    const raw = GP.localGet(savedKey(r), '');
    if (!raw) return null;
    try {
      const obj = JSON.parse(raw);
      if (!obj || !obj.host || obj.host.room !== r) return null;
      return obj;
    } catch (e) { return null; }
  }

  function clampDuration(ms) {
    const n = Number(ms) || DURATION_MS;
    return Math.max(MIN_DURATION_S * 1000, Math.min(MAX_DURATION_S * 1000, Math.round(n / 1000) * 1000));
  }
  function currentDurationSec() {
    return Math.round((h && h.durationMs ? clampDuration(h.durationMs) : DURATION_MS) / 1000);
  }
  function blankHost() {
    return {
      hostId: GP.uuid(), room, rev: 0, phase: 'lobby', stage: 0, qIndex: 0,
      durationMs: DURATION_MS, totalQuestions: TOTAL, mode: 'manual', autoNextAt: null,
      question: null, startedAt: null, endsAt: null, serverNow: 0,
      paused: false, remainingMs: null, players: [], answeredIds: [],
      reveal: null, break: null, final: null, leaderboard: [], lastPoints: {}
    };
  }
  function publicQ(q) {
    return {
      id: q.id, n: q.n, stage: q.stage, inStage: q.inStage, name: q.name,
      manufacturer: q.manufacturer, seller: q.seller, images: (q.images || []).slice(0, 2)
    };
  }
  function normalizeRestored(host, r) {
    const base = blankHost();
    base.hostId = host.hostId || base.hostId;
    base.room = r;
    const merged = Object.assign(base, host, { room: r });
    merged.durationMs = clampDuration(merged.durationMs || (meta && meta.durationMs) || DURATION_MS);
    merged.totalQuestions = clampTotal(merged.totalQuestions || TOTAL);
    merged.mode = merged.mode === 'auto' ? 'auto' : 'manual';
    merged.autoNextAt = Number.isFinite(Number(merged.autoNextAt)) ? Number(merged.autoNextAt) : null;
    if (merged.mode !== 'auto') merged.autoNextAt = null;
    merged.players = Array.isArray(merged.players) ? merged.players : [];
    merged.answeredIds = Array.isArray(merged.answeredIds) ? merged.answeredIds : [];
    merged.lastPoints = merged.lastPoints && typeof merged.lastPoints === 'object' ? merged.lastPoints : {};
    merged.leaderboard = Array.isArray(merged.leaderboard) ? merged.leaderboard : [];
    if (merged.phase === 'question') {
      const q = questions && questions[merged.qIndex];
      if (!q) { merged.phase = 'lobby'; merged.question = null; }
      else if (!merged.question || merged.question.id !== q.id) merged.question = publicQ(q);
    }
    if (merged.phase === 'reveal' && !merged.reveal) merged.phase = 'lobby';
    if (merged.phase === 'break') { merged.phase = 'lobby'; merged.break = null; merged.question = null; }
    if (merged.phase === 'final' && !merged.final) merged.phase = 'lobby';
    return merged;
  }

  function bump() { h.rev = (h.rev || 0) + 1; }
  function publishState() {
    if (!h || !T) return;
    h.serverNow = Date.now();
    try {
      const payload = JSON.parse(JSON.stringify(h));
      try {
        if (h && h.phase === 'question' && h.question) payload.currentAnswers = answers[h.question.id] || {};
        else payload.currentAnswers = {};
      } catch (e) { payload.currentAnswers = {}; }
      if (client) {
        GP.publishJSON(client, T.state, payload, { qos: 0, retain: true });
        // Directory message lets a TV/projector page find the active room with zero input.
        GP.publishJSON(client, GP.DISCOVERY_TOPIC, { room, hostId: h.hostId, phase: h.phase, ts: Date.now() });
      }
    } catch (e) {}
    saveHost();
  }
  function publishHeartbeat() {
    if (!client || !hostConnected || !hostReady || !T || !h) return;
    GP.publishJSON(client, T.hb, { hostId: h.hostId, room, ts: Date.now() });
    GP.publishJSON(client, GP.DISCOVERY_TOPIC, { room, hostId: h.hostId, phase: h.phase, ts: Date.now() });
  }
  function sendNotice(to, type, extra) {
    if (!client || !T) return;
    const msg = Object.assign({ to, type, ts: Date.now() }, extra || {});
    GP.publishJSON(client, T.notice, msg, { qos: 1 });
  }

  // Same-device organiser also playing as a player: if the player tab's join broadcast was
  // missed (e.g. it was backgrounded / host socket reconnecting), recover it from shared localStorage.
  function adoptLocalPlayer() {
    if (!h || !room || h.phase === 'final' || h.phase === 'ended') return false;
    let pid = '', nm = '';
    try {
      pid = String(GP.localGet('gp_player_' + room, '') || '');
      nm = GP.cleanName(GP.localGet('gp_name_' + room, '') || '');
    } catch (e) { return false; }
    if (!pid || !nm) return false;
    if (h.players.some(p => p.id === pid)) return false;
    if (h.players.some(p => GP.normName(p.name) === GP.normName(nm))) return false;
    h.players.push({ id: pid, name: nm, score: 0, joinedAt: Date.now() });
    h.players.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
    bump();
    publishState();
    renderHost();
    return true;
  }

  let stateBroadcastTimer = 0, hostRenderTimer = 0;
  function scheduleStateBroadcast(ms) {
    if (stateBroadcastTimer) return;
    stateBroadcastTimer = setTimeout(() => { stateBroadcastTimer = 0; publishState(); }, ms || 100);
  }
  function scheduleHostRender(ms) {
    if (hostRenderTimer) return;
    hostRenderTimer = setTimeout(() => { hostRenderTimer = 0; renderHost(); }, ms || 100);
  }

  // ---------- derived ----------
  function makeLeaderboard() {
    const lp = h.lastPoints || {};
    return h.players.map(p => ({
      playerId: p.id, name: p.name, score: Number(p.score) || 0, lastPoints: Number(lp[p.id]) || 0
    })).sort((a, b) => (b.score - a.score) || (b.lastPoints - a.lastPoints) || a.name.localeCompare(b.name, 'lt'));
  }
  function currentBoardForHost() {
    if (!h) return [];
    if (h.phase === 'reveal' && h.reveal) return h.reveal.results || [];
    if (h.phase === 'break' || h.phase === 'final') return h.leaderboard || [];
    return [];
  }

  // ---------- game state transitions ----------
  function beginQuestion(index) {
    if (!questions || index < 0 || index >= questions.length) return;
    const q = questions[index];
    h.phase = 'question';
    h.stage = Math.floor(index / PER_STAGE);
    h.qIndex = index;
    h.question = publicQ(q);
    h.durationMs = clampDuration(h.durationMs || (meta && meta.durationMs) || DURATION_MS);
    h.startedAt = Date.now();
    h.endsAt = h.startedAt + h.durationMs;
    h.paused = false;
    h.remainingMs = null;
    h.autoNextAt = null;
    h.answeredIds = [];
    if (!answers[q.id]) answers[q.id] = {};
    h.reveal = null;
    h.break = null;
    h.final = null;
    // Show current cumulative standings to the host in the mini board
    h.leaderboard = makeLeaderboard();
    bump();
    publishState();
    renderHost();
  }

  function setDurationSec(sec) {
    if (!h) return;
    const s = Math.max(MIN_DURATION_S, Math.min(MAX_DURATION_S, Math.round(Number(sec) || 30)));
    const ms = s * 1000;
    if (h.durationMs === ms) { syncDurationUI(true); return; }
    h.durationMs = ms;
    bump(); publishState(); renderHost(); syncDurationUI(true);
  }

  function syncDurationUI(force) {
    const input = els.durationInput;
    if (!input) return;
    if (force || document.activeElement !== input) input.value = String(currentDurationSec());
  }

  function revealQuestion(reason) {
    if (!h || h.phase !== 'question') return;
    if (stateBroadcastTimer) { clearTimeout(stateBroadcastTimer); stateBroadcastTimer = 0; }
    if (hostRenderTimer) { clearTimeout(hostRenderTimer); hostRenderTimer = 0; }
    const q = questions[h.qIndex];
    if (!q) return;
    const ans = answers[q.id] || {};
    const entries = h.players.map(p => {
      const a = ans[p.id];
      return {
        playerId: p.id, name: p.name,
        guessCents: a ? a.guessCents : null,
        ts: a ? a.ts : null,
        diffCents: a ? Math.abs(a.guessCents - q.priceCents) : null
      };
    });
    const participants = entries.filter(e => e.guessCents !== null)
      .sort((a, b) => (a.diffCents - b.diffCents) || (a.ts - b.ts) || a.name.localeCompare(b.name, 'lt'));

    // Competition ranking: equal distance shares the higher rank (1, 1, 3 ...)
    let prevDiff = null, prevRank = 0;
    participants.forEach((e, i) => {
      if (prevDiff !== null && e.diffCents === prevDiff) e.rank = prevRank;
      else { e.rank = i + 1; prevRank = e.rank; prevDiff = e.diffCents; }
      e.points = e.rank <= 3 ? (4 - e.rank) : 0;
    });
    const byId = new Map(participants.map(e => [e.playerId, e]));

    h.players.forEach(p => {
      const e = byId.get(p.id);
      p.score = (Number(p.score) || 0) + (e ? e.points : 0);
    });

    const results = h.players.map(p => {
      const e = byId.get(p.id);
      return {
        playerId: p.id, name: p.name, score: Number(p.score) || 0,
        lastPoints: e ? e.points : 0,
        guessCents: e ? e.guessCents : null,
        diffCents: e ? e.diffCents : null,
        rank: e ? e.rank : null,
        answered: !!e
      };
    }).sort((a, b) => (b.score - a.score) || (b.lastPoints - a.lastPoints) || ((a.rank || 99) - (b.rank || 99)) || a.name.localeCompare(b.name, 'lt'));

    h.lastPoints = {};
    results.forEach(r => { h.lastPoints[r.playerId] = r.lastPoints; });
    h.reveal = {
      qIndex: h.qIndex, questionId: q.id, priceCents: q.priceCents, proof: q.proof,
      sourceUrl: q.sourceUrl, sourceName: q.sourceName, sourceTitle: q.sourceTitle,
      name: q.name, reason: reason || 'time', results,
      answeredCount: participants.length, totalPlayers: h.players.length
    };
    h.leaderboard = results;
    h.phase = 'reveal';
    h.paused = false;
    h.remainingMs = null;
    h.endsAt = null;
    h.startedAt = null;
    h.answeredIds = Object.keys(ans);
    h.autoNextAt = h.mode === 'auto' ? Date.now() + 15000 : null;
    bump();
    publishState();
    renderHost();
  }

  function togglePause() {
    if (!h) return;
    if (h.phase === 'question') {
      if (h.paused) {
        h.paused = false;
        h.endsAt = Date.now() + Math.max(0, Number(h.remainingMs) || 0);
        h.remainingMs = null;
        bump(); publishState(); renderHost();
      } else {
        const rem = Math.max(0, h.endsAt - Date.now());
        if (rem <= 0) { revealQuestion('time'); return; }
        h.paused = true;
        h.remainingMs = rem;
        bump(); publishState(); renderHost();
      }
    } else if (h.phase === 'break') {
      h.paused = !h.paused;
      if (!h.paused && h.mode === 'auto') h.autoNextAt = Date.now() + 15000;
      bump(); publishState(); renderHost();
    }
  }

  function finishGame() {
    const lb = makeLeaderboard();
    h.phase = 'final';
    h.final = { leaderboard: lb, finishedAt: Date.now() };
    h.leaderboard = lb;
    h.reveal = null;
    h.break = null;
    h.question = null;
    h.paused = false;
    h.endsAt = null;
    h.startedAt = null;
    h.remainingMs = null;
    h.autoNextAt = null;
    bump(); publishState(); renderHost();
  }

  function hostNext() {
    if (!h) return;
    if (h.phase === 'lobby') {
      adoptLocalPlayer();
      if (!h.players.length && !window.confirm('Nėra prisijungusių žaidėjų. Pradėti žaidimą vis tiek?')) return;
      beginQuestion(0);
      return;
    }
    if (h.phase === 'reveal') {
      const nextIndex = Number(h.qIndex) + 1;
      if (nextIndex >= totalQ()) { finishGame(); return; }
      beginQuestion(nextIndex);
      return;
    }
  }

  function endGame() {
    if (!h) return;
    if (!window.confirm('Baigti žaidimą ir išjungti rezultatų lentelę ekrane?')) return;
    endingGame = true;
    const oldRoom = room;
    const payload = JSON.parse(JSON.stringify(h));
    payload.phase = 'ended';
    payload.final = null;
    payload.leaderboard = [];
    payload.rev = (h.rev || 0) + 1;
    payload.serverNow = Date.now();
    const sendEnded = () => {
      if (!client || !T || !endingGame) return;
      try {
        GP.publishJSON(client, T.state, payload, { qos: 0, retain: true });
        GP.publishJSON(client, GP.DISCOVERY_TOPIC, { room: '', hostId: h.hostId, phase: 'ended', ts: Date.now() });
      } catch (e) {}
    };
    sendEnded();
    setTimeout(sendEnded, 220);
    setTimeout(sendEnded, 480);
    try { GP.localSet(savedKey(oldRoom), ''); } catch (e) {}
    sessionRemove(AUTH_KEY); try { GP.localRemove(LOCAL_AUTH); } catch (e) {}
    setTimeout(() => {
      if (client) { try { client.end(true); } catch (e) {} }
      location.href = 'about.html';
    }, 850);
  }

  function startNewGame() {
    if (!h) return;
    if (['question', 'reveal', 'break'].includes(h.phase)) {
      if (!window.confirm('Pradėti naują žaidimą? Dabartiniai rezultatai liks sename kambaryje.')) return;
    }
    let nr;
    do { nr = GP.makeRoom(); } while (nr === room);
    if (client) {
      try { client.unsubscribe([T.join, T.answer, T.state]); } catch (e) {}
    }
    room = nr;
    T = GP.topics(room);
    const keepHostId = h.hostId;
    const keepMode = h.mode;
    const keepTotal = h.totalQuestions || TOTAL;
    h = blankHost();
    h.hostId = keepHostId;
    h.mode = keepMode === 'auto' ? 'auto' : 'manual';
    h.totalQuestions = clampTotal(keepTotal);
    answers = {};
    hostReady = true;
    setupRoomUI();
    try { history.replaceState(null, '', '?room=' + room); } catch (e) {}
    if (client) {
      subscribeHost();
    }
    bump(); publishState(); publishHeartbeat(); renderHost();
    GP.toast('Sukurtas naujas kambarys ' + room, 'ok');
  }

  // ---------- MQTT ----------
  function subscribeHost() {
    if (!client || !T) return;
    try { client.subscribe([T.join, T.answer], { qos: 1 }); } catch (e) {}
    try { client.subscribe([T.state], { qos: 0 }); } catch (e) {}
  }
  function ensureClient() {
    if (client) return;
    client = GP.connectMQTT('gp-host-' + GP.uuid().slice(0, 14), {
      onConnect() {
        window.__hdbg.connect++;
        hostConnected = true;
        updateHostLive();
        if (hostReady && T) {
          try { client.subscribe([T.join, T.answer, T.state], { qos: 0 }); } catch (e) {}
          publishHeartbeat();
          if (h && h.phase !== 'ended') {
            awaitingAdopt = true;
            adoptBest = null;
            clearTimeout(adoptTimer);
            adoptTimer = setTimeout(() => {
              if (!awaitingAdopt) return;
              awaitingAdopt = false;
              if (adoptBest && (Number(adoptBest.rev) || 0) > (Number(h.rev) || 0)) {
                const best = adoptBest; adoptBest = null;
                applyTakeover(best);
              } else {
                adoptBest = null;
                bump(); publishState(); publishHeartbeat();
              }
            }, 900);
          } else {
            publishState();
          }
        }
      },
      onReconnect() { hostConnected = false; updateHostLive(); },
      onOffline() { hostConnected = false; updateHostLive(); },
      onClose() { hostConnected = false; updateHostLive(); },
      onError(err) { hostConnected = false; updateHostLive(); console.warn('MQTT', err && err.message); }
    });
    client.on('message', (topic, payload) => {
      if (endingGame || !hostReady || !h || !T) return;
      let data = null;
      try { data = JSON.parse(payload.toString()); } catch (e) { return; }
      if (!data) return;
      if (data.room && GP.cleanRoom(data.room) !== room) return;
      if (topic === T.state) { handleTakeover(data); return; }
      if (topic !== T.join && topic !== T.answer) return;
      if (topic === T.answer) window.__hdbg.answerMsg++;
      if (topic === T.join) handleJoin(data);
      else if (topic === T.answer) handleAnswer(data);
    });
  }
  function updateHostLive() {
    if (!els.hostLive) return;
    els.hostLive.classList.toggle('offline', !hostConnected);
    els.hostLive.textContent = hostConnected ? 'LIVE' : 'BE RYŠIO';
  }

  function applyTakeover(data) {
    const dataRev = Number(data.rev) || 0;
    if (!data || dataRev <= (Number(h && h.rev) || 0)) return;
    awaitingAdopt = false;
    adoptBest = null;
    if (adoptTimer) { clearTimeout(adoptTimer); adoptTimer = null; }
    const keepHostId = (h && h.hostId) || data.hostId;
    h = normalizeRestored(data, room);
    h.hostId = data.hostId || keepHostId;
    delete h._tvTakeover;
    delete h._tvAt;
    delete h.currentAnswers;
    if (h.phase === 'question' && h.question && data.currentAnswers && typeof data.currentAnswers === 'object') {
      answers = {};
      answers[h.question.id] = data.currentAnswers;
    }
    h.serverNow = Date.now();
    saveHost();
    renderHost();
    publishState();
    publishHeartbeat();
  }
  function handleTakeover(data) {
    if (!data || !data._tvTakeover || !h) return;
    const dataRev = Number(data.rev) || 0;
    if (dataRev <= (Number(h.rev) || 0)) return;
    if (awaitingAdopt) {
      const bestRev = adoptBest ? (Number(adoptBest.rev) || 0) : -1;
      const bestAt = adoptBest ? (Number(adoptBest._tvAt) || 0) : -1;
      if (!adoptBest || dataRev > bestRev || (dataRev === bestRev && (Number(data._tvAt) || 0) >= bestAt)) adoptBest = data;
      return;
    }
    applyTakeover(data);
  }

  function handleJoin(d) {
    const name = GP.cleanName(d.name);
    const pid = String(d.playerId || '');
    if (!name || !pid || pid.length > 90) return;
    const existing = h.players.find(p => p.id === pid);
    if (existing) {
      // same device reconnecting — acknowledge with fresh state
      if (GP.normName(existing.name) !== GP.normName(name)) {
        if (h.players.some(p => p.id !== pid && GP.normName(p.name) === GP.normName(name))) {
          sendNotice(pid, 'name_taken'); return;
        }
        existing.name = name;
        if (h.reveal && Array.isArray(h.reveal.results)) {
          const r = h.reveal.results.find(x => x.playerId === pid); if (r) r.name = name;
        }
        if (h.leaderboard) { const r = h.leaderboard.find(x => x.playerId === pid); if (r) r.name = name; }
      }
      bump(); scheduleStateBroadcast(80); scheduleHostRender(80);
      return;
    }
    if (h.phase === 'final') { sendNotice(pid, 'finished'); return; }
    if (h.players.some(p => GP.normName(p.name) === GP.normName(name))) {
      sendNotice(pid, 'name_taken'); return;
    }
    h.players.push({ id: pid, name, score: 0, joinedAt: Date.now() });
    h.players.sort((a, b) => a.joinedAt - b.joinedAt);
    if (h.phase === 'break') {
      h.leaderboard = makeLeaderboard();
      if (h.break) h.break.leaderboard = h.leaderboard;
    }
    bump(); scheduleStateBroadcast(80); scheduleHostRender(80);
  }

  function handleAnswer(d) {
    const rej = (k) => { window.__hdbg.reject[k] = (window.__hdbg.reject[k] || 0) + 1; };
    if (h.phase !== 'question' || h.paused || !h.question) { rej('phase'); return; }
    const q = questions[h.qIndex];
    if (!q || d.qid !== q.id) { rej('qid'); return; }
    // Trust the player's remaining time at click (clock-skew safe); allow late delivery during the grace window.
    const sentRem = Number(d.sentRemainingMs);
    const withinTime = Number.isFinite(sentRem) ? sentRem >= -150 : (Date.now() <= h.endsAt + REVEAL_GRACE_MS);
    if (!withinTime) { rej('time'); return; }
    const pid = String(d.playerId || '');
    if (!h.players.some(p => p.id === pid)) { rej('player'); return; }
    const cents = Number(d.guessCents);
    if (!Number.isInteger(cents) || cents < 1 || cents > 9999999) { rej('cents'); return; }
    if (!answers[q.id]) answers[q.id] = {};
    if (answers[q.id][pid]) { rej('dup'); return; } // duplicate retry, already counted
    answers[q.id][pid] = { guessCents: cents, ts: Date.now() };
    window.__hdbg.accepted++;
    if (!h.answeredIds.includes(pid)) h.answeredIds.push(pid);
    const all = h.players.length > 0 && h.players.every(p => answers[q.id][p.id]);
    if (all) { revealQuestion('all'); return; }
    bump(); scheduleHostRender(100); scheduleStateBroadcast(100);
  }

  // ---------- host UI ----------
  function updateTimerUI() {
    if (!h) return;
    const box = els.ctrlTimerBox, el = els.ctrlTimer;
    if (!box || !el) return;
    if (h.phase === 'question') {
      const rem = h.paused ? Math.max(0, Number(h.remainingMs) || 0) : Math.max(0, h.endsAt - Date.now());
      const sec = rem <= 0 ? 0 : Math.ceil(rem / 1000);
      el.textContent = String(sec);
      box.classList.toggle('danger', !h.paused && sec <= 5);
      box.classList.toggle('paused', !!h.paused);
    } else {
      el.textContent = '—';
      box.classList.remove('danger', 'paused');
    }
  }

  function hostTick() {
    if (endingGame || !hostReady || !h) return;
    if (h.phase === 'question' && !h.paused && h.endsAt && Date.now() >= h.endsAt + REVEAL_GRACE_MS) {
      revealQuestion('time');
      return;
    }
    if (h.mode === 'auto' && h.autoNextAt && !h.paused && h.phase === 'reveal' && Date.now() >= h.autoNextAt) {
      h.autoNextAt = null;
      hostNext();
      return;
    }
    updateTimerUI();
    updateAutoNextButton();
    if (Date.now() - lastLocalAdopt > 600) {
      lastLocalAdopt = Date.now();
      if (adoptLocalPlayer()) return;
    }
    // Public EMQX brokers do not persist retained messages, so re-broadcast the current
    // authoritative state periodically with the same rev. Clients skip DOM rebuilds
    // when the revision is unchanged; this makes late joins / refreshes instant.
    if (h && Date.now() - lastBroadcast > 1200) {
      lastBroadcast = Date.now();
      publishState();
    }
  }

  function setTotalQuestions(v) {
    if (!h) return;
    if (h.phase !== 'lobby') { if (els.countInput) els.countInput.value = String(totalQ()); GP.toast('Klausimų skaičių galima keisti tik prieš startą', 'error'); return; }
    const n = clampTotal(v);
    if (h.totalQuestions === n) { syncCountUI(true); return; }
    h.totalQuestions = n;
    bump(); publishState(); renderHost(); syncCountUI(true);
  }
  function syncCountUI(force) {
    if (!els.countInput) return;
    if (force || document.activeElement !== els.countInput) els.countInput.value = String(totalQ());
  }
  function commitCountInput() {
    if (!els.countInput) return;
    const v = Number(String(els.countInput.value || '').trim());
    if (Number.isFinite(v) && v >= MIN_TOTAL_Q && v <= TOTAL) setTotalQuestions(v);
    else { els.countInput.value = String(totalQ()); GP.toast(`Įvesk skaičių nuo ${MIN_TOTAL_Q} iki ${TOTAL}`, 'error'); }
  }

  function setMode(mode) {
    if (!h) return;
    const m = mode === 'auto' ? 'auto' : 'manual';
    if (h.mode === m) { syncModeUI(true); return; }
    h.mode = m;
    if (m === 'auto' && h.phase === 'reveal') h.autoNextAt = Date.now() + 15000;
    else if (m === 'manual') h.autoNextAt = null;
    bump(); publishState(); renderHost();
  }
  function syncModeUI() {
    if (!els.modeBox) return;
    els.modeBox.querySelectorAll('[data-host-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.hostMode === (h && h.mode === 'auto' ? 'auto' : 'manual'));
      btn.setAttribute('aria-pressed', btn.classList.contains('active') ? 'true' : 'false');
    });
    if (els.modeNote) els.modeNote.textContent = (h && h.mode === 'auto')
      ? 'Automatinis: rezultatų lentelė rodoma 15 s, tada kitas klausimas įsijungs pats'
      : 'Rankinis: pats spaudi „Kitas klausimas“';
  }
  function updateAutoNextButton() {
    if (!h || h.mode !== 'auto' || !h.autoNextAt || h.phase !== 'reveal') return;
    const btn = els.ctrlActions && els.ctrlActions.querySelector('[data-action="next"]');
    if (!btn) return;
    const sec = Math.max(0, Math.ceil((h.autoNextAt - Date.now()) / 1000));
    if (h.phase === 'reveal') {
      const nextIndex = Number(h.qIndex) + 1;
      if (nextIndex >= totalQ()) btn.textContent = `🏆 Rezultatai po ${sec} s (arba spausk dabar)`;
      else btn.textContent = `⏭ Kitas klausimas po ${sec} s (arba spausk dabar)`;
    }
  }

  function renderHost() {
    if (!h) return;
    if (els.hostQrCard) els.hostQrCard.classList.toggle('hidden', h.phase !== 'lobby');
    updateTimerUI();
    syncModeUI();
    syncCountUI(false);
    syncDurationUI(false);
    if (els.countBox) els.countBox.classList.toggle('hidden', h.phase !== 'lobby');
    if (els.statusEndBtn) els.statusEndBtn.classList.toggle('hidden', h.phase === 'lobby' || h.phase === 'ended');
    const players = h.players || [];
    const phase = h.phase;
    const q = h.question;
    let phaseLabel = 'LOBY', qnum = '', questionHTML = '', hint = '', actions = '';
    let metricsAnswered = '—';

    if (phase === 'lobby') {
      phaseLabel = 'LOBY · LAUKIAMA STARTO';
      qnum = players.length + (players.length === 1 ? ' žaidėjas' : ' žaidėjų');
      questionHTML = `<div class="ctrl-empty">${players.length
        ? 'Parodyk QR ekrane — žaidėjai jungiasi vardais. Paspausk „Pradėti žaidimą“, kai būsite pasiruošę.'
        : 'Dar niekas neprisijungė. Parodyk QR kodą ekrane arba telefone ir pakviesk žaidėjus.'}</div>`;
      actions = `<button class="btn btn-primary btn-lg" data-action="start">▶ Pradėti žaidimą</button>`;
      hint = `<b>Pirmas klausimas prasidės iškart paspaudus.</b> ${totalQ()} klausimų · ${currentDurationSec()} sek. klausimui. Klausimų skaičių gali keisti tik dabar, prieš startą.`;
      metricsAnswered = '—';
    } else if (phase === 'question') {
      phaseLabel = h.paused ? 'PAUZĖ' : 'KLAUSIMAS';
      qnum = `${q.n} / ${totalQ()}`;
      const first = q.images && q.images[0];
      questionHTML = `<img class="ctrl-thumb" src="${esc(first || '')}" alt=""><div class="ctrl-qtext"><p class="ctrl-qname">${esc(q.name)}</p><p class="ctrl-qmeta">Gamintojas: ${esc(q.manufacturer)}<br>Pardavėjas: ${esc(q.seller)}</p></div>`;
      metricsAnswered = `${(h.answeredIds || []).length}/${players.length}`;
      if (h.paused) {
        const sec = Math.ceil((Number(h.remainingMs) || 0) / 1000);
        actions = `<button class="btn btn-primary btn-lg" data-action="pause">▶ Tęsti laiką</button>`;
        hint = `<b>Pauzė.</b> Laikas sustabdytas ties ${sec} s. Žaidėjai negali siųsti atsakymų, ekranas rodo „Pauzė“. Paspausk „Tęsti laiką“, kai būsite pasiruošę.`;
      } else {
        actions = `<button class="btn btn-coral btn-lg" data-action="revealNow">Parodyti atsakymus dabar</button><button class="btn btn-ghost" data-action="pause">⏸ Pauzė</button>`;
        hint = `<b>Kai atsakys visi žaidėjai arba baigsis ${currentDurationSec()} s, atsakymai parodomi automatiškai.</b> Norėdamas sustabdyti laiką diskusijai, spausk „Pauzė“.`;
      }
    } else if (phase === 'reveal') {
      const rev = h.reveal || {};
      phaseLabel = 'ATSAKYMAI · LENTELĖ';
      qnum = `${Number(h.qIndex) + 1} / ${totalQ()}`;
      if (q) {
        questionHTML = `<img class="ctrl-thumb" src="${esc((q.images || [])[0] || '')}" alt=""><div class="ctrl-qtext"><p class="ctrl-qname">${esc(q.name)}</p><p class="ctrl-qmeta">Tikroji kaina: <b style="color:var(--gold)">${GP.formatEUR(rev.priceCents)}</b> · ${esc(rev.sourceName || 'pigu.lt')}</p></div>`;
      }
      metricsAnswered = `${rev.answeredCount || 0}/${players.length}`;
      actions = `<button class="btn btn-primary btn-lg" data-action="next">Kitas klausimas →</button>`;
      hint = h.mode === 'auto'
        ? `<b>Automatinis režimas.</b> Lentelė su spėjimais ir 3/2/1 taškais lieka 15 s, tada kitas klausimas įsijungs pats. Gali spausti anksčiau.`
        : `Kitas klausimas: <b>${Number(h.qIndex) + 1 + 1} / ${totalQ()}</b>. Paspausk, kai žaidėjai pamatys kainą ir lentelę.`;
    } else if (phase === 'final') {
      const fin = h.final || {};
      const lb = fin.leaderboard || h.leaderboard || [];
      phaseLabel = 'PABAIGA';
      qnum = `${totalQ()} / ${totalQ()}`;
      questionHTML = `<div class="ctrl-empty">🏆 <b>Žaidimas baigtas.</b> ${lb[0] ? `Laimėtojas — ${esc(lb[0].name)} (${lb[0].score} tšk.)` : 'Rezultatų nėra.'} Ekrane rodoma galutinė lentelė.</div>`;
      actions = `<button class="btn btn-primary btn-lg" data-action="newGame">Naujas žaidimas</button><button class="btn btn-ghost" data-action="endGame">Baigti žaidimą</button>`;
      hint = `<b>Galutinė lentelė ekrane išliks tol, kol paspausi „Naujas žaidimas“ arba „Baigti žaidimą“.</b> Naujas žaidimas sukurs naują kambarį ir QR; „Baigti žaidimą“ grąžins ekraną į laukimą.`;
    }

    if (phase === 'reveal') {
      const nextIndex = Number(h.qIndex) + 1;
      const nextBtn = els.ctrlActions.querySelector('[data-action="next"]');
      // Label depends on what comes after this reveal
      if (nextBtn) {
        if (nextIndex >= totalQ()) nextBtn.textContent = '🏆 Rodyti galutinius rezultatus';
        else nextBtn.textContent = 'Kitas klausimas →';
      }
      if (nextIndex >= totalQ()) hint = `<b>Paskutinis klausimas atsakytas.</b> Paspausk ir parodyk galutinę lentelę.`;
    }

    els.ctrlPhase.textContent = phaseLabel;
    els.ctrlQnum.textContent = qnum;
    els.ctrlQuestionBlock.innerHTML = questionHTML;
    els.ctrlPlayers.textContent = String(players.length);
    els.ctrlAnswered.textContent = metricsAnswered;
    els.ctrlActions.innerHTML = actions;
    els.ctrlHint.innerHTML = hint;

    // mini leaderboard
    const board = currentBoardForHost();
    if (board.length && (phase === 'reveal' || phase === 'break' || phase === 'final')) {
      els.ctrlMiniBoard.innerHTML = board.slice(0, 5).map((r, i) => `
        <div class="ctrl-mini-row"><span class="pos">${i + 1}</span><span class="nm">${esc(r.name)}${phase === 'reveal' ? `<small> · ${r.answered && r.guessCents != null ? 'spėjo ' + GP.formatEUR(r.guessCents) : 'neatsakė'}${(Number(r.lastPoints) || 0) > 0 ? ' · +' + r.lastPoints : ''}</small>` : ''}</span><span class="sc">${Number(r.score) || 0} tšk.</span></div>`).join('')
        + (board.length > 5 ? `<div class="ctrl-empty" style="font-size:10px;padding:2px 0">…ir dar ${board.length - 5}</div>` : '');
    } else {
      els.ctrlMiniBoard.innerHTML = '';
    }

    // label on reveal button when generated
    if (phase === 'reveal') {
      const nextIndex = Number(h.qIndex) + 1;
      const btn = els.ctrlActions.querySelector('[data-action="next"]');
      if (btn) {
        if (nextIndex >= totalQ()) btn.textContent = '🏆 Rodyti galutinius rezultatus';
        else btn.textContent = 'Kitas klausimas →';
      }
    }
  }

  // ---------- setup / room UI ----------
  function setupRoomUI() {
    try { GP.localSet(LAST_ROOM, room); } catch (e) {}
    els.roomCode.textContent = room;
    els.qrModalCode.textContent = room;
    els.qrModalImage.innerHTML = '';
    const purl = GP.playerUrl(room);
    const qr = GP.makeQR(purl);
    if (els.hostQrRoom) els.hostQrRoom.textContent = room;
    if (els.hostQrImage) els.hostQrImage.innerHTML = qr || '<span style="font-size:11px;padding:6px;color:#333;display:block">QR</span>';
    if (els.hostQrTest) els.hostQrTest.href = purl;
    const surl = GP.screenUrl(room);
    els.openScreenLink.href = surl;
    els.screenLinkSmall.href = surl;
    els.screenFrame.src = surl + '&embed=1';
    els.qrModal.classList.remove('show');
  }

  function enterApp() {
    els.loginView.style.display = 'none';
    els.hostApp.style.display = 'block';
    const qs = new URLSearchParams(location.search);
    let wanted = GP.cleanRoom(qs.get('room') || '');
    if (!wanted && !FRESH_START) wanted = GP.cleanRoom(GP.localGet(LAST_ROOM, '') || '');
    let restored = null;
    if (!FRESH_START && wanted.length === 4) restored = loadSaved(wanted);
    if (restored) {
      room = wanted;
      T = GP.topics(room);
      h = normalizeRestored(restored.host, room);
      answers = restored.answers && typeof restored.answers === 'object' ? restored.answers : {};
      hostReady = true;
      setupRoomUI();
      ensureClient();
      if (client) {
        subscribeHost();
      }
      renderHost();
      try { history.replaceState(null, '', '?room=' + room); } catch (e) {}
    } else {
      room = GP.makeRoom();
      T = GP.topics(room);
      h = blankHost();
      answers = {};
      hostReady = true;
      setupRoomUI();
      ensureClient();
      if (client) {
        subscribeHost();
      }
      bump(); publishState(); renderHost();
      try { history.replaceState(null, '', '?room=' + room); } catch (e) {}
    }
    if (!tickStarted) {
      tickStarted = true;
      setInterval(hostTick, 100);
      setInterval(publishHeartbeat, 3000);
    }
    publishHeartbeat();
  }

  // ---------- auth ----------
  function tryLogin() {
    if (!dataLoaded) { els.pwError.textContent = 'Kraunami klausimai… bandyk dar kartą po sekundės.'; return; }
    const pw = els.pwInput.value;
    if (pw !== HOST_PASSWORD) {
      els.pwError.textContent = 'Neteisingas slaptažodis. Bandyk dar kartą.';
      els.pwInput.select();
      return;
    }
    els.pwError.textContent = '';
    sessionSet(AUTH_KEY, '1');
    try { GP.localSet(LOCAL_AUTH, '1'); } catch (e) {}
    if (!entered) { entered = true; enterApp(); }
  }
  els.loginForm.addEventListener('submit', (e) => { e.preventDefault(); tryLogin(); });
  els.pwInput.addEventListener('input', () => { els.pwError.textContent = ''; });
  els.pwToggle.addEventListener('click', () => {
    const show = els.pwInput.type === 'password';
    els.pwInput.type = show ? 'text' : 'password';
    els.pwToggle.setAttribute('aria-label', show ? 'Slėpti slaptažodį' : 'Rodyti slaptažodį');
    els.pwToggle.textContent = show ? '🙈' : '👁';
  });
  els.logoutBtn.addEventListener('click', () => {
    sessionRemove(AUTH_KEY); try { GP.localRemove(LOCAL_AUTH); } catch (e) {}
    if (client) { try { client.end(true); } catch (e) {} }
    location.href = 'about.html';
  });

  // ---------- UI actions ----------
  function commitDurationInput() {
    const raw = String(els.durationInput.value || '').trim();
    const v = parseInt(raw, 10);
    if (!raw || !Number.isFinite(v)) { syncDurationUI(true); return; }
    setDurationSec(v);
  }
  if (els.durationInput) {
    els.durationInput.addEventListener('change', commitDurationInput);
    els.durationInput.addEventListener('blur', commitDurationInput);
    els.durationInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); els.durationInput.blur(); } });
  }
  if (els.countInput) {
    els.countInput.addEventListener('change', commitCountInput);
    els.countInput.addEventListener('blur', commitCountInput);
    els.countInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); els.countInput.blur(); } });
  }
  if (els.countBox) {
    els.countBox.addEventListener('click', (e) => {
      const step = e.target.closest('[data-count-step]');
      const set = e.target.closest('[data-count-set]');
      if (step) setTotalQuestions(totalQ() + Number(step.dataset.countStep));
      else if (set) setTotalQuestions(Number(set.dataset.countSet));
    });
  }
  if (els.modeBox) {
    els.modeBox.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-host-mode]');
      if (btn) setMode(btn.dataset.hostMode);
    });
  }
  if (els.durationBox) {
    els.durationBox.addEventListener('click', (e) => {
      const step = e.target.closest('[data-duration-step]');
      const set = e.target.closest('[data-duration-set]');
      if (step) setDurationSec(currentDurationSec() + Number(step.dataset.durationStep));
      else if (set) setDurationSec(Number(set.dataset.durationSet));
    });
  }
  if (els.statusEndBtn) els.statusEndBtn.addEventListener('click', () => endGame());
  els.ctrlActions.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.action;
    if (act === 'start' || act === 'next') hostNext();
    else if (act === 'revealNow') { if (h && h.phase === 'question' && !h.paused) revealQuestion('manual'); }
    else if (act === 'pause' || act === 'resume') togglePause();
    else if (act === 'newGame') startNewGame();
    else if (act === 'endGame') endGame();
  });

  function copyText(text, okMsg) {
    const finish = (ok) => GP.toast(ok ? (okMsg || 'Nukopijuota') : 'Nepavyko kopijuoti', ok ? 'ok' : 'error');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => finish(true)).catch(() => finish(false));
    } else {
      try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta); finish(ok);
      } catch (e) { finish(false); }
    }
  }
  els.copyPlayerBtn.addEventListener('click', () => copyText(GP.playerUrl(room), 'Žaidėjo nuoroda nukopijuota'));
  els.openQrBtn.addEventListener('click', () => {
    if (!room) return;
    els.qrModalCode.textContent = room;
    els.qrModalImage.innerHTML = GP.makeQR(GP.playerUrl(room)) || '<div style="padding:30px;color:#333">QR kodas neįkeltas</div>';
    els.qrModal.classList.add('show');
  });
  els.qrModalClose.addEventListener('click', () => els.qrModal.classList.remove('show'));
  els.qrModal.addEventListener('click', (e) => { if (e.target === els.qrModal) els.qrModal.classList.remove('show'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') els.qrModal.classList.remove('show'); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && hostReady && h) hostTick(); });

  // ---------- load data ----------
  fetch('data/questions.json', { cache: 'no-store' })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(data => {
      meta = data.meta || null;
      questions = data.questions || [];
      dataLoaded = questions.length === 100 && !!(meta && meta.durationMs);
      if (!dataLoaded) {
        dataLoaded = questions.length > 0;
        if (!meta) meta = { durationMs: DURATION_MS };
      }
      if (FRESH_START) { sessionRemove(AUTH_KEY); try { GP.localRemove(LOCAL_AUTH); } catch (e) {} els.loginView.style.display = ''; els.hostApp.style.display = 'none'; els.pwInput.focus(); }
      else if ((sessionGet(AUTH_KEY) === '1' || GP.localGet(LOCAL_AUTH, '') === '1') && !entered) { entered = true; enterApp(); }
    })
    .catch(err => {
      els.pwError.textContent = 'Nepavyko įkelti klausimų duomenų. Patikrink internetą ir perkrauk puslapį.';
      console.error(err);
    });

  // preload fonts not necessary
  els.pwInput.focus();
})();
