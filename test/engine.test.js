'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Game, AI, buildDeck, judge } = require('../public/engine.js');

const CALL = { act: 'call' }, FOLD = { act: 'fold' }, raise = (by) => ({ act: 'raise', by });

/** hands：每人三張起手牌，rest：之後 HIT 的牌。P0 先行。answers 依序回覆 bet/move。 */
function play(hands, rest, limit, answers, opt = {}) {
  const game = new Game({
    players: hands.map((_, i) => ({ name: 'P' + i, chips: opt.chips?.[i] })),
    stack: { limit, deck: [...hands.flat(), ...rest, 1, 1, 1, 1] }, anteEvery: opt.anteEvery,
  });
  game.lead = 0;
  if (opt.round) game.round = opt.round;
  const asked = [];
  const it = game.playRound();
  let r = it.next(), end;
  while (!r.done) {
    const v = r.value;
    let reply;
    if (v.type === 'show') reply = 0;
    else if (v.type === 'roundEnd') end = v;
    else if (v.type !== 'event') {
      asked.push(v.type + v.player.index);
      assert.ok(answers.length, '多問了：' + asked);
      reply = answers.shift();
    }
    r = it.next(reply);
  }
  assert.equal(answers.length, 0, '有答案沒用到');
  return { game, end, asked, chips: game.players.map((p) => p.chips) };
}

test('牌組 35 張：1 七張遞減到 7 一張，另有七張 −1', () => {
  const d = buildDeck();
  assert.equal(d.length, 35);
  assert.equal(d.filter((v) => v === -1).length, 7);
  for (let v = 1; v <= 7; v++) assert.equal(d.filter((x) => x === v).length, 8 - v);
});

test('判定：最接近上限 → 張數多 → 平分；全爆也平分', () => {
  assert.deepEqual(judge([[5, 4], [5, 3], [6, 5]], 10), [0]);
  assert.deepEqual(judge([[5, 4], [5, 3, 1]], 10), [1]);
  assert.deepEqual(judge([[5, 4], [6, 3]], 10), [0, 1]);
  assert.deepEqual(judge([[7, 4], [6, 5]], 10), [0, 1]);
});

test('完整一輪：下注、HIT、再下注、攤牌', () => {
  const { chips, asked } = play([[1, 2, 3], [2, 2, 3]], [4], 10,
    [raise(2), CALL, 'hit', 'stay', 'stay', CALL, raise(3), CALL]);
  assert.deepEqual(chips, [36, 24]); // 底注 1 + 2 + 3
  assert.deepEqual(asked, ['bet0', 'bet1', 'move0', 'move1', 'move0', 'bet0', 'bet1', 'bet0']);
});

test('其他人全棄牌：立即拿走底池，不攤牌', () => {
  const { chips, end } = play([[1, 1, 1], [5, 5, 1], [2, 2, 2]], [], 12, [raise(4), FOLD, FOLD]);
  assert.deepEqual(chips, [32, 29, 29]);
  assert.equal(end.showdown, false);
});

test('下注上限為籌碼最少的玩家（含底注），到頂後第二輪略過', () => {
  const { chips, asked } = play([[1, 1, 1], [5, 1, 1]], [], 12,
    [raise(99), CALL, 'stay', 'stay'], { chips: [30, 5] });
  assert.deepEqual(chips, [25, 10]);
  assert.deepEqual(asked, ['bet0', 'bet1', 'move0', 'move1']);
});

test('輸光出局；底注大於最少籌碼時以該籌碼為限', () => {
  const { game, chips } = play([[5, 1, 1], [1, 1, 1]], [], 12, ['stay', 'stay'], { chips: [57, 3], round: 41 });
  assert.deepEqual(chips, [60, 0]);
  assert.equal(game.winner().index, 0);
});

test('平分有餘數時，由先行者先拿', () => {
  const { chips } = play([[2, 2, 2], [2, 2, 2], [1, 1, 1]], [], 12,
    [CALL, CALL, CALL, 'stay', 'stay', 'stay', CALL, CALL, CALL]);
  assert.deepEqual(chips, [31, 30, 29]);
});

test('底注每十輪加 1', () => {
  const g = new Game({ players: [{ name: 'a' }, { name: 'b' }] });
  const at = (r) => { g.round = r; return g.ante; };
  assert.deepEqual([1, 10, 11, 20, 21].map(at), [1, 1, 2, 2, 3]);
});

test('電腦看不到別人的底牌：改變底牌位置不影響未知牌', () => {
  const { game } = play([[1, 2, 3], [4, 5, 6]], [], 12, ['stay', 'stay', CALL, CALL].flatMap((x, i) => i === 0 ? [CALL, CALL, x] : [x]));
  assert.equal(game.unseen(game.players[0]).length, 35 - 3 - 1);
  assert.ok(game.unseen(game.players[0]).includes(6));
});

test('模擬 60 場：籌碼守恆且必定分出勝負', () => {
  let rounds = 0;
  for (let s = 1; s <= 60; s++) {
    let x = s * 7919;
    const rng = () => ((x = (x * 48271) % 2147483647) / 2147483647);
    const n = 2 + (s % 4);
    let g = new Game({ players: Array.from({ length: n }, (_, i) => ({ name: 'P' + i, cpu: true })), rng });
    while (!g.winner()) {
      const it = g.playRound();
      let r = it.next();
      while (!r.done) {
        const v = r.value;
        if (v.type !== 'roundEnd') assert.equal(g.players.reduce((t, p) => t + p.chips + p.in, 0), n * 30);
        assert.ok(g.players.every((p) => p.chips >= 0));
        r = it.next(v.type === 'event' || v.type === 'roundEnd' ? undefined : AI.answer(g, v));
      }
      assert.equal(g.players.reduce((t, p) => t + p.chips, 0), n * 30);
      assert.ok(g.round < 500);
      g = Game.fromJSON(JSON.parse(JSON.stringify(g)), rng);
    }
    rounds += g.round - 1;
  }
  console.log('平均每場輪數', (rounds / 60).toFixed(1));
});
