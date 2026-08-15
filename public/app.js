/* ============================================================
   CARTEADO — cliente
   ============================================================ */
(function () {
  'use strict';
  const P = window.Poker;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const fmt = n => (n || 0).toLocaleString('pt-BR');

  /* ---------- estado do cliente ---------- */
  let mode = null;          // 'local' | 'online'
  let myId = 'eu';
  let myName = 'Você';
  let ctrl = null;          // controlador local
  let ws = null;            // conexão online
  let S = null;             // último estado recebido
  let lastHand = -1;
  let lastPot = 0;
  let timerRAF = null;
  let turnDeadline = 0;
  let onlineRoom = null;
  let isHost = false;

  /* ============================================================
     SOM — pequenos sons sintetizados, sem arquivos externos
     ============================================================ */
  const Sound = {
    on: localStorage.getItem('carteado.som') !== '0',
    ctx: null,
    ready() {
      if (!this.on) return null;
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        this.ctx = new AC();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    },
    tone(freq, dur, type, vol, delay) {
      const c = this.ready(); if (!c) return;
      const t = c.currentTime + (delay || 0);
      const o = c.createOscillator(), g = c.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol || .09, t + .012);
      g.gain.exponentialRampToValueAtTime(.0001, t + dur);
      o.connect(g).connect(c.destination);
      o.start(t); o.stop(t + dur + .02);
    },
    noise(dur, vol, freq) {
      const c = this.ready(); if (!c) return;
      const n = Math.floor(c.sampleRate * dur);
      const buf = c.createBuffer(1, n, c.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.2);
      const src = c.createBufferSource(); src.buffer = buf;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 2400;
      const g = c.createGain(); g.gain.value = vol || .16;
      src.connect(f).connect(g).connect(c.destination);
      src.start();
    },
    deal() { this.noise(.13, .1, 2800); },
    chip() { this.tone(880, .06, 'triangle', .06); this.tone(1240, .05, 'triangle', .04, .04); },
    turn() { this.tone(660, .1, 'sine', .07); this.tone(880, .12, 'sine', .06, .1); },
    win() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, .28, 'triangle', .07, i * .09)); },
    lose() { this.tone(220, .3, 'sine', .07); this.tone(165, .38, 'sine', .06, .1); }
  };

  /* ============================================================
     TELAS
     ============================================================ */
  function show(id) {
    $$('.screen').forEach(s => s.classList.toggle('is-active', s.id === id));
    window.scrollTo(0, 0);
  }
  $$('[data-back]').forEach(b => b.addEventListener('click', () => show(b.dataset.back)));

  /* ============================================================
     MENU + CONFIGURAÇÃO
     ============================================================ */
  const nameInput = $('#inp-name');
  nameInput.value = localStorage.getItem('carteado.nome') || '';
  const readName = () => {
    const v = (nameInput.value || '').trim().slice(0, 14);
    myName = v || 'Você';
    localStorage.setItem('carteado.nome', v);
    return myName;
  };

  const setup = { bots: 4, chips: 2000, blinds: [10, 20], speed: 1 };

  function buildSeg(el, items, current, onPick) {
    el.innerHTML = '';
    items.forEach(it => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = it.label;
      b.classList.toggle('on', it.value === current());
      b.addEventListener('click', () => {
        onPick(it.value);
        $$('button', el).forEach(x => x.classList.remove('on'));
        b.classList.add('on');
      });
      el.appendChild(b);
    });
  }
  buildSeg($('#seg-bots'), [1, 2, 3, 4, 5, 6, 7].map(n => ({ label: String(n), value: n })),
    () => setup.bots, v => setup.bots = v);
  buildSeg($('#seg-chips'), [{ label: '1.000', value: 1000 }, { label: '2.000', value: 2000 }, { label: '5.000', value: 5000 }, { label: '10.000', value: 10000 }],
    () => setup.chips, v => setup.chips = v);
  buildSeg($('#seg-blinds'), [{ label: '5/10', value: [5, 10] }, { label: '10/20', value: [10, 20] }, { label: '25/50', value: [25, 50] }, { label: '50/100', value: [50, 100] }],
    () => setup.blinds, v => setup.blinds = v);
  buildSeg($('#seg-speed'), [{ label: 'Calma', value: 1.6 }, { label: 'Normal', value: 1 }, { label: 'Rápida', value: .45 }],
    () => setup.speed, v => setup.speed = v);
  // marca os padrões
  $$('#seg-blinds button')[1].classList.add('on');
  $$('#seg-chips button')[1].classList.add('on');
  $$('#seg-bots button')[3].classList.add('on');
  $$('#seg-speed button')[1].classList.add('on');

  $('#go-local').addEventListener('click', () => { readName(); show('screen-setup'); });
  $('#go-create').addEventListener('click', () => { readName(); createRoom(); });
  $('#go-join').addEventListener('click', () => { readName(); show('screen-join'); });
  $('#start-local').addEventListener('click', startLocal);

  if (!location.host || location.protocol === 'file:') {
    const w = $('#net-warn');
    w.hidden = false;
    w.textContent = 'Jogar com amigos precisa do servidor: abra a pasta no terminal, rode "npm start" e acesse o endereço que ele mostrar. Abrir o arquivo direto no navegador só permite jogar contra a IA.';
  }

  /* ============================================================
     MODO LOCAL
     ============================================================ */
  function startLocal() {
    mode = 'local';
    myId = 'eu';
    $('#btn-chat').hidden = true;       // não há com quem conversar contra bots
    readName();
    const speed = setup.speed;
    ctrl = new P.Controller({
      smallBlind: setup.blinds[0],
      bigBlind: setup.blinds[1],
      startChips: setup.chips,
      botDelay: [700 * speed, 1900 * speed],
      streetPause: 1000 * speed,
      endPause: 10000,          // tempo com o vencedor na tela, fixo
      onUpdate: () => paint(ctrl.game.stateFor(myId))
    });
    ctrl.game.addPlayer({ id: myId, name: myName, avatar: '👤', chips: setup.chips });
    const pool = P.PERSONAS.slice().sort(() => Math.random() - .5).slice(0, setup.bots);
    pool.forEach((pers, i) => ctrl.game.addPlayer({
      id: 'bot' + i, name: pers.name, avatar: pers.avatar,
      isBot: true, persona: pers, chips: setup.chips
    }));
    lastHand = -1; lastPot = 0;
    show('screen-table');
    ctrl.start();
  }

  /* ============================================================
     MODO REDE
     ============================================================ */
  function wsUrl() {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
  }

  // Identidade do jogador entre conexões: é o que devolve a mesma cadeira e as
  // mesmas fichas depois de uma queda de sinal ou da tela do celular apagar.
  function myToken() {
    let t = localStorage.getItem('carteado.token');
    if (!/^[a-f0-9]{24}$/.test(t || '')) {
      const b = new Uint8Array(12);
      (window.crypto || window.msCrypto).getRandomValues(b);
      t = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('carteado.token', t);
    }
    return t;
  }
  function connect(onReady, onFail) {
    if (!location.host) { onFail && onFail('Sem servidor. Rode "node server.js" e abra pelo endereço indicado.'); return; }
    if (ws && ws.readyState === 1) { onReady(); return; }
    // já está conectando: pega carona, em vez de abrir um segundo socket
    if (ws && ws.readyState === 0) { ws.addEventListener('open', onReady, { once: true }); return; }
    ws = new WebSocket(wsUrl());
    ws.addEventListener('open', onReady);
    ws.addEventListener('message', e => handleServer(JSON.parse(e.data)));
    ws.addEventListener('close', () => {
      if (mode === 'online' && onlineRoom) reconectar();
      else if (mode === 'online') openModal('Conexão perdida', 'O servidor da mesa não responde mais.',
        [{ label: 'Voltar ao menu', primary: true, act: toMenu }]);
      else if (browsing) {
        browsing = false;
        const e2 = $('#tables-err');
        e2.hidden = false;
        e2.textContent = 'Perdemos contato com o servidor. Volte e entre de novo.';
      }
    });
    ws.addEventListener('error', () => onFail && onFail('Não foi possível falar com o servidor.'));
  }
  const send = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };

  function createRoom() {
    connect(() => { mode = 'online'; send({ t: 'create', name: myName, token: myToken() }); },
      msg => { const w = $('#net-warn'); w.hidden = false; w.textContent = msg; });
  }

  /* ---------- reconexão automática ---------- */
  let reconnectTimer = null, tentativas = 0, reconectando = false;

  function reconectar() {
    if (reconnectTimer || mode !== 'online' || !onlineRoom) return;
    tentativas++;
    if (tentativas > 10) {
      pararReconexao();
      openModal('Conexão perdida', 'Tentamos voltar para a mesa e não conseguimos.',
        [{ label: 'Voltar ao menu', primary: true, act: toMenu }]);
      return;
    }
    reconectando = true;
    const bar = $('#netbar');
    bar.hidden = false;
    bar.textContent = 'Reconectando… (' + tentativas + ')';
    // espaça as tentativas: servidor hibernando pode demorar para acordar
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      ws = null;                     // força socket novo
      connect(() => send({ t: 'join', code: onlineRoom, name: myName, token: myToken() }),
        () => { /* o 'close' agenda a próxima */ });
    }, Math.min(5000, 400 * tentativas));
  }

  function pararReconexao() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    tentativas = 0;
    reconectando = false;
    $('#netbar').hidden = true;
  }
  $('#do-join').addEventListener('click', () => {
    const code = ($('#inp-code').value || '').trim().toUpperCase();
    const err = $('#join-err');
    err.hidden = true;
    if (code.length < 3) { err.hidden = false; err.textContent = 'Digite o código completo da mesa.'; return; }
    readName();
    connect(() => { mode = 'online'; send({ t: 'join', code, name: myName, token: myToken() }); },
      msg => { err.hidden = false; err.textContent = msg; });
  });
  $('#add-bot').addEventListener('click', () => send({ t: 'addBot' }));
  $('#start-online').addEventListener('click', () => send({ t: 'start' }));
  $('#leave-lobby').addEventListener('click', toMenu);

  /* ---------- saguão: mesas abertas + quem está online ---------- */
  let browsing = false;

  $('#go-tables').addEventListener('click', () => {
    readName();
    const err = $('#tables-err');
    err.hidden = true;
    connect(() => {
      browsing = true;
      send({ t: 'browse', name: myName });
      show('screen-tables');
    }, msg => { show('screen-tables'); err.hidden = false; err.textContent = msg; });
  });

  $('#tables-back').addEventListener('click', () => {
    if (browsing) { send({ t: 'unbrowse' }); browsing = false; }
    show('screen-menu');
  });

  $$('.hall-tab').forEach(b => b.addEventListener('click', () => {
    const alvo = b.dataset.tab;
    $$('.hall-tab').forEach(x => {
      const on = x === b;
      x.classList.toggle('on', on);
      x.setAttribute('aria-selected', String(on));
    });
    $('#pane-mesas').hidden = alvo !== 'mesas';
    $('#pane-online').hidden = alvo !== 'online';
  }));

  // 'browsing' só cai quando o servidor confirma o assento: se a mesa encheu
  // no meio do caminho, o erro volta e a lista continua viva.
  function sentar(code) {
    $('#tables-err').hidden = true;
    mode = 'online';
    send({ t: 'join', code, name: myName, token: myToken() });
  }

  function renderHall(m) {
    $('#count-mesas').textContent = m.mesas.length;
    $('#count-online').textContent = m.total;

    const ul = $('#table-list');
    ul.innerHTML = '';
    m.mesas.forEach(t => {
      const li = document.createElement('li');
      li.className = 'table-row';
      li.innerHTML =
        '<span class="table-code"></span>' +
        '<span class="table-meta"><span class="table-host"></span><span class="table-sub"></span></span>';
      $('.table-code', li).textContent = t.code;
      $('.table-host', li).textContent = 'Mesa de ' + t.host;

      const gente = t.humans + (t.humans === 1 ? ' jogador' : ' jogadores');
      const bots = t.bots ? ' · ' + t.bots + (t.bots === 1 ? ' bot' : ' bots') : '';
      $('.table-sub', li).textContent = gente + bots + ' · ' + t.seats + '/8 lugares';

      if (t.full) {
        const tag = document.createElement('span');
        tag.className = 'table-tag';
        tag.textContent = 'Cheia';
        li.appendChild(tag);
      } else {
        // dá para sentar numa mesa já rolando: entra valendo na próxima mão
        const b = document.createElement('button');
        b.className = 'table-sit';
        b.textContent = t.playing ? 'Assistir' : 'Sentar';
        b.addEventListener('click', () => sentar(t.code));
        if (t.playing) {
          const tag = document.createElement('span');
          tag.className = 'table-tag live';
          tag.textContent = 'Em jogo';
          li.appendChild(tag);
        }
        li.appendChild(b);
      }
      ul.appendChild(li);
    });
    $('#tables-empty').hidden = m.mesas.length > 0;

    const ol = $('#online-list');
    ol.innerHTML = '';
    m.online.forEach(p => {
      const li = document.createElement('li');
      li.innerHTML = '<span class="online-dot"></span><span class="online-name"></span><span class="online-where"></span>';
      const nome = $('.online-name', li);
      nome.textContent = p.name;
      if (p.name === myName) nome.classList.add('me');
      $('.online-where', li).textContent = p.at ? 'mesa ' + p.at : 'no saguão';
      ol.appendChild(li);
    });
    $('#online-empty').hidden = m.online.length > 0;
  }

  function handleServer(m) {
    if (m.t === 'joined') {
      const voltando = reconectando;
      myId = m.youId; isHost = m.isHost; onlineRoom = m.code; browsing = false;
      pararReconexao();
      $('#btn-chat').hidden = false;      // conversa só existe em mesa de gente
      $('#lobby-code').textContent = m.code;
      $('#lobby-url').textContent = m.url || location.host;
      // quem estava reconectando volta direto para onde estava, sem passar
      // pelo lobby: o próximo 'state' ou 'lobby' recoloca a tela certa
      if (!voltando) show('screen-lobby');
      if (voltando && m.voltou) flash('De volta à mesa.');
    } else if (m.t === 'chat') {
      addChat(m.msg);
    } else if (m.t === 'chatlog') {
      $('#chat-log').innerHTML = '';
      m.msgs.forEach(addChat);
      marcarChatLido();
    } else if (m.t === 'lobby') {
      isHost = m.isHost;
      renderLobby(m);
      if ($('#screen-table').classList.contains('is-active') && !m.playing) show('screen-lobby');
    } else if (m.t === 'state') {
      if (!$('#screen-table').classList.contains('is-active')) { show('screen-table'); lastHand = -1; }
      turnDeadline = m.deadline || 0;
      paint(m.state);
    } else if (m.t === 'hall') {
      renderHall(m);
    } else if (m.t === 'error') {
      const err = $('#join-err');
      if (reconectando) {
        // a mesa não existe mais: não adianta insistir
        pararReconexao();
        onlineRoom = null;
        openModal('A mesa acabou', m.msg,
          [{ label: 'Voltar ao menu', primary: true, act: toMenu }]);
      } else if ($('#screen-join').classList.contains('is-active')) { err.hidden = false; err.textContent = m.msg; }
      else if ($('#screen-tables').classList.contains('is-active')) {
        const e2 = $('#tables-err'); e2.hidden = false; e2.textContent = m.msg;
      } else openModal('Ops', m.msg, [{ label: 'Entendi', primary: true }]);
    } else if (m.t === 'kicked') {
      openModal('Você saiu da mesa', m.msg || 'O anfitrião encerrou a mesa.',
        [{ label: 'Voltar ao menu', primary: true, act: toMenu }]);
    }
  }

  function renderLobby(m) {
    $('#lobby-code').textContent = m.code;
    if (m.url) $('#lobby-url').textContent = m.url;
    const ul = $('#lobby-list');
    ul.innerHTML = '';
    m.players.forEach(p => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="av">${p.avatar}</span><span class="nm"></span>` +
        (p.isHost ? '<span class="rl">anfitrião</span>' : p.isBot ? '<span class="rl">bot</span>' : '');
      $('.nm', li).textContent = p.name;
      if (isHost && p.isBot) {
        const k = document.createElement('button');
        k.className = 'kick'; k.textContent = '✕'; k.title = 'Remover';
        k.addEventListener('click', () => send({ t: 'removeBot', id: p.id }));
        li.appendChild(k);
      }
      ul.appendChild(li);
    });
    $('#lobby-actions').hidden = !isHost;
    $('#lobby-hint').textContent = isHost
      ? (m.players.length >= 2 ? 'Tudo pronto. Pode começar.' : 'Precisa de pelo menos 2 na mesa — chame alguém ou adicione um bot.')
      : 'Esperando o anfitrião começar…';
  }

  function toMenu() {
    closeModal();
    closeDrawers();
    pararReconexao();
    onlineRoom = null;
    $('#chat-log').innerHTML = '';
    $('#chat-vazio').hidden = false;
    marcarChatLido();
    if (ctrl) { ctrl.stop(); ctrl = null; }
    if (ws) { try { send({ t: 'leave' }); ws.close(); } catch (e) { } ws = null; }
    mode = null; S = null; browsing = false;
    show('screen-menu');
  }
  $('#btn-exit').addEventListener('click', () => {
    openModal('Sair da mesa?', 'Suas fichas nesta mesa serão perdidas.', [
      { label: 'Continuar jogando' },
      { label: 'Sair', primary: true, act: toMenu }
    ]);
  });

  /* ============================================================
     RENDERIZAÇÃO
     ============================================================ */
  const POS = {
    1: [[50, 84]],
    2: [[50, 84], [50, 16]],
    3: [[50, 84], [8, 38], [92, 38]],
    4: [[50, 84], [7, 50], [50, 15], [93, 50]],
    5: [[50, 84], [7, 58], [22, 17], [78, 17], [93, 58]],
    6: [[50, 84], [6, 60], [17, 18], [50, 14], [83, 18], [94, 60]],
    7: [[50, 84], [5, 64], [10, 27], [34, 15], [66, 15], [90, 27], [95, 64]],
    8: [[50, 86], [19, 82], [5, 58], [12, 24], [50, 14], [88, 24], [95, 58], [81, 82]]
  };
  const SUIT_CLASS = c => (P.suitOf(c) === 1 || P.suitOf(c) === 2) ? 'red' : '';

  function cardEl(c, i, animate) {
    const d = document.createElement('div');
    if (c == null) { d.className = 'card back'; }
    else {
      d.className = 'card ' + SUIT_CLASS(c);
      d.innerHTML = `<span class="r"></span><span class="s"></span>`;
      $('.r', d).textContent = P.RANKS[P.rankOf(c)];
      $('.s', d).textContent = P.SUITS[P.suitOf(c)];
    }
    if (animate) { d.classList.add('in'); d.style.setProperty('--d', (i * 70) + 'ms'); }
    return d;
  }

  const CHIP_TYPES = [
    { v: 1000, c: '#20202A', c2: '#E9E4D8' },
    { v: 500, c: '#5B3A86', c2: '#EFE7F7' },
    { v: 100, c: '#1F4F86', c2: '#E4EEF9' },
    { v: 25, c: '#2C6E4B', c2: '#E4F3EA' },
    { v: 5, c: '#A22C36', c2: '#F8E6E7' },
    { v: 1, c: '#D8D2C4', c2: '#4A443B' }
  ];
  function chipsFor(amount, maxDiscs) {
    // Escolhe a ficha-base para a pilha ter altura legível: o troco exato
    // faria um pote de 3.000 virar 3 fichas, menor que um pote de 30.
    const base = CHIP_TYPES.find(t => amount / t.v >= 4) || CHIP_TYPES[CHIP_TYPES.length - 1];
    const n = Math.max(1, Math.min(maxDiscs, Math.round(amount / base.v)));
    return new Array(n).fill(base);
  }
  function chipEl(t) {
    const d = document.createElement('span');
    d.className = 'chip';
    d.style.setProperty('--c', t.c);
    d.style.setProperty('--c2', t.c2);
    return d;
  }

  function paint(state) {
    if (!state) return;
    const prev = S;
    S = state;
    const newHand = state.handNo !== lastHand;
    if (newHand) { lastHand = state.handNo; $('#board').innerHTML = ''; }

    $('#hud-hand').textContent = 'Mão ' + state.handNo;
    $('#hud-blinds').textContent = fmt(state.smallBlind) + ' / ' + fmt(state.bigBlind);

    paintBoard(state, newHand);
    paintPot(state);
    paintSeats(state, prev);
    paintActions(state);
    paintLog(state);

    $('#table-msg').textContent = state.phase === 'ended' ? (state.message || '')
      : state.phase === 'waiting' ? 'Aguardando jogadores…' : '';

    if (state.phase === 'ended') checkEndOfHand(state);
  }

  function paintBoard(state, newHand) {
    const box = $('#board');
    if (box.children.length > state.board.length) box.innerHTML = '';
    const have = box.children.length;
    for (let i = have; i < state.board.length; i++) {
      box.appendChild(cardEl(state.board[i], i - have, true));
      Sound.deal();
    }
  }

  function paintPot(state) {
    const pot = $('#pot');
    const amount = state.pot;
    pot.hidden = amount <= 0;
    if (amount <= 0) { lastPot = 0; return; }
    $('#pot-value').textContent = fmt(amount);
    const box = $('#pot-chips');
    const key = String(amount);
    if (box.dataset.k !== key) {
      box.dataset.k = key;
      box.innerHTML = '';
      const list = chipsFor(amount, 20);
      const cols = Math.max(1, Math.min(3, Math.ceil(list.length / 6)));
      for (let c = 0; c < cols; c++) {
        const col = document.createElement('div');
        col.className = 'pot-col';
        list.filter((_, i) => i % cols === c).slice(0, 7).forEach(t => col.appendChild(chipEl(t)));
        box.appendChild(col);
      }
    }
    if (amount > lastPot) {
      pot.classList.remove('bump');
      void pot.offsetWidth;
      pot.classList.add('bump');
      if (lastPot > 0) Sound.chip();
    }
    lastPot = amount;
  }

  function paintSeats(state, prev) {
    const box = $('#seats');
    const n = state.players.length;
    const meIdx = Math.max(0, state.players.findIndex(p => p.id === myId));
    const pos = POS[Math.min(8, n)] || POS[8];

    if (box.dataset.n !== String(n) || box.dataset.ids !== state.players.map(p => p.id).join()) {
      box.innerHTML = '';
      box.dataset.n = String(n);
      box.dataset.ids = state.players.map(p => p.id).join();
    }

    for (let k = 0; k < n; k++) {
      const p = state.players[(meIdx + k) % n];
      let el = box.querySelector('[data-pid="' + CSS.escape(p.id) + '"]');
      if (!el) {
        el = document.createElement('div');
        el.dataset.pid = p.id;
        el.innerHTML =
          '<div class="tell" hidden></div>' +
          '<div class="seat-cards"></div>' +
          '<div class="plaque"><span class="av"></span><span class="id"><span class="nm"></span><span class="ch"></span></span><span class="badge-d" hidden>D</span></div>' +
          '<div class="seat-bet" hidden><span class="chip"></span><span class="v"></span></div>';
        box.appendChild(el);
      }
      const [x, y] = pos[k];
      el.style.setProperty('--x', x + '%');
      el.style.setProperty('--y', y + '%');
      el.className = 'seat' +
        (p.id === myId ? ' hero' : '') +
        (y < 45 ? ' top' : '') +
        (y < 45 ? ' b-down' : y > 55 ? ' b-up' : (x < 50 ? ' b-right' : ' b-left')) +
        (p.folded ? ' folded' : '') +
        (state.actorId === p.id ? ' turn' : '') +
        (p.won > 0 && state.phase === 'ended' ? ' winner' : '') +
        (p.chips <= 0 && p.folded ? ' out' : '');

      $('.av', el).textContent = p.avatar;
      $('.nm', el).textContent = p.name + (p.connected === false ? ' ⚠' : '');
      $('.ch', el).textContent = p.chips > 0 ? fmt(p.chips) : (p.sittingOut ? 'fora' : 'sem fichas');
      $('.badge-d', el).hidden = state.dealerId !== p.id;

      // cartas
      const cards = $('.seat-cards', el);
      const sig = (p.hole ? p.hole.join(',') : 'x' + p.cardCount) + '|' + p.folded + '|' + state.handNo;
      if (cards.dataset.sig !== sig) {
        const fresh = cards.dataset.hand !== String(state.handNo);
        cards.dataset.sig = sig;
        cards.dataset.hand = String(state.handNo);
        cards.innerHTML = '';
        // quem desistiu não mostra cartas: o mão vai para o muck
        const count = p.folded ? 0 : (p.hole ? p.hole.length : p.cardCount);
        for (let i = 0; i < count; i++) {
          cards.appendChild(cardEl(p.hole ? p.hole[i] : null, i, fresh));
        }
        if (fresh && count && p.id === myId) Sound.deal();
      }

      // aposta na frente do assento
      const bet = $('.seat-bet', el);
      bet.hidden = !(p.bet > 0);
      if (p.bet > 0) {
        $('.v', bet).textContent = fmt(p.bet);
        const t = chipsFor(p.bet, 1)[0];
        const chip = $('.chip', bet);
        chip.style.setProperty('--c', t.c);
        chip.style.setProperty('--c2', t.c2);
      }

      // fala do bot / resultado
      const tell = $('.tell', el);
      let text = '';
      if (state.phase === 'ended' && p.won > 0) text = '+' + fmt(p.won) + (p.handName ? ' · ' + p.handName : '');
      else if (state.phase === 'ended' && p.handName && !p.folded) text = p.handName;
      else if (p.tell && !p.folded) text = p.tell;
      else if (p.lastAction && p.lastAction !== 'SB' && p.lastAction !== 'BB'
        && state.actorId !== p.id && !p.folded) text = p.lastAction;
      tell.hidden = !text;
      tell.textContent = text;
      tell.classList.toggle('seat-won', state.phase === 'ended' && p.won > 0);
    }
  }

  /* ---------- barra de ações ---------- */
  let raiseOpen = false;

  function paintActions(state) {
    const you = state.you;
    const acts = $('#acts'), waiting = $('#waiting');
    const myTurn = you && you.isTurn && you.legal;

    if (!myTurn) {
      acts.classList.add('hidden');
      waiting.classList.remove('hidden');
      closeRaise();
      const actor = state.players.find(p => p.id === state.actorId);
      waiting.textContent =
        state.phase === 'ended' ? 'Fim da mão' :
          state.phase === 'waiting' ? 'Aguardando jogadores…' :
            actor ? 'Vez de ' + actor.name + '…' : 'Distribuindo…';
      $('#turn-timer').hidden = true;
      stopTimer();
      return;
    }

    acts.classList.remove('hidden');
    waiting.classList.add('hidden');
    const L = you.legal;

    const me = state.players.find(p => p.id === myId) || { chips: 0 };
    const fold = $('.act-fold'), call = $('.act-call'), raise = $('.act-raise');

    // Sem aposta na mesa, desistir é jogar fichas fora: some com o botão.
    acts.classList.toggle('two', L.canCheck);
    fold.hidden = L.canCheck;
    fold.textContent = 'Desistir';
    fold.dataset.act = 'fold';

    if (L.canCheck) { call.innerHTML = 'Mesa'; call.dataset.act = 'check'; }
    else {
      const eTudo = L.callAmount >= me.chips;
      call.innerHTML = (eTudo ? 'Pagar tudo' : 'Pagar') + '<b>' + fmt(L.callAmount) + '</b>';
      call.dataset.act = 'call';
    }
    call.disabled = false;
    raise.disabled = !L.canRaise;
    raise.innerHTML = (state.currentBet > 0 ? 'Aumentar' : 'Apostar') +
      (L.canRaise && L.minRaiseTo >= L.maxRaiseTo ? '<b>all-in</b>' : '');

    if (state.actorId === myId && !acts.dataset.rang) { Sound.turn(); acts.dataset.rang = '1'; }
    if (state.actorId !== myId) acts.dataset.rang = '';

    if (turnDeadline) startTimer(); else { $('#turn-timer').hidden = true; stopTimer(); }
    if (raiseOpen) syncRaise(L);
  }

  function doAct(action, amount) {
    if (mode === 'local' && ctrl) {
      const r = ctrl.playerAct(myId, action, amount);
      if (!r.ok) flash(r.error);
    } else send({ t: 'act', action, amount });
    closeRaise();
  }

  $('#acts').addEventListener('click', e => {
    const b = e.target.closest('.act'); if (!b || b.disabled) return;
    const a = b.dataset.act;
    if (a === 'raise') openRaise(); else doAct(a);
  });

  function openRaise() {
    if (!S || !S.you || !S.you.legal) return;
    raiseOpen = true;
    $('#raise-panel').hidden = false;
    $('#acts').classList.add('hidden');
    syncRaise(S.you.legal, true);
  }
  function closeRaise() {
    raiseOpen = false;
    $('#raise-panel').hidden = true;
    if (S && S.you && S.you.isTurn) $('#acts').classList.remove('hidden');
  }
  $('#raise-cancel').addEventListener('click', closeRaise);
  $('#raise-ok').addEventListener('click', () => doAct('raise', Number($('#raise-range').value)));

  function syncRaise(L, reset) {
    const range = $('#raise-range');
    const step = Math.max(1, S.smallBlind);
    range.min = L.minRaiseTo;
    range.max = L.maxRaiseTo;
    range.step = step;
    if (reset || Number(range.value) < L.minRaiseTo || Number(range.value) > L.maxRaiseTo) {
      const pot = Math.min(L.maxRaiseTo, Math.max(L.minRaiseTo, S.currentBet + Math.round((L.potNow + L.callAmount) * .6)));
      range.value = pot;
    }
    updateRaiseOut();

    const q = $('#raise-quick');
    const opts = [
      { label: '½ pote', v: S.currentBet + Math.round((L.potNow + L.callAmount) * .5) },
      { label: '¾ pote', v: S.currentBet + Math.round((L.potNow + L.callAmount) * .75) },
      { label: 'Pote', v: S.currentBet + L.potNow + L.callAmount },
      { label: 'All-in', v: L.maxRaiseTo }
    ];
    q.innerHTML = '';
    opts.forEach(o => {
      const v = Math.max(L.minRaiseTo, Math.min(L.maxRaiseTo, Math.round(o.v)));
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = o.label;
      b.addEventListener('click', () => { range.value = v; updateRaiseOut(); });
      q.appendChild(b);
    });
  }
  function updateRaiseOut() {
    const range = $('#raise-range');
    const v = Number(range.value);
    $('#raise-out').textContent = fmt(v);
    const pct = ((v - range.min) / Math.max(1, range.max - range.min)) * 100;
    range.style.setProperty('--pct', pct + '%');
  }
  $('#raise-range').addEventListener('input', updateRaiseOut);

  /* ---------- cronômetro do turno (rede) ---------- */
  function startTimer() {
    const bar = $('#turn-timer');
    bar.hidden = false;
    stopTimer();
    const total = Math.max(1, turnDeadline - Date.now());
    const t0 = Date.now();
    const tick = () => {
      const left = turnDeadline - Date.now();
      const f = Math.max(0, Math.min(1, left / total));
      $('i', bar).style.transform = 'scaleX(' + f + ')';
      bar.classList.toggle('low', f < .25);
      if (left > 0) timerRAF = requestAnimationFrame(tick);
    };
    tick();
  }
  function stopTimer() { if (timerRAF) { cancelAnimationFrame(timerRAF); timerRAF = null; } }

  /* ---------- histórico ---------- */
  function paintLog(state) {
    const ol = $('#log');
    if (ol.dataset.k === String(state.log.length) + '|' + state.handNo) return;
    ol.dataset.k = String(state.log.length) + '|' + state.handNo;
    ol.innerHTML = '';
    state.log.slice().reverse().forEach(e => {
      const li = document.createElement('li');
      li.textContent = e.text;
      if (e.text.startsWith('—')) li.className = 'head';
      ol.appendChild(li);
    });
  }
  $('#btn-hist').addEventListener('click', () => { closeDrawers(); $('#drawer').hidden = false; });
  $('#drawer-close').addEventListener('click', closeDrawers);

  /* ---------- combinações (tutorial) ---------- */
  // carta = valor * 4 + naipe, com naipe 0=♠ 1=♥ 2=♦ 3=♣ e valor 0='2' … 12='A'
  const K = (valor, naipe) => valor * 4 + naipe;
  const RANKINGS = [
    { name: 'Royal flush', cards: [K(12, 0), K(11, 0), K(10, 0), K(9, 0), K(8, 0)],
      desc: 'A sequência A-K-Q-J-10 inteira no mesmo naipe. Não existe mão melhor.' },
    { name: 'Straight flush', cards: [K(7, 1), K(6, 1), K(5, 1), K(4, 1), K(3, 1)],
      desc: 'Cinco valores seguidos, todos do mesmo naipe.' },
    { name: 'Quadra', cards: [K(10, 0), K(10, 1), K(10, 2), K(10, 3), K(5, 0)],
      desc: 'As quatro cartas de um mesmo valor. A quinta é só o kicker.' },
    { name: 'Full house', cards: [K(9, 0), K(9, 1), K(9, 2), K(2, 3), K(2, 0)],
      desc: 'Uma trinca mais um par. Entre dois full houses, ganha a trinca mais alta.' },
    { name: 'Flush', cards: [K(12, 2), K(9, 2), K(6, 2), K(3, 2), K(1, 2)],
      desc: 'Cinco cartas do mesmo naipe, em qualquer ordem. Desempata pela mais alta.' },
    { name: 'Sequência', cards: [K(7, 0), K(6, 1), K(5, 2), K(4, 3), K(3, 0)],
      desc: 'Cinco valores seguidos, naipes misturados. O ás também vale como 1 no A-2-3-4-5.' },
    { name: 'Trinca', cards: [K(6, 0), K(6, 1), K(6, 2), K(11, 3), K(0, 0)],
      desc: 'Três cartas do mesmo valor.' },
    { name: 'Dois pares', cards: [K(12, 0), K(12, 1), K(4, 2), K(4, 3), K(10, 0)],
      desc: 'Dois pares diferentes. Desempata pelo par mais alto, depois pelo kicker.' },
    { name: 'Um par', cards: [K(8, 0), K(8, 1), K(12, 2), K(5, 3), K(2, 0)],
      desc: 'Duas cartas do mesmo valor.' },
    { name: 'Carta alta', cards: [K(12, 0), K(10, 1), K(7, 2), K(3, 3), K(0, 0)],
      desc: 'Nenhuma combinação fechou: vale a carta mais alta da mão.' }
  ];

  let ranksBuilt = false;
  function buildRanks() {
    if (ranksBuilt) return;
    ranksBuilt = true;
    const ol = $('#ranks');
    RANKINGS.forEach((r, i) => {
      const li = document.createElement('li');
      const head = document.createElement('div');
      head.className = 'rank-head';
      head.innerHTML = '<span class="rank-n"></span><span class="rank-name"></span>';
      $('.rank-n', head).textContent = i + 1;
      $('.rank-name', head).textContent = r.name;
      const cards = document.createElement('div');
      cards.className = 'rank-cards';
      r.cards.forEach(c => cards.appendChild(cardEl(c)));
      const desc = document.createElement('p');
      desc.className = 'rank-desc';
      desc.textContent = r.desc;
      li.append(head, cards, desc);
      ol.appendChild(li);
    });
  }
  /* ---------- conversa da mesa ---------- */
  let chatNaoLidas = 0;

  function addChat(msg) {
    const ol = $('#chat-log');
    const li = document.createElement('li');
    if (msg.from === myId) li.className = 'mine';
    li.innerHTML = '<span class="chat-who"></span><span class="chat-text"></span>';
    $('.chat-who', li).textContent = msg.from === myId ? 'você' : (msg.avatar + ' ' + msg.name);
    $('.chat-text', li).textContent = msg.text;
    ol.appendChild(li);
    while (ol.children.length > 60) ol.removeChild(ol.firstChild);
    ol.scrollTop = ol.scrollHeight;
    $('#chat-vazio').hidden = true;

    if ($('#drawer-chat').hidden && msg.from !== myId) {
      chatNaoLidas++;
      const b = $('#chat-badge');
      b.hidden = false;
      b.textContent = chatNaoLidas > 9 ? '9+' : String(chatNaoLidas);
    }
  }

  function marcarChatLido() {
    chatNaoLidas = 0;
    $('#chat-badge').hidden = true;
  }

  $('#btn-chat').addEventListener('click', () => {
    closeDrawers();
    $('#drawer-chat').hidden = false;
    marcarChatLido();
    const ol = $('#chat-log');
    ol.scrollTop = ol.scrollHeight;
    $('#chat-input').focus();
  });
  $('#chat-close').addEventListener('click', closeDrawers);
  $('#chat-form').addEventListener('submit', e => {
    e.preventDefault();
    const inp = $('#chat-input');
    const text = inp.value.trim();
    if (!text) return;
    send({ t: 'chat', text });
    inp.value = '';
    inp.focus();
  });

  // as gavetas ocupam o mesmo canto: só uma por vez
  function closeDrawers() {
    $('#drawer').hidden = true;
    $('#drawer-help').hidden = true;
    $('#drawer-chat').hidden = true;
  }
  $('#btn-help').addEventListener('click', () => { buildRanks(); closeDrawers(); $('#drawer-help').hidden = false; });
  $('#help-close').addEventListener('click', closeDrawers);
  $('#btn-sound').addEventListener('click', e => {
    Sound.on = !Sound.on;
    localStorage.setItem('carteado.som', Sound.on ? '1' : '0');
    e.currentTarget.classList.toggle('off', !Sound.on);
    if (Sound.on) Sound.chip();
  });
  if (!Sound.on) $('#btn-sound').classList.add('off');

  /* ---------- fim de mão / fim de jogo ---------- */
  let lastEndHand = -1;
  function checkEndOfHand(state) {
    if (lastEndHand === state.handNo) return;
    lastEndHand = state.handNo;
    const me = state.players.find(p => p.id === myId);
    if (me && me.won > 0) Sound.win();

    const alive = state.players.filter(p => p.chips > 0 && !p.sittingOut);
    if (alive.length <= 1) {
      const champ = alive[0];
      setTimeout(() => {
        if (champ && champ.id === myId) {
          Sound.win();
          openModal('Você limpou a mesa', 'Todas as fichas são suas. Bela mão.',
            [{ label: 'Jogar de novo', primary: true, act: () => { closeModal(); mode === 'local' ? startLocal() : toMenu(); } },
            { label: 'Voltar ao menu', act: toMenu }]);
        } else {
          openModal('Fim de jogo', (champ ? champ.name + ' ficou com todas as fichas.' : 'A mesa acabou.'),
            [{ label: 'Nova mesa', primary: true, act: () => { closeModal(); mode === 'local' ? startLocal() : toMenu(); } },
            { label: 'Voltar ao menu', act: toMenu }]);
        }
      }, 2200);
      return;
    }
    if (me && me.chips <= 0 && mode === 'local') {
      Sound.lose();
      if (ctrl) ctrl.stop();
      setTimeout(() => openModal('Suas fichas acabaram', 'Você pode recomprar e voltar para a mesa, ou encerrar por aqui.', [
        { label: 'Recomprar ' + fmt(setup.chips), primary: true, act: () => {
            closeModal();
            const p = ctrl.game.byId(myId);
            p.chips = setup.chips; p.sittingOut = false;
            ctrl.running = true; ctrl.newHand();
          } },
        { label: 'Voltar ao menu', act: toMenu }
      ]), 2000);
    }
    if (me && me.chips <= 0 && mode === 'online') {
      setTimeout(() => flash('Suas fichas acabaram. Você continua assistindo à mesa.'), 1500);
    }
  }

  /* ---------- modal e avisos ---------- */
  function openModal(title, text, actions) {
    $('#modal-title').textContent = title;
    $('#modal-text').textContent = text;
    const box = $('#modal-acts');
    box.innerHTML = '';
    (actions || []).forEach(a => {
      const b = document.createElement('button');
      b.className = a.primary ? 'primary' : 'ghost';
      b.textContent = a.label;
      b.addEventListener('click', () => { closeModal(); if (a.act) a.act(); });
      box.appendChild(b);
    });
    $('#modal').hidden = false;
  }
  function closeModal() { $('#modal').hidden = true; }

  let flashTimer = null;
  function flash(msg) {
    const el = $('#table-msg');
    el.textContent = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { if (S) el.textContent = S.phase === 'ended' ? (S.message || '') : ''; }, 2600);
  }

  /* ---------- atalhos de teclado ---------- */
  document.addEventListener('keydown', e => {
    // gaveta aberta cobre a mesa: Escape fecha antes de qualquer outro atalho
    if (e.key === 'Escape' && !($('#drawer').hidden && $('#drawer-help').hidden && $('#drawer-chat').hidden)) {
      closeDrawers(); return;
    }
    if (!S || !S.you || !S.you.isTurn) return;
    if (e.target.matches('input')) return;
    const L = S.you.legal; if (!L) return;
    if (e.key === 'f') doAct(L.canCheck ? 'check' : 'fold');
    else if (e.key === 'c') doAct(L.canCheck ? 'check' : 'call');
    else if (e.key === 'r' && L.canRaise) { raiseOpen ? closeRaise() : openRaise(); }
    else if (e.key === 'Enter' && raiseOpen) doAct('raise', Number($('#raise-range').value));
    else if (e.key === 'Escape' && raiseOpen) closeRaise();
  });

  // primeiro toque libera o áudio nos navegadores móveis
  document.addEventListener('pointerdown', function once() {
    Sound.ready();
    document.removeEventListener('pointerdown', once);
  }, { once: true });
})();
