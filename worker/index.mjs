import { DurableObject } from 'cloudflare:workers';
import { Table, secureRandom } from './table.mjs';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆的 I O 0 1
const KEEP_MS = 12 * 3600_000; // 無人連線後保留多久
const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/ping') return json({ online: true });

    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      if (!sameOrigin(request, url)) return json({ error: 'origin' }, 403);
      const key = request.headers.get('cf-connecting-ip') || 'local';
      if (!(await env.CREATE_LIMIT.limit({ key })).success) return json({ error: 'limit' }, 429);
      for (let i = 0; i < 8; i++) {
        const code = Array.from({ length: 4 }, () => LETTERS[Math.floor(secureRandom() * LETTERS.length)]).join('');
        if (await env.ROOMS.getByName(code).create(code)) return json({ code });
      }
      return json({ error: 'busy' }, 503);
    }

    const m = url.pathname.match(/^\/api\/rooms\/([A-Z2-9]{4})\/ws$/);
    if (m) {
      if (request.headers.get('upgrade') !== 'websocket') return json({ error: 'upgrade' }, 426);
      if (!sameOrigin(request, url)) return json({ error: 'origin' }, 403);
      return env.ROOMS.getByName(m[1]).fetch(request);
    }
    return json({ error: 'not found' }, 404);
  },
};

function sameOrigin(request, url) {
  try { return new URL(request.headers.get('origin')).host === url.host; } catch { return false; }
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const state = await ctx.storage.get('room');
      if (!state) return;
      this.table = new Table(state);
      this.refresh();
    });
  }

  async create(code) {
    if (this.table) return false;
    this.table = Table.create(code);
    await this.commit();
    return true;
  }

  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    if (!this.table) this.reject(server, 'missing');
    return new Response(null, { status: 101, webSocket: client });
  }

  reject(ws, code) {
    ws.send(JSON.stringify({ t: 'error', code }));
    ws.close(4000, code);
  }

  sockets(except) {
    return this.ctx.getWebSockets().filter((ws) => ws !== except && ws.readyState === WebSocket.OPEN && ws.deserializeAttachment());
  }

  refresh(except) {
    this.table.connected = new Set(this.sockets(except).map((ws) => ws.deserializeAttachment()));
  }

  async webSocketMessage(ws, text) {
    if (!this.table) return this.reject(ws, 'missing');
    if (typeof text !== 'string' || text.length > 500) return;
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object') return;
    const id = ws.deserializeAttachment();
    if (!id) return this.hello(ws, m);
    this.table.handle(id, m);
    if (m.t === 'leave') {
      ws.serializeAttachment(null);
      ws.close(1000, 'left');
    }
    // 被房主移除的人
    for (const s of this.sockets()) {
      if (this.table.seat(s.deserializeAttachment())) continue;
      s.serializeAttachment(null);
      this.reject(s, 'removed');
    }
    await this.commit();
  }

  async hello(ws, m) {
    if (m.t !== 'hello') return;
    let seat = this.table.byToken(m.token);
    if (!seat) {
      if (typeof m.name !== 'string') return this.reject(ws, this.table.s.status === 'lobby' ? 'name' : 'started');
      const r = this.table.join(m.name);
      if (r.error) return this.reject(ws, r.error);
      seat = r.seat;
    }
    for (const old of this.sockets()) { // 同一座位在別處重開：以新的為準
      if (old.deserializeAttachment() !== seat.id) continue;
      old.serializeAttachment(null);
      this.reject(old, 'elsewhere');
    }
    const wasEmpty = this.sockets().length === 0;
    ws.serializeAttachment(seat.id);
    seat.away = false;
    this.refresh();
    if (wasEmpty && this.table.pending) this.table.setDeadline(); // 全員離線時暫停，回來才重新計時
    ws.send(JSON.stringify({ t: 'seat', token: seat.token, id: seat.id }));
    await this.commit();
  }

  async webSocketClose(ws) { await this.gone(ws); }
  async webSocketError(ws) { await this.gone(ws); }
  async gone(ws) {
    if (!this.table || !ws.deserializeAttachment()) return;
    ws.serializeAttachment(null);
    this.refresh(ws);
    this.table.poke();
    await this.commit(ws);
  }

  async alarm() {
    if (!this.table) return;
    this.refresh();
    if (!this.table.connected.size) {
      this.table = null;
      await this.ctx.storage.deleteAll();
      return;
    }
    this.table.tick();
    await this.commit();
  }

  /** 存檔、設定下次鬧鐘，再把各自能看的內容送給每個人。 */
  async commit(except) {
    this.refresh(except);
    const steps = this.table.takeSteps();
    const { deadline } = this.table.s;
    this.ctx.storage.put('room', this.table.toJSON());
    if (!this.table.connected.size) this.ctx.storage.setAlarm(Date.now() + KEEP_MS);
    else if (deadline) this.ctx.storage.setAlarm(deadline);
    else this.ctx.storage.deleteAlarm();
    for (const ws of this.sockets(except)) {
      try { ws.send(JSON.stringify(this.table.message(ws.deserializeAttachment(), steps))); } catch { /* 已斷線，close 事件會處理 */ }
    }
  }
}
