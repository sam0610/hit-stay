# hit-stay

《魔鬼的計謀》第三季「Hit, Stay」玩法的網頁版（粉絲自製，非官方）。2–5 人，可與電腦玩、共用一部機，或開房網上對戰。

- 單機：直接用瀏覽器開啟 `public/index.html`。鍵盤 `H` Hit、`S` Stay。
- 網上對戰（本機）：`npm install`、`npm run dev`，開啟 http://localhost:8787
- 測試：`npm test`
- 部署：`npx wrangler deploy`（先登入 Cloudflare）

## 結構

- `public/engine.js`：規則、電腦玩家，以及「每人能看到什麼」（`viewOf`），前後端共用
- `public/table.js`：牌桌畫面；`app.js`：開始頁與單機；`online.js`：連線端
- `worker/table.mjs`：一間房的邏輯（座位、時限、代打、重播），不依賴 Cloudflare
- `worker/index.mjs`：Cloudflare Worker 與 Durable Object，每間房一個

洗牌與擲骰都在伺服器進行，別人的底牌不會傳到瀏覽器。時限 30 秒，超時自動過牌或棄牌；無人連線的房間保留 12 小時。
