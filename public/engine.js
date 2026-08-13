/* ============================================================
   MOTOR DE POKER — Texas Hold'em No Limit
   Compartilhado entre o navegador (modo local) e o servidor (rede).
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && typeof module.exports === 'object') module.exports = factory();
  else root.Poker = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------- Cartas ----------
     Carta = inteiro 0..51.  rank = c >> 2  (0='2' ... 12='A'),  naipe = c & 3 */
  const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const SUITS = ['♠', '♥', '♦', '♣'];
  const CATS = ['Carta alta', 'Um par', 'Dois pares', 'Trinca', 'Sequência',
    'Flush', 'Full house', 'Quadra', 'Straight flush'];

  const rankOf = c => c >> 2;
  const suitOf = c => c & 3;
  const cardName = c => RANKS[c >> 2] + SUITS[c & 3];

  function makeDeck() {
    const d = new Array(52);
    for (let i = 0; i < 52; i++) d[i] = i;
    return d;
  }
  function shuffle(d) {
    for (let i = d.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      const t = d[i]; d[i] = d[j]; d[j] = t;
    }
    return d;
  }

  /* ---------- Avaliador de 5..7 cartas ----------
     Devolve um inteiro comparável: categoria * 13^5 + desempates. */
  const P5 = 371293; // 13^5
  function mk(cat, tb) {
    let v = cat;
    for (let i = 0; i < 5; i++) v = v * 13 + (tb[i] || 0);
    return v;
  }
  function straightHigh(present) {
    for (let hi = 12; hi >= 4; hi--) {
      let ok = true;
      for (let k = 0; k < 5; k++) if (!present[hi - k]) { ok = false; break; }
      if (ok) return hi;
    }
    // roda: A,2,3,4,5
    if (present[12] && present[0] && present[1] && present[2] && present[3]) return 3;
    return -1;
  }

  function evaluate(cards) {
    const rc = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const sc = [0, 0, 0, 0];
    const present = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i], r = c >> 2, s = c & 3;
      rc[r]++; sc[s]++; present[r] = 1;
    }
    let fs = -1;
    for (let s = 0; s < 4; s++) if (sc[s] >= 5) fs = s;

    if (fs >= 0) {
      const fp = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      const fr = [];
      for (let i = 0; i < cards.length; i++) {
        if ((cards[i] & 3) === fs) { fp[cards[i] >> 2] = 1; fr.push(cards[i] >> 2); }
      }
      const sf = straightHigh(fp);
      if (sf >= 0) return mk(8, [sf]);
      fr.sort((a, b) => b - a);
      return mk(5, fr.slice(0, 5));
    }

    const quads = [], trips = [], pairs = [], desc = [];
    for (let r = 12; r >= 0; r--) {
      if (rc[r] === 4) quads.push(r);
      else if (rc[r] === 3) trips.push(r);
      else if (rc[r] === 2) pairs.push(r);
      if (rc[r] > 0) desc.push(r);
    }
    if (quads.length) {
      const k = desc.find(r => r !== quads[0]);
      return mk(7, [quads[0], k]);
    }
    if (trips.length >= 2) return mk(6, [trips[0], trips[1]]);
    if (trips.length && pairs.length) return mk(6, [trips[0], pairs[0]]);
    const st = straightHigh(present);
    if (st >= 0) return mk(4, [st]);
    if (trips.length) return mk(3, [trips[0], ...desc.filter(r => r !== trips[0]).slice(0, 2)]);
    if (pairs.length >= 2) {
      const k = desc.find(r => r !== pairs[0] && r !== pairs[1]);
      return mk(2, [pairs[0], pairs[1], k]);
    }
    if (pairs.length) return mk(1, [pairs[0], ...desc.filter(r => r !== pairs[0]).slice(0, 3)]);
    return mk(0, desc.slice(0, 5));
  }

  function handLabel(v) {
    const cat = Math.floor(v / P5);
    if (cat === 8) {
      const hi = Math.floor((v % P5) / (13 * 13 * 13 * 13));
      if (hi === 12) return 'Royal flush';
    }
    return CATS[cat];
  }

  /* ---------- Equity por simulação de Monte Carlo ---------- */
  function equity(hole, board, nOpp, iters) {
    if (nOpp <= 0) return 1;
    const dead = new Uint8Array(52);
    for (const c of hole) dead[c] = 1;
    for (const c of board) dead[c] = 1;
    const deck = [];
    for (let c = 0; c < 52; c++) if (!dead[c]) deck.push(c);

    const missing = 5 - board.length;
    const need = missing + 2 * nOpp;
    const dl = deck.length;
    let score = 0;

    for (let it = 0; it < iters; it++) {
      for (let i = 0; i < need; i++) {
        const j = i + ((Math.random() * (dl - i)) | 0);
        const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
      }
      const full = board.slice();
      for (let i = 0; i < missing; i++) full.push(deck[i]);
      const mine = evaluate(hole.concat(full));
      let best = -1, tied = 0;
      let idx = missing;
      for (let o = 0; o < nOpp; o++) {
        const v = evaluate([deck[idx++], deck[idx++]].concat(full));
        if (v > best) { best = v; tied = 1; }
        else if (v === best) tied++;
      }
      if (mine > best) score += 1;
      else if (mine === best) score += 1 / (tied + 1);
    }
    return score / iters;
  }

  /* ---------- Personalidades da IA ---------- */
  const PERSONAS = [
    { key: 'rocha', name: 'Rocha', avatar: '🗿', agg: 0.20, bluff: 0.06, tight: 0.85, desc: 'Tight-passivo. Só entra com mão feita.' },
    { key: 'fera', name: 'Fera', avatar: '🐆', agg: 0.85, bluff: 0.38, tight: 0.25, desc: 'Loose-agressivo. Pressiona o tempo todo.' },
    { key: 'bia', name: 'Bia', avatar: '🎯', agg: 0.55, bluff: 0.18, tight: 0.55, desc: 'Equilibrada. Joga por pot odds.' },
    { key: 'zeca', name: 'Zeca', avatar: '🍺', agg: 0.30, bluff: 0.10, tight: 0.15, desc: 'Calling station. Paga quase tudo.' },
    { key: 'nina', name: 'Nina', avatar: '🦊', agg: 0.70, bluff: 0.45, tight: 0.60, desc: 'Blefa em spots bons. Perigosa no river.' },
    { key: 'tuba', name: 'Tubarão', avatar: '🦈', agg: 0.62, bluff: 0.22, tight: 0.72, desc: 'Seletivo e agressivo. O mais duro da mesa.' },
    { key: 'pipo', name: 'Pipoca', avatar: '🎲', agg: 0.95, bluff: 0.55, tight: 0.10, desc: 'Maníaco. All-in é opção sempre.' },
    { key: 'dona', name: 'Dona Lu', avatar: '🧶', agg: 0.35, bluff: 0.12, tight: 0.68, desc: 'Paciente. Arma armadilha com mão forte.' }
  ];

  const TELLS = {
    fold: ['Essa não é minha mão.', 'Vou deixar passar.', 'Fora dessa.', 'Nem com reza.'],
    check: ['Mesa.', 'Vou de graça.', 'Deixa correr.', 'Tô só olhando.'],
    call: ['Pago pra ver.', 'Tô dentro.', 'Vamos nessa.', 'Curioso demais.'],
    raise: ['Aumenta aí.', 'Vou pressionar.', 'Cansei de pagar.', 'Sobe o preço.'],
    bluff: ['Confia.', 'Tenho tudo isso aqui.', 'Vai encarar?', 'Sem medo.'],
    allin: ['Tudo!', 'Vai ou racha.', 'É agora.']
  };
  const pick = a => a[(Math.random() * a.length) | 0];

  /* ============================================================
     JOGO
     ============================================================ */
  class Game {
    constructor(cfg = {}) {
      this.smallBlind = cfg.smallBlind || 10;
      this.bigBlind = cfg.bigBlind || 20;
      this.startChips = cfg.startChips || 2000;
      this.players = [];
      this.dealer = -1;
      this.handNo = 0;
      this.phase = 'idle';      // idle | betting | street_end | ended | waiting
      this.street = 'preflop';  // preflop | flop | turn | river
      this.board = [];
      this.deck = [];
      this.pot = 0;
      this.currentBet = 0;
      this.minRaise = this.bigBlind;
      this.raises = 0;
      this.actorIdx = -1;
      this.log = [];
      this.results = null;
      this.message = '';
    }

    /* ---- jogadores ---- */
    addPlayer(p) {
      const player = {
        id: p.id,
        name: p.name,
        avatar: p.avatar || '🙂',
        chips: p.chips != null ? p.chips : this.startChips,
        isBot: !!p.isBot,
        persona: p.persona || null,
        bet: 0, committed: 0, hole: [],
        folded: true, allIn: false, hasActed: false,
        lastAction: '', tell: '', sittingOut: false,
        connected: true, revealed: false, won: 0, handName: '', score: -1
      };
      this.players.push(player);
      return player;
    }
    removePlayer(id) {
      const i = this.players.findIndex(p => p.id === id);
      if (i < 0) return;
      if (i <= this.dealer) this.dealer--;
      if (i < this.actorIdx) this.actorIdx--;
      else if (i === this.actorIdx) this.actorIdx = -1;
      this.players.splice(i, 1);
    }
    byId(id) { return this.players.find(p => p.id === id); }
    inHand() { return this.players.filter(p => !p.folded); }
    canAct() { return this.players.filter(p => !p.folded && !p.allIn); }
    seated() { return this.players.filter(p => p.chips > 0 && !p.sittingOut); }

    note(text) {
      this.log.push({ n: this.handNo, text });
      if (this.log.length > 60) this.log.shift();
    }

    nextIdx(from, test) {
      const n = this.players.length;
      for (let k = 1; k <= n; k++) {
        const i = (from + k + n * 2) % n;
        if (test(this.players[i])) return i;
      }
      return -1;
    }

    /* ---- início da mão ---- */
    startHand() {
      const live = this.seated();
      if (live.length < 2) { this.phase = 'waiting'; this.message = 'Aguardando jogadores…'; return false; }

      this.handNo++;
      this.board = [];
      this.pot = 0;
      this.currentBet = 0;
      this.minRaise = this.bigBlind;
      this.raises = 0;
      this.results = null;
      this.street = 'preflop';
      this.message = '';
      this.deck = shuffle(makeDeck());

      for (const p of this.players) {
        p.bet = 0; p.committed = 0; p.hole = []; p.allIn = false;
        p.hasActed = false; p.lastAction = ''; p.tell = '';
        p.revealed = false; p.won = 0; p.handName = ''; p.score = -1;
        p.folded = !(p.chips > 0 && !p.sittingOut);
      }

      this.dealer = this.nextIdx(this.dealer, p => !p.folded);
      const n = this.inHand().length;
      let sbIdx, bbIdx;
      if (n === 2) { sbIdx = this.dealer; bbIdx = this.nextIdx(this.dealer, p => !p.folded); }
      else { sbIdx = this.nextIdx(this.dealer, p => !p.folded); bbIdx = this.nextIdx(sbIdx, p => !p.folded); }

      this.postBlind(sbIdx, this.smallBlind, 'small blind');
      this.postBlind(bbIdx, this.bigBlind, 'big blind');
      this.currentBet = this.bigBlind;
      this.minRaise = this.bigBlind;

      // distribui 2 cartas a partir do small blind
      let deal = sbIdx;
      for (let k = 0; k < 2 * n; k++) {
        const p = this.players[deal];
        if (!p.folded) p.hole.push(this.deck.pop());
        deal = this.nextIdx(deal, x => !x.folded);
      }

      this.note(`— Mão #${this.handNo} · blinds ${this.smallBlind}/${this.bigBlind} —`);
      this.actorIdx = this.nextIdx(bbIdx, p => !p.folded && !p.allIn);
      this.phase = this.actorIdx >= 0 && this.canAct().length >= 1 ? 'betting' : 'street_end';
      if (this.roundComplete()) this.phase = 'street_end';
      return true;
    }

    postBlind(i, amount, label) {
      const p = this.players[i];
      const a = Math.min(amount, p.chips);
      p.chips -= a; p.bet += a; p.committed += a;
      if (p.chips === 0) p.allIn = true;
      p.lastAction = label === 'small blind' ? 'SB' : 'BB';
      this.note(`${p.name} paga o ${label} (${a})`);
    }

    /* ---- ações permitidas ---- */
    legalFor(i) {
      const p = this.players[i];
      if (!p) return null;
      const call = Math.min(this.currentBet - p.bet, p.chips);
      const maxTo = p.chips + p.bet;
      const minTo = Math.min(this.currentBet + this.minRaise, maxTo);
      return {
        canFold: true,
        canCheck: this.currentBet - p.bet <= 0,
        callAmount: Math.max(0, call),
        canRaise: maxTo > this.currentBet,
        minRaiseTo: minTo,
        maxRaiseTo: maxTo,
        potNow: this.potTotal()
      };
    }

    potTotal() {
      let t = this.pot;
      for (const p of this.players) t += p.bet;
      return t;
    }

    roundComplete() {
      const live = this.inHand();
      if (live.length < 2) return true;
      const actives = this.canAct();
      if (actives.length === 0) return true;
      if (actives.length === 1 && live.length - actives.length >= 1) {
        const a = actives[0];
        if (a.hasActed && a.bet >= this.currentBet) return true;
        if (a.bet >= this.currentBet && a.hasActed) return true;
      }
      return actives.every(p => p.hasActed && p.bet === this.currentBet);
    }

    /* ---- executa uma ação ---- */
    act(playerId, action, amount) {
      if (this.phase !== 'betting') return { ok: false, error: 'Não é hora de agir.' };
      const i = this.actorIdx;
      const p = this.players[i];
      if (!p || p.id !== playerId) return { ok: false, error: 'Não é a sua vez.' };
      const L = this.legalFor(i);

      if (action === 'fold') {
        if (L.canCheck) { action = 'check'; }
        else {
          p.folded = true; p.lastAction = 'Desistiu';
          p.tell = p.isBot ? pick(TELLS.fold) : '';
          this.note(`${p.name} desiste`);
        }
      }
      if (action === 'check') {
        if (!L.canCheck) return { ok: false, error: 'Você não pode passar, há aposta na mesa.' };
        p.lastAction = 'Mesa';
        p.tell = p.isBot ? pick(TELLS.check) : '';
        this.note(`${p.name} passa`);
      } else if (action === 'call') {
        if (L.callAmount <= 0) {
          p.lastAction = 'Mesa';
          this.note(`${p.name} passa`);
        } else {
          const pay = L.callAmount;
          p.chips -= pay; p.bet += pay; p.committed += pay;
          if (p.chips === 0) { p.allIn = true; p.lastAction = 'All-in'; }
          else p.lastAction = `Paga ${pay}`;
          p.tell = p.isBot ? pick(p.allIn ? TELLS.allin : TELLS.call) : '';
          this.note(`${p.name} paga ${pay}${p.allIn ? ' e vai de all-in' : ''}`);
        }
      } else if (action === 'raise' || action === 'bet') {
        if (!L.canRaise) return { ok: false, error: 'Sem fichas para aumentar.' };
        let to = Math.round(Number(amount) || 0);
        if (to > L.maxRaiseTo) to = L.maxRaiseTo;
        if (to < L.minRaiseTo) {
          if (to < L.maxRaiseTo) return { ok: false, error: `Aumento mínimo: ${L.minRaiseTo}.` };
          to = L.maxRaiseTo;
        }
        const wasOpen = this.currentBet === 0;
        const pay = to - p.bet;
        p.chips -= pay; p.bet = to; p.committed += pay;
        if (p.chips === 0) p.allIn = true;
        const raiseBy = to - this.currentBet;
        if (raiseBy >= this.minRaise) {
          this.minRaise = raiseBy;
          for (const o of this.players) if (o !== p && !o.folded && !o.allIn) o.hasActed = false;
        }
        this.currentBet = Math.max(this.currentBet, to);
        this.raises++;
        p.lastAction = p.allIn ? 'All-in' : (wasOpen ? `Aposta ${to}` : `Aumenta ${to}`);
        p.tell = p.isBot ? pick(p.allIn ? TELLS.allin : TELLS.raise) : '';
        this.note(`${p.name} ${wasOpen ? 'aposta' : 'aumenta para'} ${to}${p.allIn ? ' (all-in)' : ''}`);
      } else if (action !== 'fold') {
        return { ok: false, error: 'Ação desconhecida.' };
      }

      p.hasActed = true;
      this.afterAction();
      return { ok: true };
    }

    afterAction() {
      if (this.inHand().length < 2 || this.roundComplete()) { this.phase = 'street_end'; return; }
      const nxt = this.nextIdx(this.actorIdx, p => !p.folded && !p.allIn);
      if (nxt < 0) { this.phase = 'street_end'; return; }
      this.actorIdx = nxt;
      this.phase = 'betting';
    }

    collectBets() {
      for (const p of this.players) { this.pot += p.bet; p.bet = 0; p.hasActed = false; }
      this.currentBet = 0;
      this.minRaise = this.bigBlind;
      this.raises = 0;
    }

    /* ---- avança street (chamado pelo controlador, com pausa) ---- */
    advance() {
      if (this.phase !== 'street_end') return;
      this.collectBets();
      for (const p of this.players) p.tell = '';

      if (this.inHand().length < 2) return this.finish();
      if (this.street === 'river') return this.finish();

      if (this.street === 'preflop') { this.street = 'flop'; this.board.push(this.deck.pop(), this.deck.pop(), this.deck.pop()); }
      else if (this.street === 'flop') { this.street = 'turn'; this.board.push(this.deck.pop()); }
      else { this.street = 'river'; this.board.push(this.deck.pop()); }

      for (const p of this.players) p.lastAction = '';
      this.note(`${this.street.toUpperCase()}: ${this.board.map(cardName).join(' ')}`);

      this.actorIdx = this.nextIdx(this.dealer, p => !p.folded && !p.allIn);
      this.phase = (this.actorIdx >= 0 && this.canAct().length >= 2) ? 'betting' : 'street_end';
    }

    /* ---- side pots ---- */
    buildPots() {
      const levels = [...new Set(this.players.filter(p => p.committed > 0).map(p => p.committed))].sort((a, b) => a - b);
      const pots = [];
      let prev = 0;
      for (const lv of levels) {
        let amount = 0; const elig = [];
        for (const p of this.players) {
          const add = Math.min(p.committed, lv) - Math.min(p.committed, prev);
          if (add > 0) amount += add;
          if (p.committed >= lv && !p.folded) elig.push(p);
        }
        if (amount > 0) pots.push({ amount, elig });
        prev = lv;
      }
      return pots;
    }

    finish() {
      const live = this.inHand();
      const showdown = live.length > 1;
      if (showdown) {
        for (const p of live) {
          p.score = evaluate(p.hole.concat(this.board));
          p.handName = handLabel(p.score);
          p.revealed = true;
        }
      }
      const pots = this.buildPots();
      const summary = [];
      for (let k = 0; k < pots.length; k++) {
        const pot = pots[k];
        const elig = pot.elig.length ? pot.elig : live;
        if (!elig.length) continue;
        let winners;
        if (!showdown) winners = [live[0]];
        else {
          const best = Math.max(...elig.map(p => p.score));
          winners = elig.filter(p => p.score === best);
        }
        // ordena a partir do botão para distribuir ficha ímpar
        const ord = winners.slice().sort((a, b) => {
          const ia = (this.players.indexOf(a) - this.dealer + 99) % this.players.length;
          const ib = (this.players.indexOf(b) - this.dealer + 99) % this.players.length;
          return ia - ib;
        });
        const share = Math.floor(pot.amount / ord.length);
        let rem = pot.amount - share * ord.length;
        for (const w of ord) { const amt = share + (rem-- > 0 ? 1 : 0); w.chips += amt; w.won += amt; }
        summary.push({
          label: k === 0 ? 'Pote principal' : `Pote lateral ${k}`,
          amount: pot.amount,
          winners: ord.map(w => w.id)
        });
      }
      const names = [...new Set(summary.flatMap(s => s.winners))].map(id => this.byId(id));
      this.message = names.length === 1
        ? `${names[0].name} leva ${names[0].won}${showdown && names[0].handName ? ` com ${names[0].handName.toLowerCase()}` : ''}`
        : `Pote dividido entre ${names.map(p => p.name).join(', ')}`;
      this.note(this.message);
      this.pot = 0;
      for (const p of this.players) p.bet = 0;
      this.results = { pots: summary, showdown };
      this.phase = 'ended';
    }

    /* ---- estado visível para um jogador ---- */
    stateFor(viewerId) {
      const showAll = this.phase === 'ended';
      return {
        handNo: this.handNo,
        phase: this.phase,
        street: this.street,
        board: this.board.slice(),
        pot: this.potTotal(),
        potCollected: this.pot,
        currentBet: this.currentBet,
        smallBlind: this.smallBlind,
        bigBlind: this.bigBlind,
        dealerId: this.players[this.dealer] ? this.players[this.dealer].id : null,
        actorId: this.actorIdx >= 0 && this.phase === 'betting' ? this.players[this.actorIdx].id : null,
        message: this.message,
        log: this.log.slice(-40),
        results: this.results,
        players: this.players.map(p => ({
          id: p.id, name: p.name, avatar: p.avatar, chips: p.chips, bet: p.bet,
          folded: p.folded, allIn: p.allIn, isBot: p.isBot, connected: p.connected,
          sittingOut: p.sittingOut, lastAction: p.lastAction, tell: p.tell,
          won: p.won, handName: p.handName,
          hole: (p.id === viewerId || (showAll && p.revealed)) ? p.hole.slice() : null,
          cardCount: p.hole.length
        })),
        you: (() => {
          const i = this.players.findIndex(p => p.id === viewerId);
          if (i < 0) return null;
          const isTurn = this.phase === 'betting' && this.actorIdx === i;
          return { id: viewerId, isTurn, legal: isTurn ? this.legalFor(i) : null };
        })()
      };
    }
  }

  /* ============================================================
     IA
     ============================================================ */
  function botDecision(game, p) {
    const i = game.players.indexOf(p);
    const L = game.legalFor(i);
    const persona = p.persona || PERSONAS[2];
    const opponents = game.inHand().filter(o => o !== p).length;
    const iters = game.street === 'preflop' ? 240 : game.street === 'flop' ? 320 : 420;
    let eq = equity(p.hole, game.board, Math.max(1, opponents), iters);

    // ruído: a IA não é perfeita, e jogadores diferentes leem a mão diferente
    eq += (Math.random() - 0.5) * 0.05;

    const pot = L.potNow;
    const call = L.callAmount;
    const potOdds = call > 0 ? call / (pot + call) : 0;
    // quem aposta tem range mais forte que uma mão aleatória: desconta a equity crua
    if (call > 0) eq -= (0.03 + 0.16 * potOdds) * (1 - persona.tight * 0.25);
    eq = Math.max(0, Math.min(1, eq));
    const stackRatio = p.chips / Math.max(1, game.bigBlind * 20);
    const aggro = persona.agg;
    const bluffChance = persona.bluff * (opponents === 1 ? 1.35 : opponents >= 3 ? 0.5 : 1);
    const streetIdx = ['preflop', 'flop', 'turn', 'river'].indexOf(game.street);

    // Quanto da pilha esta mão justifica arriscar
    const commitCap = eq > 0.86 ? 1 : eq > 0.76 ? 0.55 : eq > 0.66 ? 0.32 : eq > 0.55 ? 0.20 : 0.12;
    const cap = Math.min(1, commitCap * (0.85 + aggro * 0.45));

    const sizeBet = (frac) => {
      // Re-aumento realista: ~2,2x a aposta atual. Aposta de abertura: fração do pote.
      let target = game.currentBet > 0
        ? Math.round(game.currentBet * (2.0 + aggro * 0.6) + pot * 0.10)
        : Math.round(pot * frac);
      target = Math.max(target, game.bigBlind * 2);
      const ceiling = p.bet + Math.round(p.chips * cap);
      if (cap < 1) target = Math.min(target, ceiling);
      const step = game.smallBlind;
      let to = Math.round(target / step) * step;
      to = Math.max(L.minRaiseTo, Math.min(L.maxRaiseTo, to));
      // se o mínimo já estoura o teto, prefere não aumentar
      if (cap < 1 && L.minRaiseTo > p.bet + p.chips * cap * 1.6) return 0;
      return to;
    };

    // cada aumento já feito nesta rodada exige uma mão bem mais forte para re-aumentar
    const warTax = Math.min(0.26, game.raises * 0.10);
    const raiseGate = 0.62 + persona.tight * 0.14 - aggro * 0.14 - streetIdx * 0.012 + warTax;
    const callGate = potOdds * (0.88 + persona.tight * 0.55);

    // Pode passar de graça
    if (call === 0) {
      const wantsValue = eq > raiseGate;
      const wantsBluff = eq < 0.38 && Math.random() < bluffChance * (0.35 + streetIdx * 0.18);
      if (L.canRaise && (wantsValue || wantsBluff)) {
        if (wantsValue && eq > 0.9 && Math.random() < 0.22 && streetIdx > 0) {
          return { action: 'check' }; // armadilha
        }
        const frac = wantsBluff ? 0.45 + Math.random() * 0.2 : 0.4 + eq * 0.55 + aggro * 0.2;
        const to = sizeBet(frac);
        if (to > 0) return { action: 'raise', amount: to, bluff: wantsBluff };
      }
      return { action: 'check' };
    }

    // Precisa pagar
    const commitAll = call >= p.chips;
    const bigCall = call > p.chips * 0.45;
    // Pagar metade da pilha ou mais exige margem confortável sobre as pot odds
    if (bigCall && eq < potOdds + 0.10 - aggro * 0.04) {
      if (!(call <= game.bigBlind * 2)) return { action: 'fold' };
    }
    if (eq < callGate) {
      // barato demais para desistir?
      if (call <= game.bigBlind && eq > 0.30 && Math.random() < 0.55) return { action: 'call' };
      if (call / Math.max(1, p.chips) < 0.03 && eq > 0.25 && Math.random() < 0.4) return { action: 'call' };
      // blefe de re-aumento ocasional
      if (!commitAll && L.canRaise && eq > 0.18 && Math.random() < bluffChance * 0.22 * (streetIdx >= 2 ? 1.4 : 0.7)) {
        const to = sizeBet(0.7);
        if (to > game.currentBet) return { action: 'raise', amount: to, bluff: true };
      }
      return { action: 'fold' };
    }

    if (eq > raiseGate && L.canRaise && !commitAll) {
      const bigHand = eq > 0.82;
      if (bigHand && Math.random() < 0.18 && streetIdx > 0) return { action: 'call' }; // slow play
      const frac = 0.42 + eq * 0.55 + aggro * 0.2;
      let to = sizeBet(frac);
      if (eq > 0.92 && (stackRatio < 0.45 || (aggro > 0.85 && Math.random() < 0.3))) to = L.maxRaiseTo;
      if (to > game.currentBet) return { action: 'raise', amount: to };
    }
    return { action: 'call' };
  }

  /* ============================================================
     CONTROLADOR — dá ritmo ao jogo (bots pensam, streets pausam)
     ============================================================ */
  class Controller {
    constructor(opts = {}) {
      this.game = new Game(opts);
      this.onUpdate = opts.onUpdate || function () { };
      this.botDelay = opts.botDelay || [900, 2100];
      this.streetPause = opts.streetPause || 1100;
      this.endPause = opts.endPause || 4200;
      this.turnLimit = opts.turnLimit || 0; // ms; 0 = sem limite
      this.autoNextHand = opts.autoNextHand !== false;
      this.running = false;
      this.timer = null;
      this.deadline = 0;
    }
    clear() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } this.deadline = 0; }
    later(ms, fn) { this.clear(); this.timer = setTimeout(() => { this.timer = null; fn(); }, ms); }
    emit() { this.onUpdate(); }

    start() { this.running = true; this.newHand(); }
    stop() { this.running = false; this.clear(); }

    newHand() {
      if (!this.running) return;
      if (!this.game.startHand()) { this.emit(); return; }
      this.emit();
      this.schedule();
    }

    schedule() {
      this.clear();
      if (!this.running) return;
      const g = this.game;

      if (g.phase === 'street_end') {
        this.later(this.streetPause, () => { g.advance(); this.emit(); this.schedule(); });
        return;
      }
      if (g.phase === 'ended') {
        if (this.autoNextHand) this.later(this.endPause, () => this.newHand());
        return;
      }
      if (g.phase === 'betting') {
        const p = g.players[g.actorIdx];
        if (!p) return;
        if (p.isBot || p.sittingOut || !p.connected) {
          const [a, b] = this.botDelay;
          this.later(a + Math.random() * (b - a), () => {
            const d = p.isBot ? botDecision(g, p) : { action: g.legalFor(g.actorIdx).canCheck ? 'check' : 'fold' };
            g.act(p.id, d.action, d.amount);
            this.emit();
            this.schedule();
          });
        } else if (this.turnLimit > 0) {
          this.deadline = Date.now() + this.turnLimit;
          this.later(this.turnLimit, () => {
            const L = g.legalFor(g.actorIdx);
            g.act(p.id, L && L.canCheck ? 'check' : 'fold');
            this.emit();
            this.schedule();
          });
        }
      }
    }

    playerAct(id, action, amount) {
      const r = this.game.act(id, action, amount);
      if (r.ok) { this.emit(); this.schedule(); }
      return r;
    }
  }

  return {
    RANKS, SUITS, CATS, PERSONAS,
    makeDeck, shuffle, evaluate, handLabel, equity, cardName, rankOf, suitOf,
    Game, Controller, botDecision
  };
});
