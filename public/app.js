/* 開始畫面與單機模式（電腦、同一部機輪流玩）。 */
const App = (() => {
  'use strict';
  const { Game, AI, total, viewOf, packEvent, packEnd, stepMs } = HitStay;
  const { $, esc } = Table;
  const KEY = 'hit-stay-chips:';
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(KEY + k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch { /* 無法儲存時照常遊玩 */ } },
    del(k) { try { localStorage.removeItem(KEY + k); } catch { /* 同上 */ } },
  };
  const MAX = 5;
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

  const prefs = store.get('prefs') || {};
  let seats = Array.isArray(prefs.seats) && prefs.seats.length >= 2 ? prefs.seats
    : [{ name: '你', cpu: false }, { name: '阿福', cpu: true }, { name: '小梅', cpu: true }, { name: '老陳', cpu: true }];
  const SPARE = ['阿福', '小梅', '老陳', '美玲', '志明'];
  if (prefs.ante) $('ante').value = prefs.ante;
  if (prefs.speed) $('speed').value = prefs.speed;
  if (prefs.hint === false) $('hint').checked = false;
  $('fan').innerHTML = [-1, 1, 2, 3, 4, 5, 7].map((v, i) => Table.card(v, { style: `--i:${i}` })).join('');

  function drawSeats() {
    $('seats').innerHTML = seats.map((s, i) => `<div class="pick">
      <input id="name${i}" data-i="${i}" value="${esc(s.name)}" maxlength="10" aria-label="第 ${i + 1} 位玩家的名字" autocomplete="off">
      <select id="kind${i}" data-i="${i}" aria-label="第 ${i + 1} 位由誰操作"><option value="">真人</option><option value="1" ${s.cpu ? 'selected' : ''}>電腦</option></select>
      <button type="button" class="btn" data-del="${i}" aria-label="移除第 ${i + 1} 位玩家" ${seats.length <= 2 ? 'disabled' : ''}>✕</button></div>`).join('');
    $('addSeat').hidden = seats.length >= MAX;
  }
  $('seats').addEventListener('input', (e) => {
    const s = seats[e.target.dataset.i];
    if (e.target.tagName === 'SELECT') s.cpu = !!e.target.value;
    else s.name = e.target.value;
  });
  $('seats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-del]');
    if (b) { seats.splice(+b.dataset.del, 1); drawSeats(); }
  });
  $('addSeat').onclick = () => {
    seats.push({ name: SPARE.find((n) => !seats.some((s) => s.name === n)) || '玩家', cpu: true });
    drawSeats();
  };

  function home() {
    runId++;
    leaveGame = null;
    Table.screen('setup');
    drawSeats();
    const saved = store.get('game');
    $('resume').hidden = !saved;
    if (saved) $('resume').textContent = `繼續上一局（第 ${saved.round} 輪）`;
  }

  /* ---------- 共用視窗 ---------- */
  let leaveGame = null; // 確認離開後要做的事，由目前的模式設定
  document.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => $(b.dataset.open).showModal(); });
  $('quit').onclick = () => { $('leave').returnValue = ''; $('leave').showModal(); };
  $('leave').onclose = () => { if ($('leave').returnValue === 'leave' && leaveGame) leaveGame(); };
  $('summary').oncancel = $('cover').oncancel = (e) => e.preventDefault();
  const onLeave = (message, fn) => { $('leaveMsg').textContent = message; leaveGame = fn; };
  addEventListener('keydown', (e) => {
    if ($('game').hidden || document.querySelector('dialog[open]') || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const b = { h: $('hit'), s: $('stay') }[e.key.toLowerCase()];
    if (b) b.click();
  });

  /* ---------- 單機牌局 ---------- */
  let runId = 0; // 離開或重開時遞增，讓舊的迴圈自行結束
  $('form').onsubmit = (e) => {
    e.preventDefault();
    seats.forEach((s, i) => { s.name = s.name.trim() || `玩家 ${i + 1}`; });
    play(new Game({ players: seats, anteEvery: +$('ante').value }));
  };
  $('resume').onclick = () => {
    try { play(Game.fromJSON(store.get('game'))); } catch { store.del('game'); home(); }
  };

  async function play(game) {
    const id = ++runId;
    const humans = game.players.filter((p) => !p.cpu);
    const shared = humans.length > 1; // 多位真人共用裝置：只在輪到本人時顯示底牌
    const names = game.players.map((p) => p.name);
    let focus = humans.find((p) => !p.outRound) || humans[0] || game.players[0];
    store.set('prefs', { seats, ante: $('ante').value, speed: $('speed').value, hint: $('hint').checked });
    Table.screen('game');
    onLeave('已完成的回合會保留，這一輪會退回籌碼、重新發牌。', home);
    const view = (opt) => viewOf(game, focus.index, { hide: shared || focus.cpu, ...opt });

    async function handle(v) {
      const pace = +$('speed').value;
      if (v.type === 'event') {
        const e = packEvent(v);
        Table.render(view(), { fx: e, turn: v.player ? [v.player.index] : [] });
        Table.say(Table.eventText(e, names));
        return void await wait(stepMs(e.name, pace));
      }
      if (v.type === 'roundEnd') {
        const end = packEnd(game, v);
        Table.render(view({ reveal: end.showdown }));
        Table.say('');
        $('next').textContent = end.champ !== null ? '再玩一局' : '下一輪';
        $('next').disabled = false;
        if (end.champ !== null) store.del('game');
        Table.summary(end);
        await new Promise((r) => { $('next').onclick = r; });
        return void $('summary').close();
      }
      const p = v.player;
      const turn = [p.index];
      if (p.cpu) {
        if (v.type !== 'show') { Table.render(view(), { turn }); await wait(pace * 0.6); }
        return AI.answer(game, v);
      }
      focus = p;
      if (shared) {
        Table.render(view(), { turn });
        $('coverT').textContent = `把裝置交給${p.name}`;
        $('cover').showModal();
        await new Promise((r) => { $('peek').onclick = r; });
        $('cover').close();
        if (id !== runId) return;
      }
      Table.render(view({ hide: false }), { turn, picking: v.type === 'show' });
      Table.say(v.type === 'show' ? '選一張牌亮出來' : `輪到${p.name}${v.type === 'bet' ? '下注' : ''}`);
      const q = v.type === 'move' ? { type: 'move', risk: game.bustRisk(p), over: total(p.cards) > game.limit } : v;
      return Table.ask(q, { hint: $('hint').checked });
    }

    while (!game.winner()) {
      store.set('game', game);
      const round = game.playRound();
      let r = round.next();
      while (!r.done) {
        const reply = await handle(r.value);
        if (id !== runId) return;
        r = round.next(reply);
      }
    }
    home();
  }

  home();
  return { home, store, wait, onLeave };
})();
