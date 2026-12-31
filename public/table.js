/* 牌桌畫面。只吃 HitStay.viewOf 產生的純資料，單機與網上共用。 */
const Table = (() => {
  'use strict';
  const { total } = HitStay;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const signed = (v) => (v < 0 ? '−' + -v : String(v));

  /* ---------- 牌 ---------- */
  const COLORS = { '-1': '#0b6a86', 1: '#33343f', 2: '#9a5400', 3: '#0b6653', 4: '#1f45a8', 5: '#74208f', 6: '#b01a5c', 7: '#b81d24' };
  /** 牌面。null 是牌背；extra 放標籤；button 為按鈕屬性。 */
  function card(v, { cls = '', style = '', extra = '', button = '' } = {}) {
    if (v === null) return `<div class="card back ${cls}" style="${style}" role="img" aria-label="蓋住的牌"></div>`;
    const n = v < 0 ? `<i></i>${-v}` : v;
    const face = `<span>${n}</span><span aria-hidden="true">${n}</span><span aria-hidden="true">${n}</span>${extra}`;
    const attrs = `class="card ${cls}" style="--k:${COLORS[v]};${style}"`;
    return button ? `<button ${attrs} ${button}>${face}</button>` : `<div ${attrs}>${face}</div>`;
  }

  /* ---------- 籌碼 ---------- */
  const CHIP = { 1: ['#fbf1dc', '#c2b08f', '#b0243a'], 5: ['#b0243a', '#6f1224', '#fbf1dc'], 10: ['#2c2c34', '#111116', '#e6bd74'] };
  function stack(value, count, w) {
    const h = w * 0.15, ry = w * 0.27, H = count * h + ry * 2 + 4, r = w / 2;
    let o = `<ellipse cx="${r + 3}" cy="${H - ry + 2}" rx="${r + 2}" ry="${ry + 1}" fill="#5a0c1c66"/>`;
    const [top, side, mark] = CHIP[value];
    for (let i = 0; i < count; i++) {
      const X = r + (i * 7) % 3 - 1, y = H - ry - 3 - i * h;
      o += `<path d="M${X - r} ${y - h}V${y}A${r} ${ry} 0 0 0 ${X + r} ${y}V${y - h}Z" fill="${side}"/>`;
      for (const t of [-0.72, -0.2, 0.35, 0.8]) o += `<path d="M${X + r * t - w * 0.05} ${y + ry * Math.sqrt(1 - t * t) - h}h${w * 0.1}v${h}h${-w * 0.1}z" fill="${mark}" opacity=".85"/>`;
      o += `<ellipse cx="${X}" cy="${y - h}" rx="${r}" ry="${ry}" fill="${top}" stroke="#0004" stroke-width=".6"/>`;
      if (i === count - 1) o += `<ellipse cx="${X}" cy="${y - h}" rx="${r * 0.84}" ry="${ry * 0.84}" fill="none" stroke="${mark}" stroke-width="${w * 0.09}" stroke-dasharray="${w * 0.13} ${w * 0.17}"/><ellipse cx="${X}" cy="${y - h}" rx="${r * 0.58}" ry="${ry * 0.58}" fill="${top}" stroke="${mark}" stroke-width=".8"/>`;
    }
    return `<svg width="${w + 4}" height="${H}" aria-hidden="true">${o}</svg>`;
  }
  function stacks(amount, w) {
    let rest = amount, out = '';
    for (const value of [10, 5, 1]) {
      let n = Math.floor(rest / value);
      rest -= n * value;
      for (; n > 0; n -= 8) out += stack(value, Math.min(8, n), w);
    }
    return `<div class="stacks">${out}</div>`;
  }
  function chipFace(value) {
    const [top, side, mark] = CHIP[value];
    return `<svg viewBox="0 0 60 60" aria-hidden="true"><circle cx="31" cy="33" r="28" fill="#5a2c0c66"/><circle cx="30" cy="31" r="28" fill="${side}"/><circle cx="30" cy="29" r="28" fill="${top}"/><circle cx="30" cy="29" r="24" fill="none" stroke="${mark}" stroke-width="8" stroke-dasharray="11 14.13"/><circle cx="30" cy="29" r="17.5" fill="${top}" stroke="${mark}"/><text x="30" y="36" text-anchor="middle" font-family="Bodoni Moda, serif" font-weight="800" font-size="19" fill="${mark}">${value}</text></svg>`;
  }

  const die = (n, roll) => `<svg class="die ${roll ? 'roll' : ''}" viewBox="0 0 100 100" role="img" aria-label="上限 ${n ?? '未擲'}"><defs><linearGradient id="dg" x2=".6" y2="1"><stop stop-color="#fff3cd"/><stop offset=".5" stop-color="#eec271"/><stop offset="1" stop-color="#c08a3e"/></linearGradient></defs><ellipse cx="53" cy="94" rx="40" ry="7" fill="#5a0c1c66"/><path d="M50 3 8 27 12 71Z" fill="#fae5b0"/><path d="M50 3 92 27 88 71Z" fill="#cf9c54"/><path d="M12 71 88 71 50 97Z" fill="#9a672c"/><path d="M8 27 12 71 8 72ZM12 71 50 97 8 72Z" fill="#b88543"/><path d="M92 27 88 71 92 72ZM88 71 50 97 92 72Z" fill="#7d5220"/><path d="M50 3 88 71 12 71Z" fill="url(#dg)" stroke="#fff1c4" stroke-linejoin="round"/><text x="50" y="62" text-anchor="middle" font-family="Bodoni Moda, serif" font-weight="800" font-size="34" fill="#3b1d08">${n ?? '?'}</text></svg>`;

  /* ---------- 牌桌 ---------- */
  function lastText(p) {
    if (p.out) return '出局';
    if (!p.last) return '';
    const { name, amount } = p.last;
    return { fold: '棄牌', check: '過牌', call: `跟注 ${amount}`, raise: `加注 ${amount}`, hit: 'Hit', stay: 'Stay' }[name];
  }

  /** seats：網上模式的連線狀態；fx：剛發生的事件，用來決定播放哪個動畫。 */
  function render(view, { turn = [], seats = null, fx = null, picking = false } = {}) {
    const me = view.players[view.me];
    const n = view.players.length;
    const others = Array.from({ length: n - 1 }, (_, i) => view.players[(view.me + 1 + i) % n]);
    const dealt = fx && fx.name === 'dealt';
    const fresh = (p, i) => dealt || (fx && fx.name === 'hit' && fx.player === p.index && i === p.cards.length - 1) ? 'in' : '';
    const tossed = (p) => (fx && (fx.name === 'roundStart' || (['call', 'raise'].includes(fx.name) && fx.player === p.index)) ? 'toss' : '');

    $('roundNo').textContent = `第 ${view.round} 輪`;
    $('phase').textContent = `底注 ${view.ante}${view.phase ? '・' + view.phase : ''}`;
    $('others').dataset.n = others.length;
    $('others').style.setProperty('--cols', others.length);
    $('others').innerHTML = others.map((p) => {
      const s = seats && seats[p.index];
      const note = p.out ? '出局' : s && s.left ? '電腦代打' : s && !s.on ? '斷線' : s && s.away ? '暫離' : lastText(p);
      return `<div class="seat ${turn.includes(p.index) ? 'turn' : ''} ${p.folded || p.out ? 'dim' : ''}">
        <div class="plate"><div class="mono" aria-hidden="true">${esc([...p.name].at(-1))}</div><div><b>${esc(p.name)}</b><small>籌碼 ${p.chips}${note ? '・' + note : ''}</small></div></div>
        <div class="cards" style="--n:${p.cards.length}">${p.cards.map((v, i) => card(v, { cls: fresh(p, i), style: `--i:${i}` })).join('')}</div>
        <div class="bet ${tossed(p)}">${p.in ? stacks(p.in, 28) + `<span>${p.in}</span>` : ''}</div></div>`;
    }).join('');

    $('mid').innerHTML = `<div>${die(view.limit, fx && fx.name === 'limit')}上限</div><div>${stacks(view.pot, 34)}<span>底池 <b>${view.pot}</b></span></div>`;

    const mid = (me.cards.length - 1) / 2;
    const own = me.cards.map((v, i) => {
      const open = i > 2 || i === me.shown;
      return card(v, {
        cls: `${open ? 'open' : ''} ${fresh(me, i)}`, style: `--i:${i};--o:${i - mid}`,
        extra: i > 2 ? '<em>Hit</em>' : open ? '<em>已亮出</em>' : '',
        button: picking ? `data-v="${i}" aria-label="亮出 ${signed(v)}"` : '',
      });
    }).join('');
    const known = me.cards.length > 0 && !me.cards.includes(null);
    const sum = total(me.cards);
    const note = me.out ? '你已出局，正在旁觀' : me.folded ? '你已棄牌' : known && view.limit !== null && sum > view.limit ? '<span class="over">超過上限</span>' : '總和';
    $('me').innerHTML = `<div class="cards" style="--n:${me.cards.length}">${own}</div><div class="info"><p>${note}<br><strong>${known ? signed(sum) : '–'}</strong>${known && view.limit !== null ? ` ／ ${view.limit}` : ''}</p><p>${me.in ? `已投入 ${me.in}・` : ''}籌碼<br><strong>${me.chips}</strong></p></div>`;
  }

  const say = (text) => { $('log').textContent = text; };

  function eventText(e, names) {
    const who = e.player === null ? '' : names[e.player];
    return {
      roundStart: () => `每人付底注 ${e.amount}`,
      limit: () => '擲骰決定上限',
      dealt: () => '每人三張牌',
      shown: () => '全員亮牌',
      fold: () => `${who}棄牌`,
      check: () => `${who}過牌`,
      call: () => `${who}跟注 ${e.amount}`,
      raise: () => `${who}加注 ${e.amount}`,
      hit: () => `${who} Hit，拿到 ${signed(e.card)}`,
      stay: () => `${who} Stay`,
    }[e.name]();
  }

  /* ---------- 向玩家提問 ---------- */
  const clock = (ms) => (ms ? `<div class="clock"><i style="animation-duration:${ms}ms"></i></div>` : '');

  function cancel() {
    $('controls').innerHTML = '';
    $('controls').onclick = $('me').onclick = null;
  }

  /** q：{type:'show'|'move'|'bet', …}。回傳玩家的決定；cancel() 後永不回覆。 */
  function ask(q, { ms = 0, hint = true } = {}) {
    cancel();
    return new Promise((resolve) => {
      const done = (v) => { cancel(); resolve(v); };
      const box = $('controls');
      if (q.type === 'show') {
        box.innerHTML = `${clock(ms)}<p>點一張牌，亮給所有人看</p>`;
        $('me').onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) done(+b.dataset.v); };
        return;
      }
      if (q.type === 'move') {
        const tip = !hint ? '' : q.over ? '已超過上限，要拿到 −1 才能降低總和' : `再拿一張，超過上限的機率 ${Math.round(q.risk * 100)}%`;
        box.innerHTML = `${clock(ms)}<p>${tip}</p><div class="acts"><button class="btn gold" id="hit" data-v="hit">Hit</button><button class="btn" id="stay" data-v="stay">Stay</button></div>`;
        box.onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) done(b.dataset.v); };
        return;
      }
      const { call, maxRaise } = q;
      let by = 0;
      box.innerHTML = `${clock(ms)}${maxRaise ? `<div class="tray">${[1, 5, 10].map((v) => `<button class="chip" data-add="${v}" aria-label="加注加 ${v}">${chipFace(v)}</button>`).join('')}<button class="small" data-set="0">清零</button><button class="small" data-set="${maxRaise}">最多 ${maxRaise}</button><output>加注<b id="by">0</b></output></div>` : ''}
        <div class="acts">${call ? '<button class="btn rose" data-act="fold">棄牌</button>' : ''}<button class="btn" data-act="call">${call ? `跟注 ${call}` : '過牌'}</button>${maxRaise ? '<button class="btn gold" id="raise" data-act="raise"></button>' : ''}</div>`;
      const set = (v) => {
        by = Math.max(0, Math.min(maxRaise, v));
        if (!maxRaise) return;
        $('by').textContent = by;
        $('raise').disabled = !by;
        $('raise').textContent = !by ? '加注' : call ? `跟 ${call} 加 ${by}` : `加注 ${by}`;
        box.querySelectorAll('[data-add]').forEach((b) => { b.disabled = by >= maxRaise; });
      };
      set(0);
      box.onclick = (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.add) set(by + +b.dataset.add);
        else if (b.dataset.set) set(+b.dataset.set);
        else if (b.dataset.act) done(b.dataset.act === 'raise' ? { act: 'raise', by } : { act: b.dataset.act });
      };
    });
  }

  /* ---------- 結算 ---------- */
  function summary(end) {
    const names = end.winners.map((i) => end.results.find((r) => r.index === i).name).join('、');
    $('sumT').textContent = end.champ !== null ? `${names}贏得全部籌碼！`
      : end.allBust ? `全員超過 ${end.limit}，平分底池` : end.winners.length > 1 ? `${names}平分底池` : `${names}拿走底池 ${end.pot}`;
    const note = (r) => (r.folded ? '棄牌' : !end.showdown ? '不用攤牌' : r.bust ? `${r.sum}，超過上限` : `總和 ${signed(r.sum)}`);
    const rows = end.results.slice().sort((a, b) => b.win - a.win || b.chips - a.chips);
    $('sumBody').innerHTML = `${end.showdown ? `<p>本輪上限 ${end.limit}</p>` : ''}<table><thead><tr><th>玩家</th><th>本輪</th><th>籌碼</th></tr></thead><tbody>${rows.map((r) =>
      `<tr class="${r.win ? 'won' : ''}"><td><b>${esc(r.name)}</b>${r.out ? '（出局）' : ''}<small>${note(r)}</small>${r.cards ? `<div class="cards" style="--n:${r.cards.length}">${r.cards.map((v) => card(v)).join('')}</div>` : ''}</td><td>${r.net > 0 ? '+' + r.net : signed(r.net)}</td><td>${r.chips}</td></tr>`).join('')}</tbody></table>`;
    if (!$('summary').open) $('summary').showModal();
  }

  function screen(name) {
    for (const id of ['setup', 'lobby', 'game']) $(id).hidden = id !== name;
    for (const id of ['summary', 'cover', 'leave']) if ($(id).open) $(id).close();
    cancel();
    say('');
    scrollTo(0, 0);
  }

  return { $, esc, card, render, say, eventText, ask, cancel, summary, screen };
})();
