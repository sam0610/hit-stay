/* Hit, Stay 規則引擎：不碰 DOM。回合以 generator 進行，
 * yield {type:'event'} 供畫面播放；yield {type:'show'|'bet'|'move'} 等待玩家回覆。 */
(function (root) {
  'use strict';

  const START_CHIPS = 30;

  /** 數字越大越少：1 有七張……7 有一張，另有七張 −1，共 35 張。 */
  function buildDeck() {
    const deck = Array(7).fill(-1);
    for (let v = 1; v <= 7; v++) for (let i = 0; i < 8 - v; i++) deck.push(v);
    return deck;
  }

  function shuffle(cards, rng = Math.random) {
    const a = cards.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  const total = (cards) => cards.reduce((s, v) => s + v, 0);

  /** hands: [{cards}]。回傳贏家索引；全部超過上限時，全員平分。 */
  function judge(hands, limit) {
    const alive = hands.map((cards, i) => ({ i, sum: total(cards), n: cards.length })).filter((h) => h.sum <= limit);
    if (!alive.length) return hands.map((_, i) => i);
    const sum = Math.max(...alive.map((h) => h.sum));
    const n = Math.max(...alive.filter((h) => h.sum === sum).map((h) => h.n));
    return alive.filter((h) => h.sum === sum && h.n === n).map((h) => h.i);
  }

  class Game {
    /** anteEvery：每隔幾輪底注加 1。 */
    constructor({ players, anteEvery = 10, rng = Math.random, stack }) {
      this.rng = rng;
      this.anteEvery = anteEvery;
      this.stack = stack || null; // 指定本輪的 {limit, deck}（伺服器重播與測試用）
      this.players = players.map((p, i) => ({
        index: i, name: p.name, cpu: !!p.cpu, chips: p.chips ?? START_CHIPS, outRound: p.outRound || 0,
        cards: [], shown: null, in: 0, folded: false, stayed: false, last: null,
      }));
      this.lead = Math.floor(rng() * players.length);
      this.round = 1;
      this.limit = null;
      this.phase = '';
      this.current = 0;
      this.cap = 0;
    }

    toJSON() {
      return {
        players: this.players.map(({ name, cpu, chips, outRound }) => ({ name, cpu, chips, outRound })),
        anteEvery: this.anteEvery, lead: this.lead, round: this.round,
      };
    }

    static fromJSON(d, rng = Math.random) {
      const g = new Game({ players: d.players, anteEvery: d.anteEvery, rng });
      g.lead = d.lead;
      g.round = d.round;
      return g;
    }

    get ante() { return 1 + Math.floor((this.round - 1) / this.anteEvery); }
    get pot() { return this.players.reduce((s, p) => s + p.in, 0); }

    seated() { return this.players.filter((p) => !p.outRound); }
    live() { return this.seated().filter((p) => !p.folded); }
    order() {
      const n = this.players.length;
      return this.players.map((_, i) => this.players[(this.lead + i) % n]).filter((p) => !p.outRound);
    }
    winner() {
      const s = this.seated();
      return s.length === 1 ? s[0] : null;
    }

    /** 公開的牌：亮出的那張，加上所有 HIT 牌（索引 3 之後）。 */
    open(p) { return p.cards.filter((_, i) => i === p.shown || i > 2); }

    /** 對玩家 p 而言未知的牌（牌堆＋別人的底牌），不洩漏位置。 */
    unseen(p) {
      const pool = buildDeck();
      const known = p.cards.concat(...this.seated().filter((q) => q !== p).map((q) => this.open(q)));
      for (const v of known) pool.splice(pool.indexOf(v), 1);
      return pool;
    }

    bustRisk(p) {
      const pool = this.unseen(p);
      return pool.filter((v) => total(p.cards) + v > this.limit).length / pool.length;
    }

    pay(p, amount) {
      p.chips -= amount;
      p.in += amount;
    }

    *playRound() {
      const seated = this.order();
      for (const p of this.players) Object.assign(p, { cards: [], shown: null, in: 0, folded: false, stayed: false, last: null });
      // 每人本輪最多投入（含底注）不超過籌碼最少者，所以不需要邊池
      this.cap = Math.min(...seated.map((p) => p.chips));
      this.deck = this.stack ? this.stack.deck.slice().reverse() : shuffle(buildDeck(), this.rng);
      this.limit = null;
      this.phase = '發牌';
      this.current = Math.min(this.ante, this.cap);
      for (const p of seated) this.pay(p, this.current);
      yield { type: 'event', name: 'roundStart', amount: this.current };

      this.limit = this.stack ? this.stack.limit : 5 + Math.floor(this.rng() * 8);
      yield { type: 'event', name: 'limit' };
      for (const p of seated) p.cards = [this.deck.pop(), this.deck.pop(), this.deck.pop()];
      yield { type: 'event', name: 'dealt' };

      // 全員選好才同時亮牌
      const picks = [];
      for (const p of seated) {
        const i = yield { type: 'show', player: p };
        picks.push([0, 1, 2].includes(i) ? i : 0);
      }
      seated.forEach((p, i) => { p.shown = picks[i]; });
      yield { type: 'event', name: 'shown' };

      this.phase = '第一輪下注';
      yield* this.betting();
      if (this.live().length > 1) {
        this.phase = 'Hit / Stay';
        yield* this.hitting();
        this.phase = '第二輪下注';
        yield* this.betting();
      }

      const live = this.order().filter((p) => !p.folded);
      const pot = this.pot;
      const showdown = live.length > 1;
      const winners = showdown ? judge(live.map((p) => p.cards), this.limit).map((i) => live[i]) : live;
      const allBust = showdown && live.every((p) => total(p.cards) > this.limit);
      const gains = new Map(winners.map((p, i) => [p, Math.floor(pot / winners.length) + (i < pot % winners.length ? 1 : 0)]));
      this.phase = showdown ? '攤牌' : '全員棄牌';
      const results = seated.map((p) => ({
        player: p, folded: p.folded, sum: total(p.cards), bust: total(p.cards) > this.limit,
        win: gains.has(p), net: (gains.get(p) || 0) - p.in,
      }));
      for (const [p, gain] of gains) p.chips += gain;
      for (const p of seated) if (p.chips === 0) p.outRound = this.round;
      yield { type: 'roundEnd', results, pot, showdown, allBust, winners };

      for (const p of this.players) p.in = 0;
      this.round++;
      if (this.seated().length) {
        do this.lead = (this.lead + 1) % this.players.length;
        while (this.players[this.lead].outRound);
      }
    }

    /** 回覆 {act:'fold'|'call'|'raise', by}；call 在無人加注時等於過牌。 */
    *betting() {
      if (this.current >= this.cap) return; // 已到上限，無法再加注
      const acted = new Set();
      while (this.live().length > 1 && this.live().some((p) => !acted.has(p) || p.in < this.current)) {
        for (const p of this.order()) {
          if (p.folded || this.live().length < 2 || (acted.has(p) && p.in === this.current)) continue;
          const call = this.current - p.in;
          const maxRaise = this.cap - this.current;
          if (!call && !maxRaise) { acted.add(p); continue; }
          const r = (yield { type: 'bet', player: p, call, maxRaise }) || { act: 'call' };
          acted.add(p);
          if (r.act === 'fold') {
            p.folded = true;
            p.last = { name: 'fold' };
            yield { type: 'event', name: 'fold', player: p };
          } else {
            const by = r.act === 'raise' ? Math.max(0, Math.min(maxRaise, Math.floor(r.by) || 0)) : 0;
            this.pay(p, call + by);
            this.current += by;
            p.last = { name: by ? 'raise' : call ? 'call' : 'check', amount: by || call };
            yield { type: 'event', player: p, ...p.last };
          }
        }
      }
    }

    /** 依序選擇，直到所有人 STAY 或牌堆用完。 */
    *hitting() {
      while (this.deck.length && this.live().some((p) => !p.stayed)) {
        for (const p of this.order()) {
          if (p.folded || p.stayed || !this.deck.length) continue;
          const move = yield { type: 'move', player: p };
          if (move === 'hit') {
            const card = this.deck.pop();
            p.cards.push(card);
            p.last = { name: 'hit' };
            yield { type: 'event', name: 'hit', player: p, card };
          } else {
            p.stayed = true;
            p.last = { name: 'stay' };
            yield { type: 'event', name: 'stay', player: p };
          }
        }
      }
    }
  }

  /* ---------- 電腦玩家：只用自己的牌與公開的牌做蒙地卡羅估算 ---------- */
  const SAMPLES = 240;
  const wantsHit = (sum, limit) => limit - sum >= 2; // 模擬時的粗略打法

  /** 估計 p 能分到底池的比例。first 指定 p 下一步。 */
  function equity(game, p, first) {
    const rivals = game.live().filter((q) => q !== p);
    const pool = game.unseen(p);
    const done = game.phase === '第二輪下注';
    let share = 0;
    for (let s = 0; s < SAMPLES; s++) {
      const deck = shuffle(pool, game.rng);
      const hands = rivals.map((q) => {
        const cards = game.open(q).concat(deck.pop(), deck.pop());
        while (!done && !q.stayed && deck.length && wantsHit(total(cards), game.limit)) cards.push(deck.pop());
        return cards;
      });
      const mine = p.cards.slice();
      if (first === 'hit' && deck.length) mine.push(deck.pop());
      while (!done && first !== 'stay' && !p.stayed && deck.length && wantsHit(total(mine), game.limit)) mine.push(deck.pop());
      const win = judge([mine, ...hands], game.limit);
      if (win.includes(0)) share += 1 / win.length;
    }
    return share / SAMPLES;
  }

  const AI = {
    show(game) { return Math.floor(game.rng() * 3); },
    move(game, p) {
      if (total(p.cards) === game.limit) return 'stay';
      return equity(game, p, 'hit') > equity(game, p, 'stay') ? 'hit' : 'stay';
    },
    bet(game, p, call, maxRaise) {
      const e = equity(game, p);
      const fair = 1 / game.live().length;
      const mood = game.rng();
      // 少量詐唬與慢打，避免從下注完全看穿手牌
      if (maxRaise && ((e > fair * 1.35 && mood > 0.2) || (!call && mood < 0.08))) {
        const by = Math.max(1, Math.round(game.pot * (0.25 + e * 0.5 * game.rng())));
        // 已被大幅加注時，牌要夠強才再加
        if (!call || e > 0.6) return { act: 'raise', by: Math.min(by, maxRaise) };
      }
      return call && e * (game.pot + call) < call ? { act: 'fold' } : { act: 'call' };
    },
    answer(game, v) {
      return v.type === 'show' ? AI.show(game) : v.type === 'move' ? AI.move(game, v.player) : AI.bet(game, v.player, v.call, v.maxRaise);
    },
  };

  /* ---------- 給畫面用的純資料；看不到的牌一律是 null，伺服器直接送出這份 ---------- */
  /** me：觀看者索引。hide：連自己的底牌也遮住。reveal：攤牌，未棄牌者全部公開。 */
  function viewOf(game, me, { hide = false, reveal = false } = {}) {
    return {
      me, round: game.round, ante: game.ante, phase: game.phase, limit: game.limit, pot: game.pot, reveal,
      players: game.players.map((p) => ({
        index: p.index, name: p.name, cpu: p.cpu, chips: p.chips, in: p.in, folded: p.folded, stayed: p.stayed,
        out: !!p.outRound, shown: p.shown, last: p.last,
        cards: p.cards.map((v, i) => (i > 2 || i === p.shown || (p.index === me && !hide) || (reveal && !p.folded) ? v : null)),
      })),
    };
  }

  const packEvent = (v) => ({ name: v.name, player: v.player ? v.player.index : null, amount: v.amount, card: v.card });

  function packEnd(game, v) {
    const champ = game.winner();
    return {
      round: game.round, limit: game.limit, pot: v.pot, showdown: v.showdown, allBust: v.allBust,
      winners: v.winners.map((p) => p.index), champ: champ ? champ.index : null,
      results: v.results.map((r) => {
        const seen = v.showdown && !r.folded;
        return {
          index: r.player.index, name: r.player.name, chips: r.player.chips, out: !!r.player.outRound, folded: r.folded, win: r.win, net: r.net,
          sum: seen ? r.sum : null, bust: seen && r.bust, cards: seen ? r.player.cards.slice() : null,
        };
      }),
    };
  }

  /** 各事件的播放時間倍率。 */
  const STEP = { limit: 2, dealt: 1.3, roundStart: 1.2 };
  const stepMs = (name, pace = 700) => pace * (STEP[name] || 1);

  const api = { viewOf, packEvent, packEnd, stepMs, Game, AI, buildDeck, shuffle, total, judge, START_CHIPS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HitStay = api;
})(typeof self !== 'undefined' ? self : this);
