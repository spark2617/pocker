# ♠ Carteado — Texas Hold'em

Pôquer No Limit em HTML, CSS e JavaScript. Dois modos: contra a IA (só abrir o
arquivo) ou multiplayer na rede local (um comando).

---

## Como jogar contra a IA

Abra `public/index.html` no navegador. Não precisa de servidor nem internet.

## Como jogar com outras pessoas na mesma rede

No computador que vai hospedar a mesa, dentro da pasta do projeto:

```bash
node server.js
```

O terminal mostra algo assim:

```
  Neste computador:  http://localhost:8080
  Na rede local:
                     http://192.168.0.15:8080
```

Quem for jogar abre esse endereço da **rede local** no navegador do celular ou
do notebook — todo mundo precisa estar no mesmo Wi-Fi. Não precisa instalar nada
em nenhum dispositivo: só o navegador.

1. O anfitrião clica em **Criar uma mesa** e recebe um código de 4 letras.
2. Os outros clicam em **Entrar com código** e digitam.
3. O anfitrião pode completar as cadeiras vazias com bots e clicar em **Começar**.

Para trocar a porta: `node server.js 3000`.
Para testar rápido, sem esperar os bots pensarem: `CARTEADO_FAST=1 node server.js`.

### Se alguém não conseguir entrar

Quase sempre é o firewall do computador que hospeda bloqueando a porta 8080.
No Windows, autorize o Node.js quando aparecer o aviso de rede. Verifique também
se os dispositivos estão na mesma rede — em muitos roteadores a rede "convidados"
fica isolada do resto.

---

## Requisitos

Só Node.js 14 ou mais novo, e apenas para o modo em rede. **Nenhuma dependência**
— não existe `npm install`. O WebSocket foi implementado do zero em cima do
módulo `http` do Node.

---

## Arquivos

| Arquivo | O que faz |
|---|---|
| `public/engine.js` | Motor do jogo: baralho, avaliador de mãos, regras, side pots e IA |
| `public/app.js` | Interface: renderização da mesa, controles, som, cliente de rede |
| `public/style.css` | Identidade visual e layout responsivo |
| `public/index.html` | Estrutura das telas |
| `server.js` | Servidor de arquivos + WebSocket + salas |
| `test.js` | Testes do motor (avaliador + milhares de mãos simuladas) |
| `test-net.js` | Teste de integração da rede com clientes reais |

O `engine.js` roda igual no navegador e no servidor — o mesmo código decide as
regras nos dois modos, então não há risco de as versões divergirem.

---

## A IA

Cada bot calcula a **equity real** da própria mão por simulação de Monte Carlo:
sorteia centenas de cenários possíveis (cartas dos adversários + cartas que
ainda vão abrir) e conta em quantos ele ganharia. Isso leva cerca de 1 ms.

Com a equity em mãos, ele compara com as **pot odds** — o preço que está pagando
pelo tamanho do pote — e decide. Em cima disso vêm três correções que fazem a
diferença entre um bot que joga e um bot que parece gente:

- **Desconto por agressão.** Quem aposta tem mão mais forte que uma carta
  aleatória. O bot reduz a própria equity quando está pagando, e reduz mais
  quando a aposta é grande.
- **Imposto de guerra.** Cada re-aumento já feito na rodada exige uma mão bem
  mais forte para re-aumentar de novo. Sem isso os bots entravam em guerras de
  aumento infinitas e quebravam a mesa em 3 mãos.
- **Teto de comprometimento.** Quanto da pilha aquela mão justifica arriscar.
  Um bot não vai de all-in com 60% de equity.

São 8 personalidades com parâmetros próprios de agressão, blefe e seletividade:

| | Estilo |
|---|---|
| 🗿 Rocha | Tight-passivo. Só entra com mão feita. |
| 🐆 Fera | Loose-agressivo. Pressiona o tempo todo. |
| 🎯 Bia | Equilibrada. Joga por pot odds. |
| 🍺 Zeca | Calling station. Paga quase tudo. |
| 🦊 Nina | Blefa em spots bons. Perigosa no river. |
| 🦈 Tubarão | Seletivo e agressivo. O mais duro da mesa. |
| 🎲 Pipoca | Maníaco. All-in é opção sempre. |
| 🧶 Dona Lu | Paciente. Arma armadilha com mão forte. |

Também fazem slow play com mão muito forte, armadilha (check com nuts) e blefe
ocasional — com frequência ajustada por personalidade e pelo número de
adversários na mão.

---

## Regras implementadas

Texas Hold'em No Limit completo:

- Blinds com botão rotativo, incluindo a regra especial de heads-up (o botão
  paga o small blind e age primeiro no pré-flop, por último depois).
- Aumento mínimo correto, e all-in abaixo do mínimo **não reabre** a rodada de
  apostas para quem já agiu.
- **Side pots** em camadas quando há all-ins de tamanhos diferentes, com a ficha
  ímpar indo para o primeiro jogador depois do botão.
- Opção do big blind no pré-flop.
- Showdown com desempate por kicker, e pote dividido em caso de empate.

---

## Atalhos de teclado

| Tecla | Ação |
|---|---|
| `F` | Desistir (ou passar, se não houver aposta) |
| `C` | Pagar / Mesa |
| `R` | Abrir o painel de aumento |
| `Enter` | Confirmar o aumento |
| `Esc` | Cancelar o aumento |

---

## Testes

```bash
node test.js                       # motor: avaliador + milhares de mãos
CARTEADO_FAST=1 node server.js 8150 &
node test-net.js 8150              # rede: dois clientes reais contra o servidor
```

O `test.js` valida o avaliador contra 11 mãos conhecidas (do royal flush à carta
alta), a ordenação relativa entre categorias e o desempate por kicker. Depois
simula centenas de mãos com 2, 3, 4, 6 e 8 jogadores, e mais 500 mãos com pilhas
curtas para forçar side pots. Em toda mão ele confere que a soma das fichas na
mesa continua exatamente igual ao total inicial — se o motor criasse ou sumisse
com uma ficha em qualquer caminho, o teste acusa.

O `test-net.js` sobe dois clientes WebSocket de verdade e verifica, entre outras
coisas, que **cada jogador só recebe as próprias cartas** do servidor, que só o
anfitrião controla os bots, e que a mesa continua rodando quando alguém cai no
meio da mão.

---

## Detalhes que talvez interessem

**As cartas dos outros não estão no navegador.** No modo em rede o servidor monta
um estado diferente para cada pessoa e omite as cartas alheias. Não adianta abrir
o DevTools: a informação nunca chega.

**Quem cai não trava a mesa.** Se alguém fecha o navegador no meio da mão, o
servidor age por essa pessoa na hora (passa ou desiste) e libera a cadeira no fim
da mão. Se o anfitrião sai, o comando passa para quem ficou.

**Cronômetro de 35 segundos** por jogada no modo em rede, com barra no topo da
barra de ações. Estourou, o servidor passa ou desiste automaticamente.

**O pote é uma pilha de fichas de verdade** que cresce junto com ele. A altura da
pilha e a cor das fichas mudam com o valor — é a leitura mais rápida do estado da
mesa, mais rápida que ler o número.

---

## Limites conhecidos

- As fichas de cada mesa somem quando o servidor é encerrado. Não há banco de
  dados nem placar entre sessões.
- Os blinds não sobem com o tempo: é cash game, não torneio.
- Máximo de 8 lugares por mesa.
- As fontes vêm do Google Fonts. Sem internet o jogo funciona igual, só usa as
  fontes do sistema.
