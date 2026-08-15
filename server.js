#!/usr/bin/env node
/* ============================================================
   CARTEADO — servidor de mesas em rede local
   Sem dependências: HTTP estático + WebSocket implementado à mão.
   Uso:  node server.js [porta]
   ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const Poker = require('./public/engine.js');

// Em hospedagem (Render, Fly, Railway…) a porta vem por variável de ambiente
// e é a única que o proxy aceita — por isso ela ganha do argumento da linha.
const PORT = Number(process.env.PORT || process.argv[2] || 8080);
const PUBLIC = path.join(__dirname, 'public');
// Endereço público fixo quando hospedado. O Render preenche RENDER_EXTERNAL_URL
// sozinho; em outros lugares dá para passar CARTEADO_URL na mão.
const EXTERNAL_URL = (process.env.CARTEADO_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
// CARTEADO_FAST=1 acelera tudo (útil para testar a mesa sem esperar)
const FAST = process.env.CARTEADO_FAST === '1';
const TURN_LIMIT = FAST ? 4000 : 25000;   // tempo para agir antes do auto-fold
// Ritmo da mesa em rede. CARTEADO_RITMO=0.5 deixa o dobro de rápido, 2 deixa lento.
const PACE = FAST ? 0.15 : Math.max(0.1, Number(process.env.CARTEADO_RITMO) || 1);
const START_CHIPS = 2000;
const SMALL_BLIND = 10;
const BIG_BLIND = 20;

/* ============================================================
   1. Servidor HTTP estático
   ============================================================ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const server = http.createServer((req, res) => {
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel === '/' || rel === '') rel = './index.html';
  const file = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403).end('Acesso negado'); return; }

  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Não encontrado'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
});

/* ============================================================
   2. WebSocket mínimo (RFC 6455) — só o necessário para JSON
   ============================================================ */
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const sockets = new Set();

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  socket.setNoDelay(true);

  const conn = new Conn(socket, req);
  sockets.add(conn);
  socket.on('close', () => { sockets.delete(conn); onClose(conn); });
  // Socket vindo do 'upgrade' fica meio-aberto: o FIN do cliente só dispara
  // 'end'. Sem destruir aqui, 'close' nunca vem e a mesa segura um fantasma.
  socket.on('end', () => { try { socket.destroy(); } catch (e) { } });
  socket.on('error', () => { try { socket.destroy(); } catch (e) { } });
});

/* Proxy de nuvem corta conexão parada (o Render corta perto de 100 s de silêncio)
   e o navegador não manda ping sozinho. Quem não devolve o pong está morto. */
const PING_EVERY = 25000;
setInterval(() => {
  for (const c of sockets) {
    if (!c.alive) continue;
    if (c.awaitingPong) { c.close(); continue; }
    c.awaitingPong = true;
    c.frame(0x9, Buffer.alloc(0));
  }
}, PING_EVERY).unref();

class Conn {
  constructor(socket, req) {
    this.socket = socket;
    this.host = req.headers.host || null;
    // atrás de um proxy TLS o socket é http, mas o navegador falou https
    this.proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || null;
    this.awaitingPong = false;
    this.browsing = false;       // está olhando a lista de mesas do saguão
    this.lastChat = 0;
    // id provisório: o cliente troca por um vindo do token dele, para que uma
    // queda de sinal não custe a cadeira nem as fichas
    this.id = 'u' + crypto.randomBytes(5).toString('hex');
    this.name = 'Jogador';
    this.room = null;
    this.alive = true;
    this.buf = Buffer.alloc(0);
    this.frag = [];
    this.fragOp = 0;
    socket.on('data', d => this.onData(d));
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const op = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (b.length < 10) return;
        const big = b.readBigUInt64BE(2);
        if (big > 8n * 1024n * 1024n) { this.close(); return; }
        len = Number(big); off = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (b.length < off + maskLen + len) return;

      let payload = b.slice(off + maskLen, off + maskLen + len);
      if (masked) {
        const m = b.slice(off, off + 4);
        const out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ m[i & 3];
        payload = out;
      }
      this.buf = b.slice(off + maskLen + len);

      if (op === 0x8) { this.close(); return; }
      if (op === 0x9) { this.frame(0xA, payload); continue; }
      if (op === 0xA) { this.awaitingPong = false; continue; }
      if (op === 0x0) { this.frag.push(payload); }
      else { this.frag = [payload]; this.fragOp = op; }
      if (!fin) continue;

      const full = Buffer.concat(this.frag);
      this.frag = [];
      if (this.fragOp === 0x1) {
        let msg = null;
        try { msg = JSON.parse(full.toString('utf8')); } catch (e) { continue; }
        try { onMessage(this, msg); } catch (e) { console.error('Erro ao tratar mensagem:', e.message); }
      }
    }
  }

  frame(op, payload) {
    if (!this.alive) return;
    const len = payload.length;
    let head;
    if (len < 126) { head = Buffer.allocUnsafe(2); head[1] = len; }
    else if (len < 65536) { head = Buffer.allocUnsafe(4); head[1] = 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.allocUnsafe(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
    head[0] = 0x80 | op;
    try { this.socket.write(Buffer.concat([head, payload])); } catch (e) { this.close(); }
  }
  send(obj) { this.frame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')); }
  close() {
    if (!this.alive) return;
    this.alive = false;
    try { this.frame(0x8, Buffer.alloc(0)); this.socket.end(); } catch (e) { }
    sockets.delete(this);
    onClose(this);
  }
}

/* ============================================================
   3. Salas
   ============================================================ */
const rooms = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem I, O, 0, 1
const AVATARS = ['🦅', '🐺', '🐢', '🦁', '🐙', '🦉', '🐝', '🦌', '🐊', '🦩'];

function newCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  } while (rooms.has(code));
  return code;
}

class Room {
  constructor(code, hostConn) {
    this.code = code;
    this.hostId = hostConn.id;
    this.conns = new Map();      // id -> Conn (só humanos)
    this.playing = false;
    this.botSeq = 0;
    this.chat = [];              // últimas falas, para quem chega no meio
    this.ctrl = new Poker.Controller({
      smallBlind: SMALL_BLIND,
      bigBlind: BIG_BLIND,
      startChips: START_CHIPS,
      turnLimit: TURN_LIMIT,
      botDelay: [450 * PACE, 1200 * PACE],
      streetPause: 750 * PACE,
      endPause: 10000 * PACE,   // tempo com o vencedor na tela
      onUpdate: () => this.broadcastState()
    });
  }

  get game() { return this.ctrl.game; }

  addHuman(conn) {
    // Mesmo token já sentado: é reconexão (ou outra aba). A conexão velha sai
    // sem levar a cadeira junto — por isso o room dela cai antes do close.
    const antigo = this.conns.get(conn.id);
    if (antigo && antigo !== conn) {
      antigo.room = null;
      antigo.send({ t: 'kicked', msg: 'Esta mesa foi aberta em outra janela.' });
      antigo.close();
    }

    conn.room = this.code;
    conn.browsing = false;       // sentou: não precisa mais da lista do saguão
    this.conns.set(conn.id, conn);
    const taken = this.game.players.map(p => p.avatar);
    const av = AVATARS.find(a => !taken.includes(a)) || '🙂';
    const existing = this.game.byId(conn.id);
    if (existing) {
      // voltou: retoma a cadeira e as fichas, e volta a ser distribuído
      existing.connected = true;
      existing.name = conn.name;
      existing.sittingOut = false;
    } else {
      this.game.addPlayer({ id: conn.id, name: conn.name, avatar: av, chips: START_CHIPS });
    }
    conn.send({
      t: 'joined', youId: conn.id, code: this.code,
      isHost: conn.id === this.hostId, url: publicUrl(conn),
      voltou: !!existing
    });
    if (this.chat.length) conn.send({ t: 'chatlog', msgs: this.chat });
    this.broadcastLobby();
    if (this.playing) this.broadcastState();
  }

  /* ---- conversa da mesa ---- */
  say(conn, text) {
    const p = this.game.byId(conn.id);
    const msg = { from: conn.id, name: conn.name, avatar: p ? p.avatar : '🙂', text };
    this.chat.push(msg);
    if (this.chat.length > 40) this.chat.shift();
    for (const c of this.conns.values()) c.send({ t: 'chat', msg });
  }

  addBot() {
    if (this.game.players.length >= MAX_SEATS) return;
    const used = this.game.players.map(p => p.persona && p.persona.key).filter(Boolean);
    const free = Poker.PERSONAS.filter(p => !used.includes(p.key));
    const pers = (free.length ? free : Poker.PERSONAS)[crypto.randomInt(free.length || Poker.PERSONAS.length)];
    this.game.addPlayer({
      id: 'bot' + (++this.botSeq) + '_' + this.code,
      name: pers.name, avatar: pers.avatar,
      isBot: true, persona: pers, chips: START_CHIPS
    });
    this.broadcastLobby();
    if (this.playing) this.broadcastState();
  }

  removePlayer(id) {
    const p = this.game.byId(id);
    if (!p) return;
    const wasTheirTurn = this.game.players[this.game.actorIdx] === p;
    if (this.game.phase === 'betting' || this.game.phase === 'street_end') {
      p.connected = false; p.sittingOut = true;   // sai de verdade no fim da mão
    } else {
      this.game.removePlayer(id);
    }
    this.conns.delete(id);
    this.broadcastLobby();
    if (this.playing) {
      // se a mesa estava esperando justamente essa pessoa, não espera o cronômetro
      if (wasTheirTurn && this.ctrl.running) this.ctrl.schedule();
      this.broadcastState();
    }
  }

  prune() {
    const phase = this.game.phase;
    if (phase === 'betting' || phase === 'street_end') return;
    const gone = this.game.players.filter(p => !p.isBot && !this.conns.has(p.id));
    gone.forEach(p => this.game.removePlayer(p.id));
    if (gone.length) this.broadcastLobby();
  }

  lobbyPayload(forId) {
    return {
      t: 'lobby',
      code: this.code,
      playing: this.playing,
      isHost: forId === this.hostId,
      players: this.game.players.map(p => ({
        id: p.id, name: p.name, avatar: p.avatar,
        isBot: p.isBot, isHost: p.id === this.hostId
      }))
    };
  }
  broadcastLobby() {
    for (const c of this.conns.values()) {
      const payload = this.lobbyPayload(c.id);
      payload.url = publicUrl(c);
      c.send(payload);
    }
    pushHall();   // mudou o elenco da mesa: o saguão precisa saber
  }
  broadcastState() {
    this.prune();
    const deadline = this.ctrl.deadline || 0;
    for (const c of this.conns.values()) {
      c.send({ t: 'state', state: this.game.stateFor(c.id), deadline });
    }
  }

  start() {
    if (this.game.players.length < 2) return;
    this.playing = true;
    this.ctrl.start();
    pushHall();
  }

  destroy() {
    this.ctrl.stop();
    for (const c of this.conns.values()) c.send({ t: 'kicked', msg: 'A mesa foi encerrada.' });
    rooms.delete(this.code);
    pushHall();
    log(`mesa ${this.code} encerrada`);
  }
}

/* ============================================================
   3b. Saguão — quem está online e quais mesas aceitam gente
   ============================================================ */
const MAX_SEATS = 8;

function hallPayload() {
  const mesas = [];
  for (const r of rooms.values()) {
    const host = r.conns.get(r.hostId);
    const bots = r.game.players.filter(p => p.isBot).length;
    mesas.push({
      code: r.code,
      host: host ? host.name : '—',
      humans: r.conns.size,
      bots,
      seats: r.game.players.length,
      playing: r.playing,
      full: r.game.players.length >= MAX_SEATS
    });
  }
  // quem dá para entrar primeiro; cheias e em jogo no fim
  mesas.sort((a, b) =>
    (a.full - b.full) || (a.playing - b.playing) || (b.humans - a.humans) || a.code.localeCompare(b.code));

  const online = [];
  for (const c of sockets) {
    if (c.alive) online.push({ name: c.name, at: c.room || null });
  }
  online.sort((a, b) => (a.at ? 1 : 0) - (b.at ? 1 : 0) || a.name.localeCompare(b.name, 'pt-BR'));

  return { t: 'hall', mesas, online, total: online.length };
}

// Uma entrada na mesa dispara várias mudanças seguidas (assento, anfitrião,
// contagem). O debounce junta tudo num envio só.
let hallTimer = null;
function pushHall() {
  if (hallTimer) return;
  hallTimer = setTimeout(() => {
    hallTimer = null;
    let payload = null;
    for (const c of sockets) {
      if (!c.browsing || !c.alive) continue;
      if (!payload) payload = hallPayload();
      c.send(payload);
    }
  }, 80);
}

/* ============================================================
   4. Roteamento de mensagens
   ============================================================ */
function onMessage(conn, m) {
  if (!m || typeof m.t !== 'string') return;
  const clean = s => String(s == null ? '' : s).replace(/[<>]/g, '').trim().slice(0, 14);

  // O token vem do localStorage do navegador e é a identidade do jogador:
  // é ele que devolve a mesma cadeira depois de uma queda de conexão.
  const adotaToken = () => {
    const t = String(m.token || '');
    if (/^[a-f0-9]{16,40}$/.test(t)) conn.id = 'u' + t;
  };

  if (m.t === 'create') {
    adotaToken();
    conn.name = clean(m.name) || 'Anfitrião';
    const room = new Room(newCode(), conn);
    rooms.set(room.code, room);
    room.addHuman(conn);
    log(`mesa ${room.code} criada por ${conn.name}`);
    return;
  }

  // saguão: assina a lista de mesas e de quem está online
  if (m.t === 'browse') {
    conn.name = clean(m.name) || conn.name;
    conn.browsing = true;
    conn.send(hallPayload());
    pushHall();               // o nome dele entra na lista dos outros
    return;
  }
  if (m.t === 'unbrowse') { conn.browsing = false; pushHall(); return; }

  if (m.t === 'join') {
    const code = String(m.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return conn.send({ t: 'error', msg: 'Não achamos essa mesa. Confira o código.' });
    adotaToken();
    // quem já tem cadeira lá dentro está voltando: a mesa cheia não o barra
    const voltando = !!room.game.byId(conn.id);
    if (!voltando && room.game.players.length >= MAX_SEATS) {
      return conn.send({ t: 'error', msg: 'A mesa está cheia (8 lugares).' });
    }
    conn.name = clean(m.name) || 'Jogador';
    room.addHuman(conn);
    log(`${conn.name} entrou na mesa ${code}`);
    return;
  }

  const room = rooms.get(conn.room);
  if (!room) return;

  if (m.t === 'addBot') { if (conn.id === room.hostId) room.addBot(); return; }
  if (m.t === 'removeBot') {
    if (conn.id === room.hostId && !room.playing) {
      const p = room.game.byId(m.id);
      if (p && p.isBot) { room.game.removePlayer(m.id); room.broadcastLobby(); }
    }
    return;
  }
  if (m.t === 'start') {
    if (conn.id !== room.hostId) return;
    if (room.game.players.length < 2) return conn.send({ t: 'error', msg: 'Precisa de pelo menos 2 jogadores na mesa.' });
    room.start();
    log(`mesa ${room.code} começou com ${room.game.players.length} jogadores`);
    return;
  }
  if (m.t === 'act') {
    const r = room.ctrl.playerAct(conn.id, m.action, m.amount);
    if (!r.ok) conn.send({ t: 'error', msg: r.error });
    return;
  }
  if (m.t === 'chat') {
    const text = String(m.text == null ? '' : m.text)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')   // sem controle nem quebra de linha
      .replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!text) return;
    const agora = Date.now();
    if (agora - conn.lastChat < 700) return;    // anti-flood
    conn.lastChat = agora;
    room.say(conn, text);
    return;
  }
  if (m.t === 'leave') { leave(conn); return; }
}

// quem caiu some da lista de online, mesmo que não estivesse em mesa nenhuma
function onClose(conn) { leave(conn); pushHall(); }

function leave(conn) {
  const room = rooms.get(conn.room);
  conn.room = null;
  if (!room) return;
  // Se este conn já foi trocado por uma reconexão com o mesmo token, o socket
  // velho fechando não pode derrubar a cadeira que a conexão nova ocupou.
  if (room.conns.get(conn.id) !== conn) return;
  room.removePlayer(conn.id);
  log(`${conn.name} saiu da mesa ${room.code}`);
  if (room.conns.size === 0) room.destroy();
  else if (conn.id === room.hostId) {
    // passa o comando para quem ficou
    room.hostId = room.conns.keys().next().value;
    room.broadcastLobby();
  }
}

/* ============================================================
   5. Inicialização
   ============================================================ */
// Adaptadores virtuais (WSL, Docker, VPN…) têm IP, mas ninguém no Wi-Fi
// consegue abrir esse endereço. Ficam por último na lista.
const VIRTUAL_IFACE = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|tailscale|zerotier|tap-|utun|loopback/i;

function lanAddresses() {
  const real = [], virtual = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const net of ifaces[name] || []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      (VIRTUAL_IFACE.test(name) ? virtual : real).push(net.address);
    }
  }
  // 192.168.x e 10.x são as faixas de roteador doméstico: vêm primeiro
  const rank = ip => ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2;
  real.sort((a, b) => rank(a) - rank(b));
  return real.concat(virtual);
}
/* Endereço que o convidado deve abrir. Hospedado, é o domínio público;
   em casa, o IP da rede local — o Host ali seria "localhost", inútil pro celular. */
function publicUrl(conn) {
  if (EXTERNAL_URL) return EXTERNAL_URL;
  const host = conn && conn.host;
  if (conn && conn.proto && host) return conn.proto + '://' + host;   // atrás de proxy
  const ips = lanAddresses();
  if (ips.length) return `http://${ips[0]}:${PORT}`;
  return host ? 'http://' + host : `http://localhost:${PORT}`;
}
const log = (...a) => console.log('  ·', ...a);

server.listen(PORT, '0.0.0.0', () => {
  const ips = lanAddresses();
  const line = '─'.repeat(46);
  console.log('\n♠ ♥ ♦ ♣  CARTEADO  — servidor no ar');
  console.log(line);
  if (EXTERNAL_URL) {
    console.log('  Hospedado em:      ' + EXTERNAL_URL);
    console.log('  Porta interna:     ' + PORT);
    console.log('\n  Mande esse endereço para quem for jogar —');
    console.log('  não precisa estar na mesma rede.');
    console.log(line);
    return;
  }
  console.log('  Neste computador:  http://localhost:' + PORT);
  if (ips.length) {
    console.log('  Na rede local:');
    ips.forEach(ip => console.log('                     http://' + ip + ':' + PORT));
    console.log('\n  Quem for jogar abre esse endereço no navegador');
    console.log('  do celular ou do notebook, na mesma rede/Wi-Fi.');
  } else {
    console.log('  Nenhuma rede local encontrada — só dá para jogar');
    console.log('  neste computador mesmo.');
  }
  console.log(line);
  console.log('  Ctrl+C encerra o servidor.\n');
});

process.on('SIGINT', () => {
  console.log('\nEncerrando…');
  for (const r of rooms.values()) r.destroy();
  for (const c of sockets) c.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 600);
});
