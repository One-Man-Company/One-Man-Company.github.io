(function () {
  const params = new URLSearchParams(location.search);
  const room = GP.cleanRoom(params.get('room') || '');
  if (room.length !== 4) { location.replace('about.html'); return; }
  const T = GP.topics(room);

  const $ = (id) => document.getElementById(id);
  const els = {
    timerBadge: $('timerBadge'), timerNum: $('timerNum'), roomLabel: $('roomLabel'),
    connBanner: $('connBanner'), joinPanel: $('joinPanel'), joinTitle: $('joinTitle'), joinSub: $('joinSub'),
    joinForm: $('joinForm'), nameInput: $('nameInput'), joinError: $('joinError'), joinBtn: $('joinBtn'),
    joinStatus: $('joinStatus'), statePanel: $('statePanel'),
    viewLobby: $('viewLobby'), viewQuestion: $('viewQuestion'), viewReveal: $('viewReveal'),
    viewBreak: $('viewBreak'), viewFinal: $('viewFinal'),
    lobbyRoomInline: $('lobbyRoomInline'), lobbyHello: $('lobbyHello'), lobbyCount: $('lobbyCount'), lobbyPlayers: $('lobbyPlayers')
  };
  els.roomLabel.textContent = 'Kambarys ' + room;

  const playerKey = 'gp_player_' + room;
  const nameKey = 'gp_name_' + room;
  let playerId = GP.localGet(playerKey, '');
  if (!/^[a-zA-Z0-9_-]{6,}$/.test(playerId)) {
    playerId = GP.uuid();
    GP.localSet(playerKey, playerId);
  }
  let savedName = GP.cleanName(GP.localGet(nameKey, '') || params.get('name') || '');
  els.nameInput.value = savedName;

  let client = null;
  let connected = false;
  let hasConnectedOnce = false;
  let state = null;
  let joined = false;
  let wantName = savedName;
  let wantJoin = !!savedName; // auto-join returning player on refresh
  let rejected = false;
  let pendingAnswer = null;
  let renderedQid = null;
  let lastPhase = null;
  let lastHostSeen = 0;
  let hostLost = false;
  let joinTimer = null;
  let lastJoinAttempt = 0;
  let questionBank = null;

  function showConn(show) {
    els.connBanner.classList.toggle('hidden', !show);
  }

  function setJoinError(msg) { els.joinError.textContent = msg || ''; }

  function publishJoin(force) {
    if (!connected || !wantName || !wantJoin || rejected) return;
    const now = Date.now();
    if (!force && now - lastJoinAttempt < 700) return;
    lastJoinAttempt = now;
    GP.publishJSON(client, T.join, { room, playerId, name: GP.cleanName(wantName), ts: now }, { qos: 1 });
  }

  function publishAnswer(pa) {
    if (!connected || !state || state.phase !== 'question') return;
    if (pa._acked) return;
    GP.publishJSON(client, T.answer, {
      room, playerId, qid: pa.qid, guessCents: pa.guessCents, ts: pa.ts, name: wantName,
      sentRemainingMs: Number.isFinite(Number(pa.sentRemainingMs)) ? Number(pa.sentRemainingMs) : GP.remainingMs(state)
    }, { qos: 1 });
    pa._lastSent = Date.now();
  }

  function submitJoin() {
    if (!connected) {
      setJoinError('Dar jungiamės prie serverio. Pabandyk po sekundės.');
      return;
    }
    const name = GP.cleanName(els.nameInput.value);
    if (name.length < 1) {
      setJoinError('Įvesk savo vardą.');
      els.nameInput.focus();
      return;
    }
    if (state && state.phase === 'final') {
      setJoinError('Žaidimas jau baigėsi. Paprašyk organizatoriaus naujo kambario kodo.');
      return;
    }
    wantName = name;
    wantJoin = true;
    rejected = false;
    joined = false;
    setJoinError('');
    GP.localSet(nameKey, name);
    els.joinStatus.textContent = 'Jungiamasi prie žaidimo…';
    publishJoin(true);
    renderJoinPanel();
  }

  els.nameInput.addEventListener('input', () => { setJoinError(''); });
  els.joinForm.addEventListener('submit', (e) => { e.preventDefault(); submitJoin(); });

  // ---- view helpers ----
  const esc = GP.escapeHTML;

  function mobileRows(n) {
    if (window.innerWidth > 700) return 7;
    return window.innerHeight < 700 ? Math.min(4, n) : n;
  }

  function stateTotal(st) { return Math.max(1, Math.min((questionBank && questionBank.length) || 100, Number(st && st.totalQuestions) || 100)); }

  function preloadIndexRange(start, count) {
    if (!questionBank || !questionBank.length) return;
    const from = Math.max(0, Number(start) || 0);
    const to = Math.min(questionBank.length, from + (count || 3));
    for (let i = from; i < to; i++) GP.preloadQuestion(questionBank[i]);
  }

  const SLIDER_MIN_CENTS = 100, SLIDER_MAX_CENTS = 500000, SLIDER_STEPS = 1000;
  function roundSliderCents(c) {
    if (c < 5000) return Math.max(100, Math.round(c / 5) * 5);
    if (c < 20000) return Math.round(c / 10) * 10;
    if (c < 100000) return Math.round(c / 100) * 100;
    return Math.round(c / 500) * 500;
  }
  function sliderPosToCents(pos) {
    const t = Math.max(0, Math.min(1, Number(pos) / SLIDER_STEPS));
    return roundSliderCents(SLIDER_MIN_CENTS * Math.pow(SLIDER_MAX_CENTS / SLIDER_MIN_CENTS, t));
  }
  function centsToSliderPos(c) {
    if (!c || c <= SLIDER_MIN_CENTS) return 0;
    if (c >= SLIDER_MAX_CENTS) return SLIDER_STEPS;
    return Math.round(SLIDER_STEPS * Math.log(c / SLIDER_MIN_CENTS) / Math.log(SLIDER_MAX_CENTS / SLIDER_MIN_CENTS));
  }
  function inputCentsText(c) { return (c / 100).toFixed(2).replace('.', ','); }

  function syncViewportHeight() {
    if (window.visualViewport) {
      document.documentElement.style.setProperty('--play-vh', window.visualViewport.height + 'px');
    }
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportHeight);
    window.visualViewport.addEventListener('scroll', syncViewportHeight);
  }
  window.addEventListener('resize', syncViewportHeight);
  syncViewportHeight();

  function hideAllViews() {
    for (const v of [els.viewLobby, els.viewQuestion, els.viewReveal, els.viewBreak, els.viewFinal]) v.classList.add('hidden');
  }

  function showJoinPanel() {
    els.joinPanel.classList.remove('hidden');
    els.statePanel.classList.add('hidden');
    els.timerBadge.classList.add('off');
    renderJoinPanel();
  }

  function renderJoinPanel() {
    const finalNow = !!(state && state.phase === 'final' && !joined);
    els.joinBtn.disabled = !connected || finalNow;
    els.nameInput.disabled = finalNow;
    els.joinTitle.textContent = finalNow ? 'Žaidimas jau baigėsi' : 'Įvesk vardą';
    els.joinSub.textContent = finalNow
      ? 'Šis kambarys baigė žaidimą. Paprašyk organizatoriaus naujo kambario kodo.'
      : 'Ir viskas — daugiau jokių registracijų. Tada spėsi kiekvieno daikto kainą.';
    if (!connected) els.joinStatus.textContent = 'Jungiamasi prie kambario…';
    else if (wantJoin && !joined && !rejected) els.joinStatus.textContent = 'Jungiamasi prie žaidimo…';
    else if (joined) els.joinStatus.textContent = '';
    else els.joinStatus.textContent = 'Prisijunk ir lauk starto.';
  }

  function showStatePanel() {
    els.joinPanel.classList.add('hidden');
    els.statePanel.classList.remove('hidden');
  }

  function setView(phase) {
    hideAllViews();
    const map = { lobby: els.viewLobby, question: els.viewQuestion, reveal: els.viewReveal, break: els.viewBreak, final: els.viewFinal };
    const el = map[phase];
    if (el) el.classList.remove('hidden');
  }

  function lbRows(leaderboard, myId, opts) {
    opts = opts || {};
    const list = leaderboard || [];
    const topN = opts.topN || 7;
    let rows = list.slice(0, topN);
    const meIdx = list.findIndex(r => r.playerId === myId);
    if (meIdx >= topN) rows = rows.concat([list[meIdx]]);
    if (!rows.length) return '<div class="ctrl-empty">Dar niekas neįsivedė taškų.</div>';
    return rows.map((r, i) => {
      const realRank = list.findIndex(x => x.playerId === r.playerId) + 1;
      const lp = Number(r.lastPoints) || 0;
      const gainCls = lp === 3 ? 'g3' : lp === 2 ? 'g2' : lp === 1 ? 'g1' : '';
      const gainText = lp > 0 ? '+' + lp : '0';
      return `<div class="p-lb-row${r.playerId === myId ? ' me' : ''}">
        <span class="rank">${realRank}</span>
        <span class="rname">${esc(r.name)}</span>
        <span class="gain ${lp > 0 ? gainCls : 'zero'}">${gainText}</span>
        <span class="total">${Number(r.score) || 0} tšk.</span>
      </div>`;
    }).join('') + (meIdx >= topN ? '' : '') + (list.length > rows.length ? `<div class="p-lb-more">ir dar ${list.length - rows.length} žaidėjų…</div>` : '');
  }

  function renderLobby() {
    setView('lobby');
    els.lobbyRoomInline.textContent = room;
    els.lobbyHello.textContent = 'Prisijungei, ' + (wantName || 'žaidėjau') + '!';
    const players = state.players || [];
    els.lobbyCount.textContent = players.length + (players.length === 1 ? ' žaidėjas' : ' žaidėjų');
    preloadIndexRange(0, 3);
    els.lobbyPlayers.innerHTML = players.length
      ? players.map(p => `<div class="p-lb-row${p.id === playerId ? ' me' : ''}">
          <span class="rank">${p.id === playerId ? '★' : '·'}</span>
          <span class="rname">${esc(p.name)}${p.id === playerId ? ' (tu)' : ''}</span>
          <span class="gain zero">0</span><span class="total">0 tšk.</span>
        </div>`).join('')
      : '<div class="ctrl-empty">Dar nieko nėra.</div>';
  }

  function buildQuestionView() {
    const q = state.question;
    const imgs = (q.images || []).slice(0, 2);
    const mediaCls = imgs.length > 1 ? 'two' : 'one';
    els.viewQuestion.innerHTML = `<div class="card p-card q-panel">
      <div class="q-media ${mediaCls}">${imgs.map(src => `<img src="${esc(src)}" alt="${esc(q.name)}" draggable="false" loading="eager" decoding="async" fetchpriority="high">`).join('')}</div>
      <div class="q-body">
        <div class="q-meta-row">
          <span class="chip chip-gold">Klausimas ${q.n}/${stateTotal(state)}</span>
        </div>
        <h2 class="q-name">${esc(q.name)}</h2>
        <p class="q-maker"><span class="maker-line">Gamintojas: <b>${esc(q.manufacturer)}</b></span><span class="seller-line">Pardavėjas: <b>${esc(q.seller)}</b></span></p>
        <div class="q-form" id="guessFormWrap">
          <form id="guessForm" novalidate autocomplete="off">
            <label class="field-label" for="guessInput">Tavo spėjimas</label>
            <div class="guess-row">
              <div class="guess-input-wrap">
                <input class="input" id="guessInput" type="text" inputmode="decimal" enterkeyhint="send" autocomplete="off" placeholder="0,00" aria-describedby="guessError">
                <span class="guess-eur">€</span>
              </div>
              <button class="btn btn-primary btn-lg" id="guessBtn" type="submit">Spėti</button>
            </div>
            <div class="guess-slider-wrap">
              <span class="gs-end">1 €</span>
              <input type="range" id="guessSlider" min="0" max="1000" step="1" value="0" aria-label="Kainos slankiklis">
              <span class="gs-end">5 000 €</span>
            </div>
            <div class="field-error" id="guessError" role="alert"></div>
          </form>
        </div>
        <div id="submittedSlot"></div>
        <div id="timeupSlot"></div>
        <div id="pauseSlot"></div>
        <div class="q-note"><span id="answerProgress"></span><span id="guessTimeNote"></span></div>
      </div>
    </div>`;

    const input = $('guessInput');
    const form = $('guessForm');
    const slider = $('guessSlider');
    function syncSliderFromInput() {
      if (!slider) return;
      const cents = GP.parseGuessCents(input.value);
      if (cents === null) return;
      if (document.activeElement !== slider) {
        slider.value = String(centsToSliderPos(cents));
        slider.style.setProperty('--pct', (Number(slider.value) / SLIDER_STEPS * 100) + '%');
      }
    }
    if (slider) {
      slider.addEventListener('input', () => {
        const cents = sliderPosToCents(slider.value);
        input.value = inputCentsText(cents);
        slider.style.setProperty('--pct', (Number(slider.value) / SLIDER_STEPS * 100) + '%');
        const ge = $('guessError'); if (ge) ge.textContent = '';
      });
    }
    input.addEventListener('input', () => {
      let v = input.value.replace(/[^\d.,\s]/g, '').replace(/\s+/g, '');
      const firstSep = v.search(/[.,]/);
      if (firstSep >= 0) {
        const head = v.slice(0, firstSep + 1);
        const tail = v.slice(firstSep + 1).replace(/[.,]/g, '').slice(0, 2);
        v = head + tail;
      }
      input.value = v;
      syncSliderFromInput();
      const ge = $('guessError'); if (ge) ge.textContent = '';
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); form.requestSubmit(); }
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const ge = $('guessError');
      if (!state || state.phase !== 'question') return;
      if (state.paused) { if (ge) ge.textContent = 'Žaidimas sustabdytas. Palaukite.'; return; }
      if (GP.remainingSec(state) <= 0) { if (ge) ge.textContent = 'Laikas baigėsi!'; return; }
      if (pendingAnswer && pendingAnswer.qid === state.question.id) return;
      const cents = GP.parseGuessCents(input.value);
      if (cents === null) {
        if (ge) ge.textContent = 'Įrašyk kainą eurais, pvz. 12,50 (nuo 0,01 iki 99 999,99).';
        input.focus();
        return;
      }
      if (!connected) {
        if (ge) ge.textContent = 'Nėra ryšio. Bandome jungtis iš naujo…';
        return;
      }
      pendingAnswer = { qid: state.question.id, guessCents: cents, ts: Date.now(), sentRemainingMs: GP.remainingMs(state), _lastSent: 0 };
      publishAnswer(pendingAnswer);
      updateQuestionDynamic();
    });
  }

  function updateQuestionDynamic() {
    if (!state || state.phase !== 'question') return;
    const q = state.question;
    const official = (state.answeredIds || []).includes(playerId);
    const answered = official || !!(pendingAnswer && pendingAnswer.qid === q.id);
    const rem = GP.remainingMs(state);
    const paused = !!state.paused;
    const formWrap = $('guessFormWrap');
    const subSlot = $('submittedSlot');
    const timeSlot = $('timeupSlot');
    const pauseSlot = $('pauseSlot');
    const input = $('guessInput');
    const btn = $('guessBtn');
    if (!formWrap) return;

    const progress = $('answerProgress');
    if (progress) progress.textContent = `Atsakė ${(state.answeredIds || []).length} / ${(state.players || []).length}`;
    const timeNote = $('guessTimeNote');
    if (timeNote) timeNote.textContent = `${GP.durationSec(state)} sek. · 3-2-1 tšk.`;

    if (answered) {
      formWrap.classList.add('hidden');
      const guess = pendingAnswer && pendingAnswer.qid === q.id ? pendingAnswer.guessCents : null;
      const shownGuess = guess ? GP.formatEUR(guess) : '';
      timeSlot.innerHTML = '';
      pauseSlot.innerHTML = '';
      subSlot.innerHTML = official
        ? `<div class="submitted"><div class="check">✓</div><div><b>Atsakymas priimtas</b><span>${shownGuess ? 'Tavo spėjimas: ' + shownGuess + ' · ' : ''}Laukiam kitų arba laiko pabaigos.</span></div></div>`
        : `<div class="submitted" style="background:rgba(122,168,255,.1);border-color:rgba(122,168,255,.35)"><div class="check" style="background:var(--blue);color:#07142e">…</div><div><b>Siunčiamas atsakymas…</b><span>${shownGuess}</span></div></div>`;
      return;
    }

    subSlot.innerHTML = '';
    if (paused) {
      timeSlot.innerHTML = '';
      pauseSlot.innerHTML = `<div class="pause-cover"><b>PAUZĖ</b><span>Organizatorius sustabdė laiką. Netrukus tęsime.</span></div>`;
      formWrap.classList.add('hidden');
      input.disabled = true; btn.disabled = true; btn.textContent = 'Pauzė';
      return;
    }
    pauseSlot.innerHTML = '';
    formWrap.classList.remove('locked-form');
    if (rem <= 0) {
      formWrap.classList.add('hidden');
      timeSlot.innerHTML = `<div class="timeup-note">⏱ Laikas baigėsi! Laukiame, kol organizatorius parodys atsakymus.</div>`;
      return;
    }
    timeSlot.innerHTML = '';
    formWrap.classList.remove('hidden');
    input.disabled = !connected;
    btn.disabled = !connected;
    btn.textContent = connected ? 'Spėti' : 'Jungiamasi…';
    // Keep whatever the player is typing — only adjust if focus is not in the field
    if (document.activeElement !== input && !input.value) {
      input.placeholder = '0,00';
    }
  }

  function renderQuestion() {
    setView('question');
    const q = state.question;
    if (q.id !== renderedQid) {
      renderedQid = q.id;
      pendingAnswer = null;
      buildQuestionView();
      const idx = Math.max(0, (Number(q.n) || 1) - 1);
      if (questionBank) { GP.preloadQuestion(questionBank[idx]); preloadIndexRange(idx, 3); }
    }
    // if this is a new question, any pending answer from an earlier question is void
    if (pendingAnswer && pendingAnswer.qid !== q.id) pendingAnswer = null;
    updateQuestionDynamic();
  }

  function renderReveal() {
    setView('reveal');
    const rev = state.reveal || {};
    const results = rev.results || [];
    const me = results.find(r => r.playerId === playerId);
    let mine = '';
    if (me) {
      if (me.answered) {
        mine = `Tavo spėjimas: <b>${GP.formatEUR(me.guessCents)}</b> · skirtis <b>${GP.formatEUR(Math.abs(me.diffCents || 0))}</b> · ${me.lastPoints > 0 ? `<b>+${me.lastPoints} tšk.</b>` : '<b>0 tšk.</b>'}`;
      } else {
        mine = 'Šįkart nespėjai atsakyti · <b>0 tšk.</b>';
      }
    }
    const price = GP.formatEUR(rev.priceCents);
    els.viewReveal.innerHTML = `
      <div class="p-card reveal-hero">
        <div class="label">Tikroji kaina</div>
        <div class="price">${price}</div>
        <div class="prod">${esc(rev.name || state.question.name)}</div>
        <div class="result-line">${mine}</div>
      </div>
      ${rev.proof ? `<div class="reveal-proof">
        <a href="${esc(rev.sourceUrl)}" target="_blank" rel="noopener"><img src="${esc(rev.proof)}" alt="Kainos ekrano nuotrauka: ${esc(rev.name || '')}" loading="lazy"></a>
        <div class="proof-foot"><span>Kainos kadras · ${esc(rev.sourceName || 'pigu.lt')}</span><a href="${esc(rev.sourceUrl)}" target="_blank" rel="noopener">Šaltinis ↗</a></div>
      </div>` : ''}
      <div class="p-card p-lb">
        <div class="lb-title"><h3>Taškai</h3><span class="chip chip-gold">${state.qIndex + 1}/${stateTotal(state)}</span></div>
        <div class="p-lb-list">${lbRows(results, playerId, { topN: mobileRows(5) })}</div>
      </div>`;
    GP.preloadImage(rev.proof || '');
    preloadIndexRange((Number(state.qIndex) || 0) + 1, 3);
    updateTimerBadge();
  }

  function renderBreak() {
    setView('break');
    const br = state.break || {};
    const list = state.leaderboard || br.leaderboard || [];
    els.viewBreak.innerHTML = `
      <div class="p-card p-card-lobby">
        <span class="kicker">Pertrauka</span>
        <div class="waiting-box">
          <div class="waiting-emoji">☕</div>
          <h2>Pertrauka</h2>
          <p>Organizatorius tęs žaidimą, kai bus pasiruošęs.</p>
        </div>
        ${state.paused ? '<div class="pause-cover"><b>PAUZĖ</b><span>Organizatorius sustabdė žaidimą.</span></div>' : ''}
        <div class="lb-title"><h3>Taškai</h3><span class="chip">${(state.players || []).length} žaidėjų</span></div>
        <div class="p-lb-list">${lbRows(list, playerId, { topN: mobileRows(5) })}</div>
      </div>`;
    updateTimerBadge();
  }

  function renderFinal() {
    setView('final');
    const fin = state.final || {};
    const list = fin.leaderboard || state.leaderboard || [];
    const idx = list.findIndex(r => r.playerId === playerId);
    const mine = idx >= 0 ? list[idx] : null;
    let head = '';
    if (mine) {
      const place = idx + 1;
      const label = place === 1 ? '1-oji vieta!' : place === 2 ? '2-oji vieta!' : place === 3 ? '3-oji vieta!' : `${place}-oji vieta`;
      head = `<div class="final-hero"><div class="waiting-emoji">🏆</div><div class="kicker">Galutiniai rezultatai</div><div class="place">${esc(label)}</div><div class="final-sub">${esc(mine.name)} · <b>${mine.score} taškų</b></div></div>`;
    } else {
      head = `<div class="final-hero"><div class="waiting-emoji">🏆</div><div class="kicker">Galutiniai rezultatai</div><div class="place">Pabaiga!</div></div>`;
    }
    els.viewFinal.innerHTML = head + `
      <div class="p-card p-lb">
        <div class="lb-title"><h3>Geriausi žaidėjai</h3><span class="chip">${list.length}</span></div>
        <div class="p-lb-list">${lbRows(list, playerId, { topN: mobileRows(6) })}</div>
        <p class="p-sub" style="margin:14px 0 0">Ačiū už žaidimą! Organizatorius gali paleisti naują kambarį.</p>
      </div>`;
    updateTimerBadge();
  }

  function renderState() {
    if (!state) return;
    if (state.phase === 'final' && !joined) {
      showJoinPanel();
      return;
    }
    if (!joined) {
      showJoinPanel();
      return;
    }
    showStatePanel();
    if (state.phase !== lastPhase) lastPhase = state.phase;
    switch (state.phase) {
      case 'lobby': renderedQid = null; renderLobby(); break;
      case 'question': renderQuestion(); break;
      case 'reveal': renderedQid = null; renderReveal(); break;
      case 'break': renderedQid = null; renderBreak(); break;
      case 'final': renderedQid = null; renderFinal(); break;
      default: break;
    }
    updateTimerBadge();
  }

  function updateTimerBadge() {
    const badge = els.timerBadge;
    if (!state || !joined || state.phase !== 'question') {
      badge.classList.add('off');
      return;
    }
    badge.classList.remove('off');
    const rem = GP.remainingMs(state);
    const sec = rem <= 0 ? 0 : Math.ceil(rem / 1000);
    els.timerNum.textContent = String(sec);
    badge.classList.toggle('danger', !state.paused && sec <= 5);
    badge.classList.toggle('paused', !!state.paused);
    badge.setAttribute('aria-label', state.paused ? 'Pauzė' : 'Liko sekundžių: ' + sec);
  }

  // message handling
  client = GP.connectMQTT('gp-play-' + playerId, {
    onConnect() {
      connected = true;
      hasConnectedOnce = true;
      showConn(false);
      client.subscribe([T.state, T.hb], { qos: 0 });
      client.subscribe([T.notice], { qos: 1 });
      if (joined || wantJoin) publishJoin(true);
      if (joined && pendingAnswer && state && state.phase === 'question' && !state.paused) publishAnswer(pendingAnswer);
      if (!joined) showJoinPanel();
      else if (state) renderState();
    },
    onReconnect() { connected = false; showConn(true); },
    onOffline() { connected = false; showConn(true); if (!joined) renderJoinPanel(); else if (state) updateQuestionDynamic(); },
    onClose() { connected = false; showConn(true); },
    onError(err) { connected = false; showConn(true); console.warn('MQTT', err && err.message); }
  });

  client.on('message', (topic, payload) => {
    let data = null;
    try { data = JSON.parse(payload.toString()); } catch (e) { return; }
    if (!data) return;

    if (topic === T.hb) {
      lastHostSeen = Date.now();
      return;
    }
    if (topic === T.notice) {
      if (data.to !== playerId) return;
      if (data.type === 'answer_ack') {
        if (pendingAnswer && pendingAnswer.qid === data.qid) pendingAnswer._acked = true;
        return;
      }
      if (joined) return;
      if (data.type === 'name_taken') {
        rejected = true; wantJoin = false;
        setJoinError('Toks vardas jau užimtas. Pridėk pavardę arba skaičių.');
        els.joinStatus.textContent = 'Pasirink kitą vardą.';
        showJoinPanel();
        setTimeout(() => { els.nameInput.focus(); els.nameInput.select(); }, 30);
      } else if (data.type === 'finished') {
        rejected = true; wantJoin = false;
        setJoinError('Žaidimas jau baigėsi. Paprašyk organizatoriaus naujo kambario kodo.');
        showJoinPanel();
      }
      return;
    }
    if (topic === T.state) {
      lastHostSeen = Date.now();
      if (state && joined && data.rev === state.rev && data.phase === state.phase) {
        updateTimerBadge();
        if (state.phase === 'question') updateQuestionDynamic();
        return;
      }
      state = GP.applyStateClock(data);
      const me = (state.players || []).find(p => p.id === playerId);
      if (me) {
        joined = true; rejected = false; wantJoin = false;
        wantName = me.name;
        GP.localSet(nameKey, me.name);
        els.nameInput.value = me.name;
        setJoinError('');
      } else if (joined) {
        // Host lost us (e.g. reset) — try to rejoin with saved name unless game ended
        joined = false;
        if (wantName && state.phase !== 'final' && !rejected) {
          wantJoin = true;
          publishJoin();
          showJoinPanel();
        }
        if (state.phase === 'final') {
          wantJoin = false;
          showJoinPanel();
        }
        return;
      }
      if (state.phase !== 'question' && pendingAnswer) pendingAnswer = null;
      if (!joined) {
        if (wantJoin && connected) publishJoin();
        showJoinPanel();
        return;
      }
      if (state.phase === 'question' && !(state.answeredIds || []).includes(playerId) && !(pendingAnswer && pendingAnswer.qid === state.question.id)) {
        // Keep nothing stale for a new question
        if (renderedQid !== state.question.id) pendingAnswer = null;
      }
      renderState();
    }
  });

  // periodic tick: countdown, retry sends, host-lost hint, join retry
  setInterval(() => {
    if (wantJoin && connected && !joined && !rejected) publishJoin(false);
    if (state && joined) {
      updateTimerBadge();
      if (state.phase === 'question') {
        updateQuestionDynamic();
        if (pendingAnswer && pendingAnswer.qid === state.question.id && connected
            && !pendingAnswer._acked
            && !(state.answeredIds || []).includes(playerId)
            && !state.paused
            && Date.now() - (pendingAnswer._lastSent || 0) > 400) {
          publishAnswer(pendingAnswer);
        }
      }
      if (lastHostSeen && Date.now() - lastHostSeen > 16000) {
        if (!hostLost) { hostLost = true; showConn(true); els.connBanner.textContent = 'Laukiama organizatoriaus ryšio…'; }
      } else if (hostLost) {
        hostLost = false; els.connBanner.textContent = 'Jungiamasi iš naujo… Palaukite.'; showConn(!connected);
      }
    }
  }, 100);

  fetch('data/questions.json')
    .then(r => r.ok ? r.json() : null)
    .then(data => {
      if (!data) return;
      questionBank = data.questions || [];
      preloadIndexRange(0, 3);
      if (state && joined && state.phase === 'question' && state.question) {
        const idx = Math.max(0, (Number(state.question.n) || 1) - 1);
        GP.preloadQuestion(questionBank[idx]);
        preloadIndexRange(idx, 3);
      }
    })
    .catch(() => {});

  // initial UI state
  showJoinPanel();
  if (savedName) {
    els.joinStatus.textContent = 'Jungiamasi prie kambario…';
    renderJoinPanel();
  }
})();
