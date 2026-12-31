/* 一間房的全部邏輯，不依賴 Cloudflare，方便測試。
 * 引擎是 generator，無法直接存檔：改存「本輪起點＋牌序＋已作的決定」，醒來時重播。 */
import HitStay from '../public/engine.js';

const { Game, AI, buildDeck, shuffle, total, viewOf, packEvent, packEnd, stepMs } = HitStay;

export const MAX_SEATS = 5;
export const TURN_MS = 30_000;
export const GONE_MS = 12_000; // 斷線者的回合
export const NEXT_MS = 20_000; // 結算畫面
const CPU_NAMES = ['阿福', '小梅', '老陳', '美玲', '志明'];

export const secureRandom = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

export class Table {
  static create(code) {
    return new Table({ code, status: 'lobby', anteEvery: 10, seats: [], nextId: 1 });
  }

  constructor(state, { now = Date.now, rng = secureRandom } = {}) {
    this.s = state;
    this.now = now;
    this.rng = rng;
    this.connected = new Set(); // 目前連線中的座位 id，由外層更新
    this.steps = [];
    this.pending = null;
    this.end = null;
    if (state.status !== 'lobby') this.replay();
  }

  toJSON() { return this.s; }

  /* ---------- 座位 ---------- */
  seat(id) { return this.s.seats.find((x) => x.id === id); }
  byToken(token) { return typeof token === 'string' && token ? this.s.seats.find((x) => x.token === token) : undefined; }
  get host() { return (this.s.seats.find((x) => !x.cpu && this.connected.has(x.id)) || {}).id; }

  uniqueName(raw) {
    const base = [...String(raw ?? '').replace(/\s+/g, ' ').trim()].slice(0, 10).join('') || '玩家';
    let name = base;
    for (let i = 2; this.s.seats.some((x) => x.name === name); i++) name = base + i;
    return name;
  }

  join(name) {
    if (this.s.status !== 'lobby') return { error: 'started' };
    if (this.s.seats.length >= MAX_SEATS) return { error: 'full' };
    const seat = { id: this.s.nextId++, token: crypto.randomUUID(), name: this.uniqueName(name), cpu: false, away: false };
    this.s.seats.push(seat);
    return { seat };
  }

  leave(id) {
    const seat = this.seat(id);
    if (!seat || seat.cpu) return;
    if (this.s.status === 'lobby') {
      this.s.seats = this.s.seats.filter((x) => x !== seat);
    } else { // 牌局中離開：由電腦代打
      Object.assign(seat, { cpu: true, left: true, token: null, away: false });
      this.poke();
    }
  }

  /** 處理玩家訊息；不合法或過期的訊息直接忽略。 */
  handle(id, m) {
    const seat = this.seat(id);
    if (!seat || seat.cpu || !m || typeof m !== 'object') return;
    seat.away = false;
    const isHost = this.host === id;
    if (m.t === 'leave') return this.leave(id);
    if (this.s.status === 'lobby') {
      if (!isHost) return;
      if (m.t === 'addCpu' && this.s.seats.length < MAX_SEATS) {
        const name = CPU_NAMES.find((n) => !this.s.seats.some((x) => x.name === n)) || '電腦';
        this.s.seats.push({ id: this.s.nextId++, token: null, name: this.uniqueName(name), cpu: true, away: false });
      } else if (m.t === 'remove' && m.id !== id) {
        this.s.seats = this.s.seats.filter((x) => x.id !== m.id);
      } else if (m.t === 'ante' && [2, 10].includes(m.every)) {
        this.s.anteEvery = m.every;
      } else if (m.t === 'start' && this.s.seats.length >= 2) {
        this.start();
      }
      return;
    }
    if (this.s.status === 'over') {
      if (m.t === 'lobby' && isHost) this.toLobby();
      return;
    }
    if (m.t === 'ready' && this.pending.type === 'next') {
      if (!this.s.ready.includes(id)) this.s.ready.push(id);
      this.poke();
    } else if (m.t === 'play') {
      const ask = this.askFor(id);
      if (!ask || m.id !== ask.id) return;
      const reply = clean(ask, m.reply);
      if (reply === undefined) return;
      if (ask.type === 'show') {
        this.s.picks[this.s.seats.indexOf(seat)] = reply;
        this.poke();
      } else this.advance(reply);
    }
  }

  /* ---------- 牌局 ---------- */
  start() {
    const seats = this.s.seats.map(({ name, cpu }) => ({ name, cpu }));
    this.s.status = 'playing';
    this.s.game = JSON.parse(JSON.stringify(new Game({ players: seats, anteEvery: this.s.anteEvery, rng: this.rng })));
    this.deal();
  }

  toLobby() {
    this.s.seats = this.s.seats.filter((x) => !x.left);
    Object.assign(this.s, { status: 'lobby', game: null, stack: null, answers: null, picks: null, ready: null, deadline: null });
    this.pending = this.end = this.game = null;
  }

  deal() {
    Object.assign(this.s, {
      stack: { limit: 5 + Math.floor(this.rng() * 8), deck: shuffle(buildDeck(), this.rng) },
      answers: [], picks: {}, ready: [],
    });
    this.open();
    this.run(this.it.next());
  }

  open() {
    this.game = Game.fromJSON(this.s.game, this.rng);
    this.game.stack = this.s.stack;
    this.it = this.game.playRound();
    this.end = null;
    this.pending = null;
  }

  replay() {
    this.open();
    const answers = this.s.answers.slice();
    let r = this.it.next();
    while (r.value.type === 'event' || (r.value.type !== 'roundEnd' && answers.length)) {
      r = this.it.next(r.value.type === 'event' ? undefined : answers.shift());
    }
    this.hold(r.value);
  }

  /** 停在需要等人的地方。 */
  hold(v) {
    if (v.type === 'roundEnd') {
      this.end = packEnd(this.game, v);
      this.pending = { type: 'next' };
      if (this.end.champ !== null) this.s.status = 'over';
    } else this.pending = v;
  }

  advance(reply) {
    this.s.answers.push(reply);
    this.run(this.it.next(reply));
  }

  run(r) {
    for (;;) {
      const v = r.value;
      if (v.type === 'event') {
        this.record(packEvent(v));
        r = this.it.next();
        continue;
      }
      const reply = v.type === 'roundEnd' ? undefined : this.auto(v);
      if (reply === undefined) {
        this.hold(v);
        this.setDeadline();
        return;
      }
      this.s.answers.push(reply);
      r = this.it.next(reply);
    }
  }

  record(e) {
    this.steps.push({ e, views: this.s.seats.map((x, i) => (x.cpu ? null : viewOf(this.game, i))) });
  }

  /** 電腦、暫離者或已先選好的亮牌可立即回覆；其餘回傳 undefined 表示要等。 */
  auto(v) {
    const i = v.player.index;
    const seat = this.s.seats[i];
    if (v.type === 'show' && this.s.picks[i] !== undefined) return this.s.picks[i];
    if (seat.cpu) return AI.answer(this.game, v);
    if (seat.away) return this.fallback(v);
    return undefined;
  }

  /** 超時：能過牌就過牌，否則棄牌；不再拿牌。 */
  fallback(v) {
    if (v.type === 'show') return Math.floor(this.rng() * 3);
    if (v.type === 'move') return 'stay';
    return { act: v.call ? 'fold' : 'call' };
  }

  /** 狀態改變後，看看原本在等的事能否繼續。 */
  poke() {
    if (!this.pending || this.s.status !== 'playing') return;
    if (this.pending.type === 'next') {
      const need = this.s.seats.filter((x) => !x.cpu && !x.away && this.connected.has(x.id));
      if (need.length && need.every((x) => this.s.ready.includes(x.id))) this.nextRound();
      return;
    }
    const reply = this.auto(this.pending);
    if (reply !== undefined) this.advance(reply);
  }

  nextRound() {
    this.it.next();
    this.s.game = JSON.parse(JSON.stringify(this.game));
    this.deal();
  }

  /** 正在等誰（座位索引）。 */
  waiting() {
    if (!this.pending || this.s.status !== 'playing' || this.pending.type === 'next') return [];
    if (this.pending.type !== 'show') return [this.pending.player.index];
    return this.game.seated().map((p) => p.index)
      .filter((i) => !this.s.seats[i].cpu && !this.s.seats[i].away && this.s.picks[i] === undefined);
  }

  setDeadline() {
    const play = this.steps.reduce((t, x) => t + stepMs(x.e.name), 0);
    const present = this.waiting().some((i) => this.connected.has(this.s.seats[i].id));
    const base = this.pending.type === 'next' ? NEXT_MS : present ? TURN_MS : GONE_MS;
    this.s.deadline = this.s.status === 'playing' ? this.now() + play + base : null;
  }

  tick() {
    if (this.s.status !== 'playing' || this.now() < this.s.deadline) return;
    if (this.pending.type === 'next') return this.nextRound();
    for (const i of this.waiting()) {
      this.s.seats[i].away = true;
      if (this.pending.type === 'show') this.s.picks[i] = this.fallback(this.pending);
    }
    this.poke();
  }

  /* ---------- 傳給玩家的資料 ---------- */
  askFor(id) {
    const i = this.s.seats.findIndex((x) => x.id === id);
    if (!this.waiting().includes(i)) return null;
    const v = this.pending;
    if (v.type === 'show') return { type: 'show', id: this.game.round + '-show' };
    const ask = { type: v.type, id: this.game.round + '-' + this.s.answers.length };
    if (v.type === 'bet') return { ...ask, call: v.call, maxRaise: v.maxRaise };
    return { ...ask, risk: this.game.bustRisk(v.player), over: total(v.player.cards) > this.game.limit };
  }

  takeSteps() {
    const steps = this.steps;
    this.steps = [];
    return steps;
  }

  message(id, steps = []) {
    const i = this.s.seats.findIndex((x) => x.id === id);
    const playing = this.s.status !== 'lobby';
    return {
      t: 'room', code: this.s.code, status: this.s.status, anteEvery: this.s.anteEvery, you: id, host: this.host,
      seats: this.s.seats.map((x) => ({ id: x.id, name: x.name, cpu: x.cpu, left: !!x.left, away: x.away, on: x.cpu || this.connected.has(x.id) })),
      steps: steps.filter((x) => x.views[i]).map((x) => ({ e: x.e, view: x.views[i] })),
      view: playing ? viewOf(this.game, i, { reveal: !!this.end && this.end.showdown }) : null,
      ask: playing ? this.askFor(id) : null,
      waiting: playing ? this.waiting() : [],
      end: this.end, ready: this.s.ready || [],
      ms: this.s.deadline ? Math.max(0, this.s.deadline - this.now()) : null,
    };
  }
}

function clean(ask, reply) {
  if (ask.type === 'show') return [0, 1, 2].includes(reply) ? reply : undefined;
  if (ask.type === 'move') return ['hit', 'stay'].includes(reply) ? reply : undefined;
  if (!reply || !['fold', 'call', 'raise'].includes(reply.act)) return undefined;
  if (reply.act !== 'raise') return { act: reply.act };
  return Number.isInteger(reply.by) && reply.by >= 1 && reply.by <= ask.maxRaise ? { act: 'raise', by: reply.by } : undefined;
}
