import test from 'node:test';
import assert from 'node:assert';
import { Table, TURN_MS, NEXT_MS } from '../worker/table.mjs';

const seeded = (s) => { let x = s * 7919; return () => ((x = (x * 48271) % 2147483647) / 2147483647); };

function room(humans, cpus, seed = 1) {
  let clock = 1000;
  const opt = { now: () => clock, rng: seeded(seed) };
  const t = new Table(Table.create('TEST').s, opt);
  const ids = Array.from({ length: humans }, (_, i) => t.join('P' + i).seat.id);
  t.connected = new Set(ids);
  for (let i = 0; i < cpus; i++) t.handle(ids[0], { t: 'addCpu' });
  return { t, ids, opt, pass: (ms) => { clock += ms; } };
}
const reply = (ask, r = () => 0.5) => ask.type === 'show' ? Math.floor(r() * 3) : ask.type === 'move' ? (r() < 0.4 ? 'hit' : 'stay')
  : r() < 0.15 && ask.maxRaise ? { act: 'raise', by: 1 + Math.floor(r() * ask.maxRaise) } : { act: r() < 0.1 && ask.call ? 'fold' : 'call' };
const waitingIds = (t) => t.waiting().map((i) => t.s.seats[i].id);

test('大廳：房主才能加電腦、開始；滿座與開局後不可加入', () => {
  const { t, ids } = room(2, 0);
  t.handle(ids[1], { t: 'addCpu' });
  assert.equal(t.s.seats.length, 2);
  for (let i = 0; i < 9; i++) t.handle(ids[0], { t: 'addCpu' });
  assert.equal(t.s.seats.length, 5);
  assert.equal(t.join('X').error, 'full');
  t.handle(ids[1], { t: 'start' });
  assert.equal(t.s.status, 'lobby');
  t.handle(ids[0], { t: 'start' });
  assert.equal(t.s.status, 'playing');
  assert.equal(t.join('X').error, 'started');
});

test('送出的資料不含別人的底牌、密鑰與牌堆', () => {
  const { t, ids } = room(3, 1, 5);
  t.handle(ids[0], { t: 'start' });
  const r = seeded(9);
  for (let n = 0; n < 400 && t.s.status === 'playing'; n++) {
    const steps = t.takeSteps();
    ids.forEach((id, me) => {
      const m = t.message(id, steps);
      const text = JSON.stringify(m);
      assert.ok(!/token|deck|stack|answers|picks/.test(text));
      for (const v of [m.view, ...m.steps.map((s) => s.view)]) {
        for (const p of v.players) {
          if (p.index === me) continue;
          p.cards.forEach((c, i) => { if (i < 3 && i !== p.shown && !(v.reveal && !p.folded)) assert.equal(c, null); });
        }
      }
      if (m.end) for (const x of m.end.results) if (x.folded || !m.end.showdown) assert.ok(x.cards === null && x.sum === null);
    });
    if (t.pending.type === 'next') ids.forEach((id) => t.handle(id, { t: 'ready' }));
    else { const [id] = waitingIds(t); const ask = t.askFor(id); t.handle(id, { t: 'play', id: ask.id, reply: reply(ask, r) }); }
  }
});

test('亮牌可同時選，不必按次序', () => {
  const { t, ids } = room(3, 0);
  t.handle(ids[0], { t: 'start' });
  assert.equal(t.waiting().length, 3);
  for (const id of [...ids].reverse()) t.handle(id, { t: 'play', id: t.askFor(id).id, reply: 2 });
  assert.equal(t.pending.type, 'bet');
  assert.ok(t.game.players.every((p) => p.shown === 2));
});

test('非輪到者、過期與不合法的動作會被忽略', () => {
  const { t, ids } = room(2, 0);
  t.handle(ids[0], { t: 'start' });
  ids.forEach((id) => t.handle(id, { t: 'play', id: t.askFor(id).id, reply: 0 }));
  const [turn] = waitingIds(t), other = ids.find((x) => x !== turn), ask = t.askFor(turn);
  const before = t.s.answers.length;
  t.handle(other, { t: 'play', id: ask.id, reply: { act: 'call' } });
  t.handle(turn, { t: 'play', id: 'old', reply: { act: 'call' } });
  for (const by of [0, -5, 1.5, 999, '3', null]) t.handle(turn, { t: 'play', id: ask.id, reply: { act: 'raise', by } });
  for (const bad of [null, 'call', {}, { act: 'win' }]) t.handle(turn, { t: 'play', id: ask.id, reply: bad });
  assert.equal(t.s.answers.length, before);
});

test('超時自動過牌並標為暫離；一動作即恢復', () => {
  const { t, ids, pass } = room(2, 0);
  t.handle(ids[0], { t: 'start' });
  ids.forEach((id) => t.handle(id, { t: 'play', id: t.askFor(id).id, reply: 0 }));
  t.takeSteps();
  const [slow] = waitingIds(t);
  t.tick();
  assert.deepEqual(waitingIds(t), [slow]);
  pass(TURN_MS + 60_000);
  t.tick();
  assert.equal(t.seat(slow).away, true);
  assert.notDeepEqual(waitingIds(t), [slow]);
  t.handle(slow, { t: 'back' });
  assert.equal(t.seat(slow).away, false);
});

test('中途離開由電腦代打，牌局繼續；結算後自動下一輪', () => {
  const { t, ids, pass } = room(2, 0, 3);
  t.handle(ids[0], { t: 'start' });
  t.handle(ids[1], { t: 'leave' });
  t.connected.delete(ids[1]);
  assert.equal(t.s.seats[1].cpu, true);
  for (let n = 0; n < 50 && t.pending.type !== 'next'; n++) { const a = t.askFor(ids[0]); t.handle(ids[0], { t: 'play', id: a.id, reply: a.type === 'show' ? 0 : a.type === 'move' ? 'stay' : { act: 'call' } }); }
  const round = t.game.round;
  t.takeSteps();
  pass(NEXT_MS + 60_000);
  t.tick();
  assert.equal(t.game.round, round + 1);
});

test('隨時存檔重啟，狀態完全一致；整場打完籌碼守恆', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const h = 1 + (seed % 4);
    let { t, ids, opt } = room(h, 5 - h, seed);
    const r = seeded(seed + 50);
    t.handle(ids[0], { t: 'start' });
    let n = 0;
    while (t.s.status === 'playing' && n++ < 5000) {
      const again = new Table(JSON.parse(JSON.stringify(t)), opt);
      again.connected = t.connected;
      t.takeSteps();
      for (const id of ids) assert.deepEqual({ ...again.message(id), ms: 0 }, { ...t.message(id), ms: 0 });
      t = again;
      if (t.pending.type === 'next') ids.forEach((id) => t.handle(id, { t: 'ready' }));
      else { const [id] = waitingIds(t); const ask = t.askFor(id); t.handle(id, { t: 'play', id: ask.id, reply: reply(ask, r) }); }
    }
    assert.equal(t.s.status, 'over');
    assert.equal(t.game.players.reduce((s, p) => s + p.chips, 0), 150);
    t.handle(ids[0], { t: 'lobby' });
    assert.equal(t.s.status, 'lobby');
  }
});
