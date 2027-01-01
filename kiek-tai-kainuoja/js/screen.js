(function () {
  const params = new URLSearchParams(location.search);
  let room = GP.cleanRoom(params.get('room') || '');
  if (!room) { try { const savedR = GP.cleanRoom(localStorage.getItem('gp_tv_room') || ''); if (savedR.length === 4) room = savedR; } catch (e) {} }
  let T = room.length === 4 ? GP.topics(room) : null;
  let savedTv = null;
  if (room.length === 4) { try { const rawTv = localStorage.getItem('gp_tv_state_' + room); if (rawTv) savedTv = JSON.parse(rawTv); } catch (e) {} }
  const $ = (id) => document.getElementById(id);
  const esc = GP.escapeHTML;

  const els = {
    root: $('screenRoot'),
    live: $('screenLive'), room: $('screenRoom'), stageChip: $('screenStageChip'),
    timer: $('screenTimer'), timerNum: $('screenTimerNum'),
    views: { lobby: $('viewLobby'), question: $('viewQuestion'), reveal: $('viewReveal'), break: $('viewBreak'), final: $('viewFinal') },
    wait: $('screenWait'), waitBig: $('waitBig'), waitSub: $('waitSub'), waitQr: $('waitQr'),
    pause: $('screenPause')
  };

  if (els.waitQr) {
    const hostUrl = new URL('host.html', location.href);
    hostUrl.searchParams.set('new', '1');
    hostUrl.searchParams.set('v', String(Date.now()));
    const hostUrlStr = hostUrl.href;
    els.waitQr.innerHTML = GP.makeQR(hostUrlStr) || '<div style="padding:20px;color:#333">QR</div>';
  }

  els.room.innerHTML = room.length === 4 ? 'Kambarys <b>' + esc(room) + '</b>' : 'Kambarys <b>—</b>';
  let state = null;
  let lastHostSeen = 0;
  let lastPhase = null;
  let renderedQid = null;
  let waitForHostShown = true;
  let lobbyShellRoom = null;
  let qrCache = '';
  let sparseWait = false; // missing initial state vs. lost host
  let client;
  let questionBank = null;
  let attachedAt = room.length === 4 ? Date.now() : 0;
  let attachedHostId = '';
  let fireworksRaf = 0;
  let fireworksKey = '';
  let fbAfterRevealAt = 0;
  let fbAfterBreakAt = 0;
  let fbReassertTimer = 0;
  window.__sdbg = { states: 0, skipped: 0, reassert: 0, render: 0, lastRev: 0, phase: '', lastKind: '' };

  function tvSaveRoom(r) { try { if (r) localStorage.setItem('gp_tv_room', r); } catch (e) {} }
  function cacheTvState(raw) {
    if (!room || !raw) return;
    try { localStorage.setItem('gp_tv_state_' + room, JSON.stringify({ savedAt: Date.now(), state: raw })); } catch (e) {}
  }
  if (room.length === 4) tvSaveRoom(room);

  function preloadIndexRange(start, count) {
    if (!questionBank || !questionBank.length) return;
    const from = Math.max(0, Number(start) || 0);
    const to = Math.min(questionBank.length, from + (count || 3));
    for (let i = from; i < to; i++) GP.preloadQuestion(questionBank[i]);
  }

  // For the waiting overlay, show "laukiama" until the first state, then hide.
  function showWait(big, sub) {
    els.waitBig.textContent = big;
    els.waitSub.textContent = sub;
    els.wait.classList.add('show');
    waitForHostShown = true;
  }
  function hideWait() {
    els.wait.classList.remove('show');
    waitForHostShown = false;
  }

  function setView(phase) {
    for (const k in els.views) els.views[k].classList.toggle('active', k === phase);
  }

  // TV/projector pages with no keyboard/mouse follow the organiser automatically.
  function attachRoom(newRoom, hostId) {
    newRoom = GP.cleanRoom(newRoom || '');
    if (newRoom.length !== 4) return;
    if (hostId) attachedHostId = attachedHostId || String(hostId);
    if (newRoom === room) return;
    const oldT = T;
    if (client && oldT) {
      try { client.unsubscribe([oldT.state, oldT.hb, oldT.join, oldT.answer]); } catch (e) {}
    }
    room = newRoom;
    T = GP.topics(room);
    tvSaveRoom(room);
    attachedAt = Date.now();
    if (hostId) attachedHostId = String(hostId);
    stopFireworks(); fireworksKey = ''; fbAfterRevealAt = 0; fbAfterBreakAt = 0;
    state = null; lastHostSeen = 0; lastPhase = null; renderedQid = null;
    lobbyShellRoom = null; qrCache = ''; hasStateOnce = false;
    if (els.root) els.root.classList.remove('many-players');
    if (els.views.question) els.views.question.style.gridTemplateColumns = '';
    if (els.views.reveal) els.views.reveal.style.gridTemplateColumns = '';
    els.room.innerHTML = 'Kambarys <b>' + esc(room) + '</b>';
    setView(null);
    if (els.root) els.root.classList.add('is-lobby');
    els.timer.classList.remove('on', 'danger', 'paused');
    els.pause.classList.remove('show');
    showWait('LAUKIAMA ORGANIZATORIAUS', 'Nuskenuok QR kodu ir atidaryk valdymą telefone');
    if (client) {
      try { client.subscribe([T.join, T.answer], { qos: 1 }); client.subscribe([T.state, T.hb], { qos: 0 }); } catch (e) {}
    }
  }

  function handleDirectory(d) {
    const dirRoom = GP.cleanRoom(d.room || '');
    if (dirRoom.length !== 4) return;
    const ts = Number(d.ts) || 0;
    if (ts && Date.now() - ts > 20000) return; // stale organiser heartbeat
    const hostId = String(d.hostId || '');
    if (!room) { attachRoom(dirRoom, hostId); return; }
    if (dirRoom === room) {
      if (!attachedHostId && hostId) attachedHostId = hostId;
      return;
    }
    if (state && state.phase === 'ended') { attachedHostId = ''; attachRoom(dirRoom, hostId); return; }
    const sameHost = !!(hostId && attachedHostId && hostId === attachedHostId);
    const staleAtStartup = !hasStateOnce && Date.now() - attachedAt > 1500 && Date.now() - lastHostSeen > 3000;
    const silent = Date.now() - attachedAt > 4500 && Date.now() - lastHostSeen > 5000;
    if (sameHost || staleAtStartup || silent) attachRoom(dirRoom, hostId);
  }

  function boardRows(list, opts) {
    opts = opts || {};
    const start = opts.start || 0;
    return (list || []).map((r, idx) => {
      const rank = start + idx + 1;
      const lp = Number(r.lastPoints) || 0;
      const gainText = lp > 0 ? '+' + lp : '0';
      const gainCls = lp === 3 ? ' g3' : lp === 2 ? ' g2' : lp === 1 ? ' g1' : '';
      const hide = opts.hideGain ? ' hide-gain' : '';
      const topCls = rank <= 3 ? ' r' + rank : '';
      const sub = [];
      if (r.answered && r.guessCents) sub.push('spėjimas ' + GP.formatEUR(r.guessCents));
      else if (r.answered === false) sub.push('neatsakė');
      if (opts.showDiff && r.diffCents !== undefined && r.diffCents !== null) sub.push('skirtis ' + GP.formatEUR(r.diffCents));
      return `<div class="lb-row${topCls}${hide}">
        <span class="lb-rank">${rank}</span>
        <span class="lb-info"><span class="lb-name">${esc(r.name)}</span>${sub.length ? `<span class="lb-sub">${esc(sub.join(' · '))}</span>` : ''}</span>
        <span class="lb-gain${gainCls}">${gainText}</span>
        <span class="lb-total">${Number(r.score) || 0}<small> tšk.</small></span>
      </div>`;
    }).join('');
  }
  function listCols(n) {
    if (n > 24) return ' cols-2 dense';
    if (n > 10) return ' cols-2';
    return '';
  }

  function stateTotal(st) { return Math.max(1, Math.min((questionBank && questionBank.length) || 100, Number(st && st.totalQuestions) || 100)); }

  function fitRoster(listEl, count) {
    if (!listEl) return;
    if (!count) {
      listEl.style.gridTemplateColumns = '';
      listEl.style.gridAutoRows = '';
      listEl.style.alignContent = '';
      listEl.style.removeProperty('--row-fs');
      return;
    }
    const cols = count <= 8 ? 1 : count <= 24 ? 2 : count <= 45 ? 3 : 4;
    const gap = count > 24 ? 4 : count > 12 ? 6 : 8;
    const H = listEl.clientHeight || Math.max(320, window.innerHeight * 0.72);
    const W = listEl.clientWidth || 900;
    const rows = Math.ceil(count / cols);
    const availRow = Math.max(16, (H - gap * (rows - 1)) / rows);
    // Big chunky buttons for 1–4 players; shrink progressively as more people join.
    let maxRow = 140, maxFs = 44;
    if (count === 1) { maxRow = 230; maxFs = 84; }
    else if (count === 2) { maxRow = 200; maxFs = 70; }
    else if (count <= 4) { maxRow = 170; maxFs = 58; }
    else if (count <= 8) { maxRow = 140; maxFs = 50; }
    const rowH = Math.min(maxRow, availRow);
    const names = Array.from(listEl.querySelectorAll('.tv-player-name'));
    const maxLen = Math.max(4, ...names.map(n => (n.textContent || '').length));
    const perCol = Math.max(120, (W - gap * (cols - 1)) / cols - 80);
    const widthCap = (perCol / maxLen) * 1.45;
    const fs = Math.max(10, Math.min(maxFs, rowH * 0.5, widthCap));
    listEl.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    listEl.style.gridAutoRows = rowH.toFixed(1) + 'px';
    listEl.style.alignContent = 'start';
    listEl.style.setProperty('--row-fs', fs.toFixed(1) + 'px');
    listEl.style.setProperty('--row-gap', gap + 'px');
  }

  function fitBoardList(listEl, count) {
    if (!listEl) return;
    if (!count) { listEl.style.removeProperty('--board-fs'); return; }
    const W = listEl.clientWidth || 300;
    const gap = count > 16 ? 3 : 5;
    const cols = count <= 10 ? 1 : Math.max(1, Math.min(4, Math.floor(W / 190)));
    const H = listEl.clientHeight || Math.max(300, window.innerHeight * 0.72);
    const rows = Math.ceil(count / cols);
    const rowH = Math.max(8, (H - gap * (rows - 1)) / rows);
    const names = Array.from(listEl.querySelectorAll('.lb-name'));
    const maxLen = Math.max(4, ...names.map(n => (n.textContent || '').length));
    const perCol = Math.max(90, (W - gap * (cols - 1)) / cols);
    const nonName = count > 10 ? 100 : 130;
    const widthCap = (Math.max(40, perCol - nonName) / maxLen) * 1.45;
    const base = count <= 10
      ? Math.min(46, Math.max(16, rowH * 0.38), widthCap)
      : Math.min(30, Math.max(10, rowH * 0.44), widthCap);
    listEl.classList.toggle('board-grid', count > 10);
    if (count > 10) listEl.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    else listEl.style.removeProperty('grid-template-columns');
    listEl.style.setProperty('--board-fs', base.toFixed(1) + 'px');
    listEl.style.setProperty('--board-gap', gap + 'px');
  }

  function sortByScore(list) {
    return (list || []).slice().sort((a, b) =>
      (Number(b.score) || 0) - (Number(a.score) || 0) ||
      String(a.name || '').localeCompare(String(b.name || ''), 'lt'));
  }

  // ---------- LOBBY ----------
  function renderLobby() {
    const players = state.players || [];
    if (lobbyShellRoom !== room) {
      lobbyShellRoom = room;
      const url = GP.playerUrl(room);
      qrCache = GP.makeQR(url);
      els.views.lobby.innerHTML = `
        <div class="tv-lobby">
          <div class="tv-qr">
            <div class="qr-card">
              <div class="qr-caption">NUSKENUOK IR PRISIJUNK</div>
              <div class="qr-image">${qrCache || '<div style="padding:30px;color:#333">QR kodas kraunasi…</div>'}</div>
              <div class="qr-code">${esc(room)}</div>
            </div>
          </div>
          <div class="tv-roster">
            <div class="tv-roster-head"><span>PRISIJUNGĘ</span><b id="lobbyCount">0</b></div>
            <div class="tv-player-list" id="lobbyPlayers"></div>
          </div>
        </div>`;
    }
    preloadIndexRange(0, 3);
    const countEl = $('lobbyCount');
    const listEl = $('lobbyPlayers');
    if (countEl) countEl.textContent = String(players.length);
    if (listEl) {
      listEl.className = 'tv-player-list';
      listEl.innerHTML = players.length
        ? players.map(p => `<div class="tv-player" style="--accent:${GP.avatarColor(p.name)}"><span class="dot" style="background:${GP.avatarColor(p.name)}">${esc(GP.initials(p.name))}</span><span class="tv-player-name">${esc(p.name)}</span></div>`).join('')
        : '<div class="tv-empty">Laukiame pirmo žaidėjo…</div>';
      fitRoster(listEl, players.length);
    }
  }

  // ---------- QUESTION ----------
  function buildQuestionView() {
    const q = state.question;
    const imgs = (q.images || []).slice(0, 2);
    els.views.question.innerHTML = `
      <div class="screen-board tv-board">
        <div class="board-head">
          <h2>TAŠKAI</h2>
          <span class="chip chip-gold">${q.n} / ${stateTotal(state)}</span>
        </div>
        <div class="board-list tv-board-list" id="screenBoardList"></div>
      </div>
      <div class="screen-question-main">
        <div class="screen-media">
          <div class="media-board ${imgs.length > 1 ? 'two' : 'one'}">
            ${imgs.map(src => `<img src="${esc(src)}" alt="${esc(q.name)}" draggable="false" loading="eager" decoding="async" fetchpriority="high">`).join('')}
          </div>
        </div>
        <div class="screen-question-info">
          <h1 class="q-title">${esc(q.name)}</h1>
          <div class="q-facts">
            <div class="q-fact maker"><span class="lbl">Gamintojas</span><span class="val">${esc(q.manufacturer)}</span></div>
            <div class="q-fact seller"><span class="lbl">Pardavėjas</span><span class="val">${esc(q.seller)}</span></div>
          </div>
          <div class="q-progress-row">
            <div class="answered-counter" id="screenAnswered"></div>
          </div>
        </div>
      </div>`;
  }

  function fitQuestionText() {
    if (!state || state.phase !== 'question') return;
    const info = els.views.question.querySelector('.screen-question-info');
    if (!info) return;
    const title = info.querySelector('.q-title');
    if (!title) return;
    title.style.removeProperty('font-size');
    const vals = Array.from(info.querySelectorAll('.q-fact .val'));
    vals.forEach(v => v.style.removeProperty('font-size'));
    if (window.innerWidth < 761) return;
    const H = info.clientHeight;
    if (!H) return;
    const overflow = () => info.scrollHeight > info.clientHeight + 1;
    let size = parseFloat(getComputedStyle(title).fontSize) || 82;
    let guard = 0;
    while (overflow() && size > 26 && guard++ < 45) {
      size -= 2;
      title.style.setProperty('font-size', size.toFixed(1) + 'px', 'important');
    }
    if (overflow() && vals.length) {
      let vsize = parseFloat(getComputedStyle(vals[0]).fontSize) || 54;
      let vguard = 0;
      while (overflow() && vsize > 22 && vguard++ < 35) {
        vsize -= 2;
        vals.forEach(v => v.style.setProperty('font-size', vsize.toFixed(1) + 'px', 'important'));
      }
    }
  }

  function updateQuestionDynamics() {
    if (!state || state.phase !== 'question') return;
    const ans = $('screenAnswered');
    if (ans) {
      const answered = (state.answeredIds || []).length;
      const total = (state.players || []).length;
      if (!total) ans.innerHTML = 'Dar niekas neprisijungė';
      else ans.innerHTML = `Atsakė <b>${answered}</b> / ${total}`;
    }
    const board = $('screenBoardList');
    if (board) {
      const desk = sortByScore(state.players || []);
      board.className = 'board-list tv-board-list';
      board.innerHTML = desk.length
        ? boardRows(desk, { hideGain: true })
        : '<div class="tv-empty">Laukiame žaidėjų…</div>';
      fitBoardList(board, desk.length);
    }
    fitQuestionText();
    requestAnimationFrame(() => fitQuestionText());
    setTimeout(() => fitQuestionText(), 180);
  }

  function renderQuestion() {
    const q = state.question;
    if (q.id !== renderedQid) {
      renderedQid = q.id;
      buildQuestionView();
      const idx = Math.max(0, (Number(q.n) || 1) - 1);
      if (questionBank) {
        GP.preloadQuestion(questionBank[idx]);
        preloadIndexRange(idx, 3);
      }
    }
    updateQuestionDynamics();
  }

  function revealRows(list) {
    return (list || []).map((r, i) => {
      const rank = i + 1;
      const cls = rank <= 3 ? ' r' + rank : '';
      const lp = Number(r.lastPoints) || 0;
      const gcls = lp === 3 ? ' g3' : lp === 2 ? ' g2' : lp === 1 ? ' g1' : '';
      const guess = r.answered && r.guessCents != null ? `Spėjo <b>${GP.formatEUR(r.guessCents)}</b>` : 'Neatsakė';
      return `<div class="lb-row reveal-row${cls}">
        <span class="lb-rank">${rank}</span>
        <span class="lb-info"><span class="lb-name">${esc(r.name)}</span><span class="lb-sub"><span>${guess}</span><span class="lb-gain${gcls}">+${lp}</span></span></span>
        <span class="lb-total">${Number(r.score) || 0}<small> tšk.</small></span>
      </div>`;
    }).join('');
  }

  // ---------- REVEAL ----------
  function renderReveal() {
    const rev = state.reveal || {};
    const q = state.question || {};
    const results = sortByScore(rev.results || []);
    const rows = revealRows(results);
    const thumb = (q.images || [])[0] || '';
    els.views.reveal.innerHTML = `
      <div class="screen-board tv-board">
        <div class="board-head">
          <h2>TAŠKAI</h2>
          <span class="chip chip-gold">${Number(state.qIndex) + 1} / ${stateTotal(state)}</span>
        </div>
        <div class="board-list tv-board-list${results.length > 10 ? ' show-sub' : ''}" id="revealBoardList">${rows || '<div class="tv-empty">Nėra rezultatų.</div>'}</div>
      </div>
      <div class="reveal-panel">
        <div class="price-banner">
          ${thumb ? `<div class="pb-thumb"><img src="${esc(thumb)}" alt="${esc(rev.name || q.name || '')}" loading="eager" decoding="async" fetchpriority="high"></div>` : ''}
          <div class="pb-left">
            <span class="pb-label">TIKROJI KAINA</span>
            <span class="pb-prod">${esc(rev.name || q.name || '')}</span>
            <span class="pb-meta">Gamintojas: ${esc(q.manufacturer || '—')} · Pardavėjas: ${esc(q.seller || '—')}</span>
          </div>
          <div class="pb-price">${GP.formatEUR(rev.priceCents)}</div>
        </div>
        <div class="reveal-proof-wrap">
          <div class="proof-frame">
            <img src="${esc(rev.proof || '')}" alt="Kainos ekrano nuotrauka: ${esc(rev.name || q.name || '')}" loading="eager" decoding="async" fetchpriority="high">
          </div>
          <div class="proof-strip">
            <span class="ps-sub">Pardavėjas: <b>${esc(q.seller || '—')}</b> · ${esc(rev.sourceName || '')}</span>
            <a href="${esc(rev.sourceUrl || '#')}" target="_blank" rel="noopener">Šaltinis ↗</a>
          </div>
        </div>
      </div>`;
    fitBoardList($('revealBoardList'), results.length);
    GP.preloadImage(rev.proof || '');
    preloadIndexRange((Number(state.qIndex) || 0) + 1, 3);
  }

  // ---------- BREAK ----------
  function renderBreak() {
    const br = state.break || {};
    const list = state.leaderboard || br.leaderboard || [];
    els.views.break.innerHTML = `
      <div class="break-copy">
        <span class="kicker">Pertrauka</span>
        <h1>PERTRAUKA</h1>
        <p>Organizatorius tęs žaidimą, kai bus pasiruošęs.</p>
      </div>
      <div class="screen-board break-board">
        <div class="board-head">
          <h2>TARPINĖ LENTELĖ</h2>
          <span class="chip">${(state.players || []).length} žaidėjų</span>
        </div>
        <div class="board-legend">
          <span class="legend-dot"><i>+3</i> praėjusio klausimo taškai</span>
          <span class="legend-dot"><i>Σ</i> viso taškų</span>
        </div>
        <div class="board-list${cols}">${boardRows(list) || '<div class="ctrl-empty">Dar niekas neturi taškų.</div>'}</div>
      </div>`;
  }

  // ---------- FINAL ----------
  function fitFinalTable(listEl, count) {
    if (!listEl || !count) return;
    const two = count > 12 && window.innerWidth >= 761;
    listEl.classList.toggle('two-col', two);
    if (window.innerWidth < 761) { listEl.style.removeProperty('--final-fs'); listEl.style.removeProperty('grid-auto-rows'); return; }
    const H = listEl.clientHeight || 700;
    const rowsPer = two ? Math.ceil(count / 2) : count;
    const gap = count > 80 ? 1 : count > 30 ? 2 : count > 14 ? 4 : count > 8 ? 6 : 10;
    const rowH = Math.max(10, (H - gap * (rowsPer - 1)) / rowsPer);
    const maxRow = count <= 3 ? 210 : (two ? 120 : 150);
    const rh = Math.min(maxRow, rowH);
    const minFs = count > 60 ? 10 : count > 36 ? 11 : 12;
    const fs = Math.max(minFs, Math.min(two ? 38 : count <= 3 ? 68 : 52, rh * 0.52));
    listEl.style.gridAutoRows = rh.toFixed(1) + 'px';
    if (two) { listEl.style.setProperty('--final-rows', String(rowsPer)); listEl.style.setProperty('--final-rh', rh.toFixed(1) + 'px'); }
    else { listEl.style.removeProperty('--final-rows'); listEl.style.removeProperty('--final-rh'); }
    listEl.style.alignContent = 'center';
    listEl.style.setProperty('--final-gap', gap + 'px');
    listEl.style.setProperty('--final-fs', fs.toFixed(1) + 'px');
  }

  function stopFireworks() {
    const cv = document.getElementById('fgFireworks');
    if (cv) cv.remove();
    if (fireworksRaf) { cancelAnimationFrame(fireworksRaf); fireworksRaf = 0; }
  }

  function startFireworks(finishedAt) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const remain = 10000 - Math.max(0, Date.now() - Number(finishedAt || Date.now()));
    if (remain <= 150) return;
    stopFireworks();
    const cv = document.createElement('canvas');
    cv.id = 'fgFireworks';
    cv.className = 'fireworks-canvas';
    cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
    const ctx = cv.getContext('2d');
    const fit = () => { cv.width = innerWidth; cv.height = innerHeight; };
    fit(); window.addEventListener('resize', fit);
    const colors = ['#ffcb45', '#ffffff', '#cbd3e3', '#ff8a5c', '#5bc0ff', '#ff5d62', '#3ddc97'];
    const particles = [];
    const endAt = Date.now() + remain;
    let lastBurst = -999;
    function burst() {
      const x = cv.width * (0.16 + Math.random() * 0.68);
      const y = cv.height * (0.12 + Math.random() * 0.46);
      const base = colors[Math.floor(Math.random() * colors.length)];
      const n = 36 + Math.floor(Math.random() * 26);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 1.4 + Math.random() * 4.6;
        particles.push({
          x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1,
          decay: 0.007 + Math.random() * 0.008, size: 1.8 + Math.random() * 2.6,
          col: Math.random() < 0.35 ? colors[Math.floor(Math.random() * colors.length)] : base
        });
      }
    }
    function frame(t) {
      if (Date.now() >= endAt) {
        window.removeEventListener('resize', fit);
        stopFireworks();
        return;
      }
      if (t - lastBurst > 300) { lastBurst = t; burst(); }
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.globalCompositeOperation = 'lighter';
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.vy += 0.032; p.vx *= 0.992; p.vy *= 0.992;
        p.x += p.vx; p.y += p.vy; p.life -= p.decay;
        if (p.life <= 0) { particles.splice(i, 1); continue; }
        ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
        ctx.fillStyle = p.col;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.5 + p.life * 0.7), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      fireworksRaf = requestAnimationFrame(frame);
    }
    fireworksRaf = requestAnimationFrame(frame);
  }

  function renderFinal() {
    const fin = state.final || {};
    const list = (fin.leaderboard || state.leaderboard || []).slice().sort((a, b) =>
      (Number(b.score) || 0) - (Number(a.score) || 0) ||
      (Number(b.lastPoints) || 0) - (Number(a.lastPoints) || 0) ||
      String(a.name || '').localeCompare(String(b.name || ''), 'lt'));
    const rows = list.map((r, i) => {
      const rank = i + 1;
      const cls = rank <= 3 ? ' r' + rank : '';
      const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : '';
      return `<div class="final-row${cls}">
        <span class="f-rank">${medal ? `<span class="f-medal">${medal}</span>` : ''}<span>${rank}</span></span>
        <span class="f-name">${esc(r.name)}</span>
        <span class="f-score">${Number(r.score) || 0} <small>tšk.</small></span>
      </div>`;
    }).join('');
    els.views.final.innerHTML = `
      <div class="final-head">
        <span class="kicker">Žaidimas baigtas · ${stateTotal(state)} klausimų</span>
        <h1>GALUTINIAI REZULTATAI</h1>
      </div>
      <div class="final-table-wrap">
        ${list.length > 12
          ? `<div class="final-table-head two-col"><span class="final-head-group"><span>VIETA</span><span>ŽAIDĖJAS</span><span>TAŠKAI</span></span><span class="final-head-group"><span>VIETA</span><span>ŽAIDĖJAS</span><span>TAŠKAI</span></span></div>`
          : `<div class="final-table-head"><span>VIETA</span><span>ŽAIDĖJAS</span><span>TAŠKAI</span></div>`}
        <div class="final-table-list${list.length > 12 ? ' two-col' : ''}" id="finalTableList">${rows || '<div class="tv-empty">Nėra rezultatų.</div>'}</div>
      </div>`;
    fitFinalTable($('finalTableList'), list.length);
    const finishedAt = Number(fin.finishedAt) || Date.now();
    const key = room + ':' + finishedAt;
    if (fireworksKey !== key) { fireworksKey = key; startFireworks(finishedAt); }
  }

  // ---------- TV emergency host (organiser browser crash/offline) ----------
  function fbSilent() {
    return !lastHostSeen || (Date.now() - lastHostSeen > 4500);
  }
  function fbActingNow() {
    return !!(state && state.phase !== 'final' && state.phase !== 'ended' && fbSilent());
  }
  function fbLeaderboard() {
    const lp = state.lastPoints || {};
    return (state.players || []).map(p => ({
      playerId: p.id, name: p.name, score: Number(p.score) || 0, lastPoints: Number(lp[p.id]) || 0
    })).sort((a, b) => (b.score - a.score) || (b.lastPoints - a.lastPoints) || String(a.name).localeCompare(String(b.name), 'lt'));
  }
  function fbPublish(render) {
    if (!state || !room) return;
    if (state.phase === 'question') {
      const rem = state._localEndsAt ? GP.remainingMs(state) : Math.max(0, (Number(state.endsAt) || 0) - (Number(state.serverNow) || Date.now()));
      if (!state.paused) { state.endsAt = Date.now() + Math.max(0, rem); state.serverNow = Date.now(); }
      else { state.remainingMs = Math.max(0, Number(state.remainingMs) || rem); state.serverNow = Date.now(); }
    } else {
      state.serverNow = Date.now();
    }
    state.rev = (Number(state.rev) || 0) + 1;
    const payload = JSON.parse(JSON.stringify(state));
    payload._tvTakeover = true;
    payload._tvAt = Date.now();
    payload.currentAnswers = state.currentAnswers || {};
    cacheTvState(payload);
    if (client && T) {
      GP.publishJSON(client, T.state, payload, { qos: 0, retain: true });
      GP.publishJSON(client, GP.DISCOVERY_TOPIC, { room, hostId: state.hostId, phase: state.phase, ts: Date.now() });
    }
    if (render) {
      state = GP.applyStateClock(payload);
      renderState();
    }
    updateFrame();
  }
  function fbSendNotice(to, type, extra) {
    if (client && T) GP.publishJSON(client, T.notice, Object.assign({ to, type, ts: Date.now() }, extra || {}), { qos: 1 });
  }
  function fbHandleJoin(d) {
    if (!fbActingNow() || !state) return;
    const name = GP.cleanName(d.name || '');
    const pid = String(d.playerId || '');
    if (!name || !pid || pid.length > 90) return;
    if (!Array.isArray(state.players)) state.players = [];
    const existing = state.players.find(p => p.id === pid);
    if (existing) {
      if (GP.normName(existing.name) !== GP.normName(name)) {
        if (state.players.some(p => p.id !== pid && GP.normName(p.name) === GP.normName(name))) { fbSendNotice(pid, 'name_taken'); return; }
        existing.name = name;
      }
      fbPublish(true);
      return;
    }
    if (state.phase === 'final' || state.phase === 'ended') { fbSendNotice(pid, 'finished'); return; }
    if (state.players.some(p => GP.normName(p.name) === GP.normName(name))) { fbSendNotice(pid, 'name_taken'); return; }
    state.players.push({ id: pid, name, score: 0, joinedAt: Date.now() });
    state.players.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
    if (state.phase === 'break') {
      state.leaderboard = fbLeaderboard();
      if (state.break) state.break.leaderboard = state.leaderboard;
    }
    fbPublish(true);
  }
  function fbHandleAnswer(d) {
    if (!fbActingNow() || !state || state.phase !== 'question' || state.paused || !state.question) return;
    if (d.qid !== state.question.id) return;
    const sentRem = Number(d.sentRemainingMs);
    const withinTime = Number.isFinite(sentRem) ? sentRem >= -150 : (GP.remainingMs(state) > -2200);
    if (!withinTime) return;
    const pid = String(d.playerId || '');
    if (!(state.players || []).some(p => p.id === pid)) return;
    const cents = Number(d.guessCents);
    if (!Number.isInteger(cents) || cents < 1 || cents > 9999999) return;
    if (!state.currentAnswers || typeof state.currentAnswers !== 'object') state.currentAnswers = {};
    if (state.currentAnswers[pid]) {
      if (typeof fbSendNotice === 'function') fbSendNotice(pid, 'answer_ack');
      return;
    }
    state.currentAnswers[pid] = { guessCents: cents, ts: Date.now() };
    if (!Array.isArray(state.answeredIds)) state.answeredIds = [];
    if (!state.answeredIds.includes(pid)) state.answeredIds.push(pid);
    const all = (state.players || []).length > 0 && state.players.every(p => state.currentAnswers[p.id]);
    if (all) { fbReveal('all'); return; }
    fbPublish(true);
  }
  function fbReveal(reason) {
    if (!state || state.phase !== 'question' || !state.question) return;
    if (!questionBank || !questionBank.length) return;
    const q = questionBank[Number(state.qIndex) || 0] || questionBank.find(x => x.id === state.question.id);
    if (!q) return;
    const ans = state.currentAnswers || {};
    const entries = (state.players || []).map(p => {
      const a = ans[p.id];
      return { playerId: p.id, name: p.name, guessCents: a ? a.guessCents : null, ts: a ? a.ts : null, diffCents: a ? Math.abs(a.guessCents - q.priceCents) : null };
    });
    const participants = entries.filter(e => e.guessCents !== null).sort((a, b) => (a.diffCents - b.diffCents) || (a.ts - b.ts) || String(a.name).localeCompare(String(b.name), 'lt'));
    let prevDiff = null, prevRank = 0;
    participants.forEach((e, i) => {
      if (prevDiff !== null && e.diffCents === prevDiff) e.rank = prevRank;
      else { e.rank = i + 1; prevRank = e.rank; prevDiff = e.diffCents; }
      e.points = e.rank <= 3 ? (4 - e.rank) : 0;
    });
    const byId = new Map(participants.map(e => [e.playerId, e]));
    (state.players || []).forEach(p => {
      const e = byId.get(p.id);
      p.score = (Number(p.score) || 0) + (e ? e.points : 0);
    });
    const results = (state.players || []).map(p => {
      const e = byId.get(p.id);
      return { playerId: p.id, name: p.name, score: Number(p.score) || 0, lastPoints: e ? e.points : 0, guessCents: e ? e.guessCents : null, diffCents: e ? e.diffCents : null, rank: e ? e.rank : null, answered: !!e };
    }).sort((a, b) => (b.score - a.score) || (b.lastPoints - a.lastPoints) || ((a.rank || 99) - (b.rank || 99)) || String(a.name).localeCompare(String(b.name), 'lt'));
    state.lastPoints = {};
    results.forEach(r => { state.lastPoints[r.playerId] = r.lastPoints; });
    state.reveal = {
      qIndex: state.qIndex, questionId: q.id, priceCents: q.priceCents, proof: q.proof,
      sourceUrl: q.sourceUrl, sourceName: q.sourceName, sourceTitle: q.sourceTitle, name: q.name,
      reason: reason || 'time', results, answeredCount: participants.length, totalPlayers: (state.players || []).length
    };
    state.leaderboard = results;
    state.phase = 'reveal';
    state.paused = false; state.remainingMs = null; state.endsAt = null; state.startedAt = null;
    state.answeredIds = Object.keys(ans);
    state.currentAnswers = {};
    state.autoNextAt = state.mode === 'auto' ? Date.now() + 15000 : null;
    fbAfterRevealAt = 0;
    fbPublish(true);
  }
  function fbBegin(index) {
    if (!questionBank || !questionBank.length) return;
    const q = questionBank[index];
    if (!q) return;
    const dur = Math.max(GP.MIN_DURATION_MS || 5000, Number(state.durationMs) || GP.DURATION_MS || 30000);
    state.phase = 'question';
    state.stage = Math.floor(index / (GP.PER_STAGE || 20));
    state.qIndex = index;
    state.question = { id: q.id, n: q.n, stage: q.stage, inStage: q.inStage, name: q.name, manufacturer: q.manufacturer, seller: q.seller, images: (q.images || []).slice(0, 2) };
    state.durationMs = dur;
    state.startedAt = Date.now();
    state.endsAt = Date.now() + dur;
    state.paused = false; state.remainingMs = null; state.answeredIds = []; state.currentAnswers = {};
    state.reveal = null; state.break = null; state.final = null;
    state.leaderboard = fbLeaderboard();
    state.autoNextAt = null;
    state.serverNow = Date.now();
    fbAfterRevealAt = 0; fbAfterBreakAt = 0;
    fbPublish(true);
  }
  function fbFinish() {
    const lb = fbLeaderboard();
    state.phase = 'final';
    state.final = { leaderboard: lb, finishedAt: Date.now() };
    state.leaderboard = lb;
    state.reveal = null; state.break = null; state.question = null;
    state.paused = false; state.endsAt = null; state.startedAt = null; state.remainingMs = null;
    state.answeredIds = []; state.currentAnswers = {};
    state.autoNextAt = null;
    fbPublish(true);
  }
  function fbAdvance() {
    if (!state || !questionBank || !questionBank.length) return;
    if (state.phase === 'reveal') {
      const nextIndex = Number(state.qIndex) + 1;
      if (nextIndex >= stateTotal(state)) { fbFinish(); return; }
      fbBegin(nextIndex);
    }
  }
  function fbTick() {
    if (!state) return;
    if (state.phase === 'final' || state.phase === 'ended') return;
    if (!fbSilent()) { fbAfterRevealAt = 0; fbAfterBreakAt = 0; return; }
    if (!questionBank || !questionBank.length) return;
    if (state.phase === 'question') {
      if (!state.paused && GP.remainingMs(state) <= -2200) fbReveal('time');
    } else if (state.phase === 'reveal') {
      if (state.mode === 'auto' && state.autoNextAt) {
        if (GP.autoRemainingMs(state) <= 0) fbAdvance();
      } else {
        if (!fbAfterRevealAt) fbAfterRevealAt = Date.now() + 9000;
        if (Date.now() >= fbAfterRevealAt) { fbAfterRevealAt = 0; fbAdvance(); }
      }
    } else if (state.phase === 'break') {
      if (state.mode === 'auto' && state.autoNextAt) {
        if (GP.autoRemainingMs(state) <= 0) fbAdvance();
      } else {
        if (!fbAfterBreakAt) fbAfterBreakAt = Date.now() + 15000;
        if (Date.now() >= fbAfterBreakAt) { fbAfterBreakAt = 0; fbAdvance(); }
      }
    }
  }

  function headerForPhase() {
    if (!state) return;
    if (state.phase === 'question') {
      const q = state.question;
      els.stageChip.textContent = `Klausimas ${q.n} / ${stateTotal(state)}`;
    } else if (state.phase === 'reveal') {
      els.stageChip.textContent = `Klausimas ${Number(state.qIndex) + 1} / ${stateTotal(state)} · rezultatai`;
    } else if (state.phase === 'break') {
      els.stageChip.textContent = 'Pertrauka';
    } else if (state.phase === 'final') {
      els.stageChip.textContent = 'Pabaiga';
    } else {
      els.stageChip.textContent = `${stateTotal(state)} klausimų`;
    }
  }

  function applyManyLayout() {
    if (!state) return;
    const many = (state.players || []).length > 12;
    const cols = many ? 'minmax(0, .28fr) minmax(0, .72fr)' : '';
    if (els.views.question) els.views.question.style.gridTemplateColumns = (state.phase === 'question') ? cols : '';
    if (els.views.reveal) els.views.reveal.style.gridTemplateColumns = (state.phase === 'reveal') ? cols : '';
  }

  function renderState() {
    if (!state) return;
    const phase = state.phase; window.__sdbg.render++; window.__sdbg.phase = phase;
    applyManyLayout();
    if (phase === 'ended') {
      setView(null);
      if (els.root) els.root.classList.add('is-lobby');
      stopFireworks(); fireworksKey = '';
      headerForPhase();
      showWait('LAUKIAMA ORGANIZATORIAUS', 'Nuskenuok QR kodu ir atidaryk valdymą telefone');
      updateFrame();
      return;
    }
    setView(phase);
    if (els.root) els.root.classList.toggle('is-lobby', phase === 'lobby');
    headerForPhase();
    switch (phase) {
      case 'lobby': renderedQid = null; renderLobby(); break;
      case 'question': renderQuestion(); break;
      case 'reveal': renderedQid = null; renderReveal(); break;
      case 'break': renderedQid = null; renderBreak(); break;
      case 'final': renderedQid = null; renderFinal(); break;
      default: break;
    }
    if (els.root) els.root.classList.toggle('many-players', (state.players || []).length > 12 && (phase === 'question' || phase === 'reveal'));
    lastPhase = phase;
    updateFrame();
  }

  function updateFrame() {
    if (!state) return;
    const now = Date.now();
    const offline = lastHostSeen ? (now - lastHostSeen > 9000) : false;
    els.live.classList.toggle('offline', offline);
    els.live.textContent = offline ? 'BE RYŠIO' : 'LIVE';

    if (state.phase === 'question') {
      els.timer.classList.add('on');
      const rem = GP.remainingMs(state);
      const sec = rem <= 0 ? 0 : Math.ceil(rem / 1000);
      els.timerNum.textContent = String(sec);
      els.timer.classList.toggle('danger', !state.paused && sec <= 5);
      els.timer.classList.toggle('paused', !!state.paused);
    } else {
      els.timer.classList.remove('on', 'danger', 'paused');
    }
    if ((state.phase === 'reveal' || state.phase === 'break') && state.mode === 'auto' && state.autoNextAt) {
      const asec = Math.max(0, Math.ceil(GP.autoRemainingMs(state) / 1000));
      els.stageChip.textContent = state.phase === 'reveal' ? `Kitas klausimas po ${asec} s` : `Tęsiama po ${asec} s`;
    }
    const pausedNow = !!state.paused && (state.phase === 'question' || state.phase === 'break');
    els.pause.classList.toggle('show', pausedNow);

    if (state.phase !== 'ended' && waitForHostShown) hideWait();
  }

  let hasStateOnce = false;
  if (room.length === 4 && savedTv && savedTv.state) {
    try {
      const elapsed = Math.max(0, Date.now() - (Number(savedTv.savedAt) || Date.now()));
      const st = savedTv.state;
      if (st && Number(st.serverNow)) st.serverNow = Number(st.serverNow) + elapsed;
      state = GP.applyStateClock(st);
      hasStateOnce = true;
      lastHostSeen = Date.now() - 6000;
      attachedHostId = String(st.hostId || '');
      hideWait();
      renderState();
      updateFrame();
    } catch (e) { state = null; hasStateOnce = false; savedTv = null; }
  }

  client = GP.connectMQTT('gp-screen-' + (room || 'auto') + '-' + Math.random().toString(36).slice(2, 6), {
    onConnect() {
      // Always listen for the active organiser room; a TV page opened with no room/keyboard follows it.
      client.subscribe(GP.DISCOVERY_TOPIC, { qos: 0 });
      if (T) { client.subscribe([T.join, T.answer], { qos: 1 }); client.subscribe([T.state, T.hb], { qos: 0 }); }
      if (!hasStateOnce) {
        showWait('LAUKIAMA ORGANIZATORIAUS', room
          ? 'Nuskenuok QR kodu ir atidaryk valdymą telefone'
          : 'Nuskenuok QR kodu ir atidaryk valdymą telefone');
      }
    },
    onReconnect() {},
    onOffline() {},
    onError() {}
  });

  client.on('message', (topic, payload) => {
    let data = null;
    try { data = JSON.parse(payload.toString()); } catch (e) { return; }
    if (!data) return;
    if (topic === GP.DISCOVERY_TOPIC) { handleDirectory(data); return; }
    if (!T) return;
    if (topic === T.join) { if (fbActingNow()) fbHandleJoin(data); return; }
    if (topic === T.answer) { if (fbActingNow()) fbHandleAnswer(data); return; }
    if (topic === T.state) {
      lastHostSeen = Date.now(); window.__sdbg.states++; window.__sdbg.lastKind = 'state';
      try { const rv = (JSON.parse(payload.toString()).rev || 0); window.__sdbg.lastRev = Math.max(window.__sdbg.lastRev, rv); } catch(e){}
      if (state) {
        const dr = Number(data.rev || 0), sr = Number(state.rev || 0);
        if (dr < sr || (!data._tvTakeover && dr === sr && data.phase !== state.phase && !(hasStateOnce && data.phase === state.phase))) {
          if (!data._tvTakeover) {
            // Host restored an older/conflicting state (e.g. from a slower broker): re-assert the TV's newer authoritative state.
            clearTimeout(fbReassertTimer);
            fbReassertTimer = setTimeout(() => { fbReassertTimer = 0; if (state) fbPublish(true); }, 120);
          }
          window.__sdbg.skipped++; window.__sdbg.lastKind = 'skip:' + data.rev + ':' + data.phase + ':vs:' + (state ? state.rev : '') + ':' + (state ? state.phase : '');
          updateFrame(); return;
        }
      }
      if (hasStateOnce && state && data.rev === state.rev && data.phase === state.phase) {
        // Same revision = periodic authoritative resend; keep the DOM stable.
        cacheTvState(data);
        updateFrame();
        return;
      }
      cacheTvState(data);
      state = GP.applyStateClock(data);
      hasStateOnce = true;
      hideWait();
      renderState();
      updateFrame();
    } else if (topic === T.hb) {
      lastHostSeen = Date.now();
      updateFrame();
    }
  });

  setInterval(updateFrame, 100);
  setInterval(fbTick, 150);

  // Load the bank once so upcoming photos and price proofs can be cached before they are shown.
  fetch('data/questions.json')
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(data => {
      questionBank = data.questions || [];
      preloadIndexRange(0, 3);
      if (state && state.phase === 'question' && state.question) {
        const idx = Math.max(0, (Number(state.question.n) || 1) - 1);
        GP.preloadQuestion(questionBank[idx]);
        preloadIndexRange(idx, 3);
      }
    })
    .catch(() => {});

  let refitTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(refitTimer);
    refitTimer = setTimeout(() => {
      if (!state) return;
      if (state.phase === 'lobby') { const lp = $('lobbyPlayers'); if (lp) fitRoster(lp, lp.querySelectorAll('.tv-player').length); }
      applyManyLayout();
      if (state.phase === 'question') { const qb = $('screenBoardList'); fitBoardList(qb, qb ? qb.querySelectorAll('.lb-row').length : 0); fitQuestionText(); }
      if (state.phase === 'reveal') {
        const b = $('revealBoardList');
        if (b) fitBoardList(b, b.querySelectorAll('.lb-row').length);
      }
      if (state.phase === 'final') {
        const ft = $('finalTableList');
        if (ft) fitFinalTable(ft, ft.querySelectorAll('.final-row').length);
      }
    }, 120);
  });

  if (!hasStateOnce) {
    showWait('LAUKIAMA ORGANIZATORIAUS', room
      ? 'Nuskenuok QR kodu ir atidaryk valdymą telefone'
      : 'Nuskenuok QR kodu ir atidaryk valdymą telefone');
  }
})();
