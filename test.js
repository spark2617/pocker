const P = require('./public/engine.js');

/* ---- 1. Avaliador: casos conhecidos ---- */
const C = (r, s) => (('23456789TJQKA'.indexOf(r)) * 4 + 'shdc'.indexOf(s));
function ev(str) { return P.evaluate(str.split(' ').map(x => C(x[0], x[1]))); }
const cases = [
  ['As Ks Qs Js Ts 2h 3d', 'Royal flush'],
  ['9s 8s 7s 6s 5s Ah Kd', 'Straight flush'],
  ['As Ah Ad Ac Ks 2h 3d', 'Quadra'],
  ['As Ah Ad Ks Kh 2c 3d', 'Full house'],
  ['As Qs 9s 5s 3s Kh 2d', 'Flush'],
  ['9s 8h 7d 6c 5s Ah Kd', 'Sequência'],
  ['As 2h 3d 4c 5s Kh Qd', 'Sequência'],
  ['As Ah Ad Ks Qh 2c 3d', 'Trinca'],
  ['As Ah Ks Kh Qd 2c 3d', 'Dois pares'],
  ['As Ah Ks Qh Jd 2c 3d', 'Um par'],
  ['As Kh Qd Jc 9s 3h 2d', 'Carta alta']
];
let ok = true;
for (const [h, want] of cases) {
  const got = P.handLabel(ev(h));
  if (got !== want) { console.log('FALHA avaliador:', h, '=>', got, 'esperado', want); ok = false; }
}
console.log('Avaliador:', ok ? 'OK (11 casos)' : 'ERRO');

// ordenação relativa
const order = ['As Kh Qd Jc 9s 3h 2d', 'As Ah Ks Qh Jd 2c 3d', 'As Ah Ks Kh Qd 2c 3d',
  'As Ah Ad Ks Qh 2c 3d', '9s 8h 7d 6c 5s Ah Kd', 'As Qs 9s 5s 3s Kh 2d',
  'As Ah Ad Ks Kh 2c 3d', 'As Ah Ad Ac Ks 2h 3d', '9s 8s 7s 6s 5s Ah Kd'];
for (let i = 1; i < order.length; i++) {
  if (!(ev(order[i]) > ev(order[i - 1]))) { console.log('FALHA ordem em', i); ok = false; }
}
// desempate por kicker
if (!(ev('As Ah Ks Qh Jd 2c 3d') > ev('As Ah Ks Qh Td 2c 3d'))) { console.log('FALHA kicker'); ok = false; }
console.log('Ordenação/kicker:', ok ? 'OK' : 'ERRO');

/* ---- 2. Simulação de mãos completas ---- */
function simulate(nPlayers, hands, startChips) {
  const g = new P.Game({ smallBlind: 25, bigBlind: 50, startChips });
  for (let i = 0; i < nPlayers; i++) {
    g.addPlayer({ id: 'p' + i, name: 'Bot' + i, isBot: true, chips: startChips, persona: P.PERSONAS[i % P.PERSONAS.length] });
  }
  const total = () => g.players.reduce((s, p) => s + p.chips, 0) + g.potTotal();
  const expected = nPlayers * startChips;
  let played = 0, guard = 0;

  while (played < hands && guard < hands * 4000) {
    if (!g.startHand()) break;
    played++;
    let steps = 0;
    while (g.phase !== 'ended' && steps++ < 800) {
      guard++;
      if (g.phase === 'street_end') { g.advance(); continue; }
      if (g.phase === 'betting') {
        const p = g.players[g.actorIdx];
        const d = P.botDecision(g, p);
        const r = g.act(p.id, d.action, d.amount);
        if (!r.ok) { console.log('AÇÃO INVÁLIDA:', d, r.error, 'street', g.street); return false; }
        continue;
      }
      break;
    }
    if (g.phase !== 'ended') { console.log('MÃO TRAVOU na fase', g.phase, 'street', g.street); return false; }
    if (total() !== expected) { console.log('FICHAS NÃO CONFEREM:', total(), '!=', expected, 'na mão', played); return false; }
    if (g.players.some(p => p.chips < 0)) { console.log('FICHAS NEGATIVAS'); return false; }
  }
  return { played, chips: g.players.map(p => p.chips) };
}

let simOk = true;
for (const n of [2, 3, 4, 6, 8]) {
  const r = simulate(n, 400, 2000);
  if (!r) { simOk = false; console.log(`Simulação ${n} jogadores: ERRO`); break; }
  console.log(`Simulação ${n} jogadores: ${r.played} mãos OK · pilhas finais [${r.chips.join(', ')}]`);
}

/* ---- 3. Stacks curtas => muitos all-ins e side pots ---- */
const short = simulate(6, 500, 300);
console.log('Stacks curtas (side pots):', short ? `${short.played} mãos OK` : 'ERRO');
if (!short) simOk = false;

/* ---- 4. Desempenho da IA ---- */
const t0 = Date.now();
const g2 = new P.Game({});
for (let i = 0; i < 6; i++) g2.addPlayer({ id: 'x' + i, name: 'B' + i, isBot: true, persona: P.PERSONAS[i] });
g2.startHand();
for (let i = 0; i < 30; i++) P.botDecision(g2, g2.players[g2.actorIdx]);
console.log('Tempo médio de decisão da IA:', ((Date.now() - t0) / 30).toFixed(1), 'ms');

console.log('\nRESULTADO:', ok && simOk ? '✅ tudo passou' : '❌ há falhas');
