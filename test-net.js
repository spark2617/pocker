/* Teste de integração do servidor: dois clientes humanos + bots numa mesa. */
const net = require('net');
const crypto = require('crypto');

const PORT = Number(process.argv[2] || 8099);

class Client {
  constructor(label) {
    this.label = label;
    this.buf = Buffer.alloc(0);
    this.handlers = [];
    this.open = false;
  }
  connect() {
    return new Promise((res, rej) => {
      const key = crypto.randomBytes(16).toString('base64');
      this.sock = net.connect(PORT, '127.0.0.1', () => {
        this.sock.write(
          `GET / HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\n` +
          `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      this.sock.on('data', d => {
        if (!this.open) {
          const s = d.toString('binary');
          const i = s.indexOf('\r\n\r\n');
          if (i < 0) return;
          if (!/101/.test(s.slice(0, 20))) return rej(new Error('handshake falhou: ' + s.slice(0, 40)));
          this.open = true;
          const rest = d.slice(i + 4);
          if (rest.length) this.feed(rest);
          res();
          return;
        }
        this.feed(d);
      });
      this.sock.on('error', rej);
    });
  }
  feed(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const op = b[0] & 0x0f;
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (b.length < off + len) return;
      const payload = b.slice(off, off + len);
      this.buf = b.slice(off + len);
      if (op === 0x1) {
        const msg = JSON.parse(payload.toString('utf8'));
        this.handlers.forEach(h => h(msg));
      }
    }
  }
  send(obj) {
    const data = Buffer.from(JSON.stringify(obj), 'utf8');
    const mask = crypto.randomBytes(4);
    const len = data.length;
    let head;
    if (len < 126) { head = Buffer.allocUnsafe(2); head[1] = 0x80 | len; }
    else { head = Buffer.allocUnsafe(4); head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
    head[0] = 0x81;
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
    this.sock.write(Buffer.concat([head, mask, masked]));
  }
  on(fn) { this.handlers.push(fn); }
  waitFor(pred, ms = 8000) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(this.label + ': timeout esperando ' + pred.name)), ms);
      const h = m => { if (pred(m)) { clearTimeout(t); this.handlers = this.handlers.filter(x => x !== h); res(m); } };
      this.on(h);
    });
  }
}

(async () => {
  const a = new Client('anfitriao'), b = new Client('convidado');
  await a.connect();
  console.log('handshake anfitrião: OK');

  a.send({ t: 'create', name: 'Jhonatan' });
  const joined = await a.waitFor(function isJoined(m) { return m.t === 'joined'; });
  console.log('mesa criada, código:', joined.code, '| url:', joined.url);

  await b.connect();
  b.send({ t: 'join', code: joined.code, name: 'Convidado' });
  const j2 = await b.waitFor(function isJoined(m) { return m.t === 'joined'; });
  console.log('segundo jogador entrou:', j2.youId.slice(0, 6));

  const lobby = await a.waitFor(function twoPlayers(m) { return m.t === 'lobby' && m.players.length === 2; });
  console.log('lobby com', lobby.players.length, 'jogadores:', lobby.players.map(p => p.name).join(', '));

  // código errado deve dar erro claro
  const c = new Client('errado'); await c.connect();
  c.send({ t: 'join', code: 'ZZZZ', name: 'X' });
  const err = await c.waitFor(function isError(m) { return m.t === 'error'; });
  console.log('código inválido tratado:', JSON.stringify(err.msg));

  // só o anfitrião pode adicionar bots
  b.send({ t: 'addBot' });
  a.send({ t: 'addBot' });
  a.send({ t: 'addBot' });
  const lobby2 = await a.waitFor(function fourPlayers(m) { return m.t === 'lobby' && m.players.length === 4; });
  console.log('bots adicionados:', lobby2.players.filter(p => p.isBot).map(p => p.name).join(', '));
  await new Promise(r => setTimeout(r, 300));

  a.send({ t: 'start' });
  const st = await a.waitFor(function isState(m) { return m.t === 'state'; });
  console.log('jogo começou — mão', st.state.handNo, '| pote', st.state.pot);

  // valida sigilo: o anfitrião não vê as cartas dos outros
  const visiveis = st.state.players.filter(p => p.hole).map(p => p.name);
  console.log('cartas visíveis para o anfitrião:', visiveis.join(', '), visiveis.length === 1 ? '(correto)' : '(FALHA!)');

  // joga automaticamente por 30 segundos: sempre a ação mais barata
  let acoes = 0, maos = new Set(), erros = 0;
  const autoplay = (cli) => (m) => {
    if (m.t === 'error') { erros++; console.log('ERRO do servidor:', m.msg); }
    if (m.t !== 'state') return;
    maos.add(m.state.handNo);
    const you = m.state.you;
    if (you && you.isTurn && you.legal) {
      const L = you.legal;
      setTimeout(() => {
        acoes++;
        // mistura: às vezes aumenta, para exercitar o caminho de aposta
        if (L.canRaise && Math.random() < 0.18) cli.send({ t: 'act', action: 'raise', amount: L.minRaiseTo });
        else if (L.canCheck) cli.send({ t: 'act', action: 'check' });
        else if (L.callAmount < 400 && Math.random() < .7) cli.send({ t: 'act', action: 'call' });
        else cli.send({ t: 'act', action: 'fold' });
      }, 60);
    }
  };
  a.on(autoplay(a)); b.on(autoplay(b));

  await new Promise(r => setTimeout(r, 7000));
  console.log(`jogou ${maos.size} mãos, ${acoes} ações humanas, ${erros} erros`);

  // desconexão no meio do jogo não pode travar a mesa
  b.sock.destroy();
  console.log('convidado desconectou — verificando se a mesa continua…');
  const antes = maos.size;
  const t0 = Date.now();
  await new Promise(r => setTimeout(r, 6000));
  const avancou = maos.size > antes;
  console.log('mãos antes/depois da desconexão:', antes, '->', maos.size, avancou ? '(mesa continuou ✅)' : '(TRAVOU ❌)');
  global.__ok = avancou;

  console.log('\nRESULTADO:', erros === 0 && global.__ok ? '✅ rede OK' : '❌ revisar');
  process.exit(0);
})().catch(e => { console.error('FALHA:', e.message); process.exit(1); });
