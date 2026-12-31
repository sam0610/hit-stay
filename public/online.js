/* 網上對戰：伺服器話事，這裡只播放收到的步驟並送出決定。 */
{
  'use strict';
  const { stepMs } = HitStay;
  const { $, esc } = Table;
  const { home, store, wait, onLeave } = App;
  const ERRORS = {
    missing: '找不到這間房，可能已過期。', full: '這間房已滿五人。', started: '這間房已經開始了。',
    removed: '房主把你移出了房間。', elsewhere: '你在另一個分頁開啟了這間房。', name: '請先輸入名字。',
  };

  let room = null; // {code, name, ws, tries, queue, busy, asked, last, gone}
  const send = (m) => { if (room && room.ws.readyState === WebSocket.OPEN) room.ws.send(JSON.stringify(m)); };
  const tell = (text) => { $('onlineMsg').textContent = text; };

  /* ---------- 入口 ---------- */
  $('nick').value = store.get('nick') || '';
  const nick = () => {
    const name = $('nick').value.trim();
    if (!name) { tell(ERRORS.name); $('nick').focus(); return null; }
    store.set('nick', name);
    return name;
  };
  $('create').onclick = async () => {
    const name = nick();
    if (!name) return;
    $('create').disabled = true;
    tell('開房中…');
    try {
      const { code, error } = await (await fetch('/api/rooms', { method: 'POST' })).json();
      if (code) enter(code, name);
      else tell(error === 'limit' ? '開房太頻密，請一分鐘後再試。' : '開不到房，請稍後再試。');
    } catch { tell('開不到房，請稍後再試。'); }
    $('create').disabled = false;
  };
  $('joinForm').onsubmit = (e) => {
    e.preventDefault();
    const code = $('code').value.trim().toUpperCase();
    if (!/^[A-Z2-9]{4}$/.test(code)) { tell('房號是 4 個英文字母或數字。'); return $('code').focus(); }
    const name = nick();
    if (name) enter(code, name);
  };

  function enter(code, name) {
    if (room) drop();
    tell('連線中…');
    room = { code, name, tries: 0, queue: [], busy: false, asked: null, last: null };
    connect(room);
  }

  function drop() {
    const r = room;
    room = null;
    clearTimeout(r.timer);
    clearInterval(r.beat);
    r.ws.close();
  }

  function exit(message = '') {
    if (room) drop();
    history.replaceState(null, '', location.pathname);
    home();
    tell(message);
  }

  /* ---------- 連線 ---------- */
  function connect(r) {
    const ws = r.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/rooms/${r.code}/ws`);
    let heard = Date.now();
    clearInterval(r.beat);
    r.beat = setInterval(() => {
      if (Date.now() - heard > 45_000) ws.close();
      else if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, 20_000);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token: store.get('room:' + r.code), name: r.name }));
    ws.onmessage = ({ data }) => {
      if (room !== r || r.ws !== ws) return;
      heard = Date.now();
      if (data === 'pong') return;
      const m = JSON.parse(data);
      if (m.t === 'error') {
        if (m.code === 'removed') store.del('room:' + r.code);
        return exit(ERRORS[m.code] || '連線出錯。');
      }
      if (m.t === 'seat') {
        r.tries = 0;
        store.set('room:' + r.code, m.token);
        history.replaceState(null, '', '#' + r.code);
        return;
      }
      m.at = Date.now();
      r.queue.push(m);
      pump(r);
    };
    ws.onclose = () => {
      if (room !== r || r.ws !== ws) return;
      if (!r.last && r.tries >= 3) return exit('連不上房間，請檢查網絡。');
      if (r.last) {
        Table.cancel();
        r.asked = null;
        Table.say('連線中斷，重新連接中…');
        $('lobbyMsg').textContent = '連線中斷，重新連接中…';
      }
      r.timer = setTimeout(() => { if (room === r) connect(r); }, Math.min(8000, 500 * 2 ** r.tries++));
    };
  }
  // 手機由背景返回時立即重連，不等倒數
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !room || room.ws.readyState <= WebSocket.OPEN) return;
    clearTimeout(room.timer);
    connect(room);
  });

  /* ---------- 播放 ---------- */
  async function pump(r) {
    if (r.busy) return;
    r.busy = true;
    while (r.queue.length) {
      const m = r.queue.shift();
      if (m.status === 'lobby') lobby(m);
      else await table(r, m);
      if (room !== r) return;
      r.last = m;
    }
    r.busy = false;
  }

  async function table(r, m) {
    if ($('game').hidden) {
      Table.screen('game');
      onLeave('離開後由電腦代打，不能再回到這一局。', () => { send({ t: 'leave' }); store.del('room:' + r.code); exit(); });
    }
    const names = m.seats.map((s) => s.name);
    if (m.steps.length) {
      Table.cancel();
      r.asked = null;
      if ($('summary').open) $('summary').close();
    }
    for (const { e, view } of m.steps) {
      Table.render(view, { fx: e, seats: m.seats, turn: e.player === null ? [] : [e.player] });
      Table.say(Table.eventText(e, names));
      await wait(stepMs(e.name, r.queue.length > 1 ? 150 : 700)); // 落後太多時加速追上
      if (room !== r) return;
    }

    const left = Math.max(0, m.ms - (Date.now() - m.at));
    Table.render(m.view, { seats: m.seats, turn: m.waiting, picking: !!m.ask && m.ask.type === 'show' });
    if (m.end) return result(m, left);
    if (m.ask) {
      Table.say(m.ask.type === 'show' ? '選一張牌亮出來' : m.ask.type === 'bet' ? '輪到你下注' : '輪到你');
      if (r.asked === m.ask.id) return; // 同一題只是別人狀態有變，保留已選的加注
      r.asked = m.ask.id;
      Table.ask(m.ask, { ms: left }).then((reply) => {
        Table.say('');
        send({ t: 'play', id: m.ask.id, reply });
      });
      return;
    }
    Table.cancel();
    r.asked = null;
    const mine = m.seats.find((s) => s.id === m.you);
    Table.say(`等待${m.waiting.map((i) => names[i]).join('、')}`);
    if (mine.away) {
      $('controls').innerHTML = '<p>你已暫離，系統會自動過牌或棄牌</p><div class="acts"><button class="btn gold" id="back">我回來了</button></div>';
      $('back').onclick = () => send({ t: 'back' });
    }
  }

  function result(m, left) {
    Table.cancel();
    Table.say('');
    Table.summary(m.end);
    const next = $('next');
    if (m.status === 'over') {
      const host = m.host === m.you;
      next.disabled = !host;
      next.textContent = host ? '返回房間' : '等房主開新一局';
      next.onclick = () => send({ t: 'lobby' });
      return;
    }
    const people = m.seats.filter((s) => !s.cpu && s.on && !s.away);
    const ready = m.ready.includes(m.you);
    next.disabled = ready;
    next.textContent = ready ? `等其他人（${people.filter((s) => m.ready.includes(s.id)).length}／${people.length}）` : `下一輪（最多等 ${Math.ceil(left / 1000)} 秒）`;
    next.onclick = () => send({ t: 'ready' });
  }

  /* ---------- 大廳 ---------- */
  function lobby(m) {
    if ($('lobby').hidden) Table.screen('lobby');
    const host = m.host === m.you;
    $('roomCode').textContent = m.code;
    $('link').textContent = `${location.origin}${location.pathname}#${m.code}`;
    $('lobbyCount').textContent = `玩家 ${m.seats.length}／5`;
    $('lobbySeats').innerHTML = m.seats.map((s) => `<li><div class="mono" aria-hidden="true">${esc([...s.name].at(-1))}</div><div><b>${esc(s.name)}</b> <small>${[s.id === m.you && '你', s.id === m.host && '房主', s.cpu && '電腦', !s.on && '斷線'].filter(Boolean).join('・')}</small></div>${host && s.id !== m.you ? `<button class="btn" data-id="${s.id}" aria-label="移除${esc(s.name)}">移除</button>` : ''}</li>`).join('');
    $('addCpu').hidden = !host || m.seats.length >= 5;
    $('roomAnte').value = m.anteEvery;
    $('roomAnte').disabled = !host;
    $('roomStart').hidden = !host;
    $('roomStart').disabled = m.seats.length < 2;
    $('lobbyMsg').textContent = !host ? '等房主開始遊戲' : m.seats.length < 2 ? '把連結傳給朋友，或加一位電腦' : '';
  }
  $('lobbySeats').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) send({ t: 'remove', id: +b.dataset.id }); };
  $('addCpu').onclick = () => send({ t: 'addCpu' });
  $('roomAnte').onchange = (e) => send({ t: 'ante', every: +e.target.value });
  $('roomStart').onclick = () => send({ t: 'start' });
  $('lobbyLeave').onclick = () => { send({ t: 'leave' }); store.del('room:' + room.code); exit(); };
  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('link').textContent); $('copy').textContent = '已複製'; } catch { $('copy').textContent = '請手動複製下面的連結'; }
    setTimeout(() => { $('copy').textContent = '複製邀請連結'; }, 2000);
  };

  /* 只有連到自己的伺服器時才顯示網上對戰；直接開檔案時隱藏 */
  async function boot() {
    try {
      const r = await fetch('/api/ping');
      if (!(await r.json()).online) return;
    } catch { return; }
    $('online').hidden = false;
    const code = location.hash.slice(1).toUpperCase();
    if (!/^[A-Z2-9]{4}$/.test(code)) return;
    $('code').value = code;
    if (store.get('room:' + code)) enter(code, $('nick').value.trim() || undefined);
    else tell(`朋友邀請你加入 ${code}，輸入名字後按「入房」。`);
  }
  if (location.protocol.startsWith('http')) boot();
}
