/* NEH School Online — showcase page.
 * Talks to Cognito (sign up / sign in), the HTTP API at /api (same origin via CloudFront)
 * and the WebSocket API. No frameworks, no build step. */
(() => {
  'use strict';
  const cfg = window.NEH_CONFIG || {};
  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    session: loadSession(),
    me: null,
    shop: [],
    news: [],
    board: 'night1:speed',
    boards: {},
    saveVersion: null,
    ws: null,
    chat: [],
    online: null,
  };

  const INFRA = [
    ['Amazon Cognito', 'User Pool + app client + Pre Sign-Up trigger tự xác nhận; access token JWT.'],
    ['API Gateway (HTTP API)', 'REST /api/*, JWT authorizer, throttle 25 rps, access log JSON.'],
    ['API Gateway (WebSocket)', 'Kênh chat/presence; $connect có Lambda REQUEST authorizer.'],
    ['AWS Lambda', '24 hàm Node 22 arm64, esbuild bundle, X-Ray active.'],
    ['Amazon DynamoDB', '10 bảng on-demand: players, saves, inventory, shop, orders, leaderboard, chat (TTL), connections, news, stats.'],
    ['DynamoDB Streams', 'Orders stream → Lambda đếm đơn + metric tuỳ chỉnh.'],
    ['AWS Step Functions', 'Quy trình checkout: giữ kho → trừ tiền → cấp đồ → hoàn tất → phát sự kiện (có hoàn tiền khi lỗi).'],
    ['Amazon EventBridge', 'Bus riêng neh-school-events + rule fan-out + archive 7 ngày.'],
    ['EventBridge Scheduler', 'Xoay hàng tiệm 00:05, snapshot xếp hạng mỗi giờ, dọn dẹp mỗi tuần (giờ VN).'],
    ['Amazon SQS', 'Hàng đợi telemetry + DLQ; Lambda consumer.'],
    ['Amazon SNS', 'Topic cảnh báo: CloudWatch alarms + budget.'],
    ['Amazon S3', 'Bucket site tĩnh (private) + snapshot JSON; OAC.'],
    ['Amazon CloudFront', 'CDN cho trang + đưa /api/* về HTTP API cùng origin.'],
    ['AWS WAF', 'Managed rules (Common, KnownBadInputs) + rate limit 2000/phút.'],
    ['AWS X-Ray', 'Tracing cho Lambda + Step Functions.'],
    ['Amazon CloudWatch', 'Log group có retention, 5 alarm, dashboard, custom metric NEH/Shop + NEH/Game.'],
    ['AWS Secrets Manager', 'Khoá quản trị (x-admin-key) cho /api/admin/*.'],
    ['AWS Systems Manager', 'Parameter Store: cờ online, cấu hình, WS endpoint.'],
    ['AWS Budgets', 'Ngân sách tháng 10 USD, cảnh báo 50/80/100%.'],
    ['AWS IAM', '6 role tối thiểu quyền cho Lambda/Step Functions/Scheduler/API logs.'],
  ];

  // ---------- helpers ----------
  function loadSession() {
    try { return JSON.parse(localStorage.getItem('neh.session') || 'null'); } catch { return null; }
  }
  function saveSession(s) {
    state.session = s;
    if (s) localStorage.setItem('neh.session', JSON.stringify(s));
    else localStorage.removeItem('neh.session');
  }
  function toast(text, kind = '') {
    const box = el('toasts');
    const node = document.createElement('div');
    node.className = `toast ${kind}`;
    node.textContent = text;
    box.appendChild(node);
    setTimeout(() => node.remove(), 5200);
  }
  function setStatus(sel, text, ok) {
    const host = el(sel);
    if (!host) return;
    host.innerHTML = `<span class="dot ${ok ? 'ok' : ok === false ? 'bad' : ''}"></span><span>${esc(text)}</span>`;
  }

  async function cognito(target, payload) {
    const res = await fetch(`https://cognito-idp.${cfg.region}.amazonaws.com/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        'x-amz-target': `AWSCognitoIdentityProviderService.${target}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = String(data.__type || '').split('#').pop() || `HTTP ${res.status}`;
      const friendly = {
        UsernameExistsException: 'Tên này đã có người dùng.',
        NotAuthorizedException: 'Sai tên hoặc mật khẩu.',
        UserNotFoundException: 'Tài khoản không tồn tại.',
        InvalidPasswordException: 'Mật khẩu cần ít nhất 8 ký tự, có chữ thường và số.',
        InvalidParameterException: 'Tên chỉ gồm chữ, số và . _ - (3–32 ký tự).',
        TooManyRequestsException: 'Thử lại sau ít phút.',
      }[code] || `Lỗi Cognito: ${code}`;
      throw new Error(friendly);
    }
    return data;
  }

  async function api(path, { method = 'GET', body, auth = true } = {}) {
    const headers = { 'content-type': 'application/json' };
    if (auth && state.session?.accessToken) headers.authorization = `Bearer ${state.session.accessToken}`;
    const res = await fetch(cfg.apiBase + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401 && auth && state.session?.refreshToken && !path.includes('__retry')) {
      const ok = await refreshSession();
      if (ok) return api(path, { method, body, auth });
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    if (!res.ok) {
      const err = new Error(data.message || `HTTP ${res.status}`);
      err.code = data.error;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function refreshSession() {
    try {
      const data = await cognito('InitiateAuth', {
        AuthFlow: 'REFRESH_TOKEN_AUTH',
        ClientId: cfg.clientId,
        AuthParameters: { REFRESH_TOKEN: state.session.refreshToken },
      });
      const r = data.AuthenticationResult || {};
      saveSession({
        username: state.session.username,
        accessToken: r.AccessToken || state.session.accessToken,
        idToken: r.IdToken || state.session.idToken,
        refreshToken: state.session.refreshToken,
      });
      return true;
    } catch {
      saveSession(null);
      return false;
    }
  }

  // ---------- health ----------
  async function loadHealth() {
    try {
      const res = await fetch('/api/health');
      const data = await res.json();
      if (data.ok) setStatus('health-status', `online · ${cfg.region} · v${data.version}`, true);
      else setStatus('health-status', 'dịch vụ lỗi', false);
    } catch {
      setStatus('health-status', 'không kết nối được', false);
    }
  }

  // ---------- auth ----------
  function renderAuth() {
    const box = el('auth-view');
    if (state.session && state.me) {
      const p = state.me.player;
      box.innerHTML = `
        <div class="who">
          <div><strong>${esc(p.name)}</strong> <span class="muted">· mã học sinh <code>${esc(p.playerId.slice(0, 8))}</code></span></div>
          <div>Ví: <strong>${esc(p.money)}$</strong></div>
          <div class="muted">Túi: ${state.me.inventory.reduce((n, i) => n + i.qty, 0)} món</div>
        </div>
        <div class="row"><button class="ghost" id="logout-btn" type="button">Đăng xuất</button>
        <span class="muted">Phiên: Cognito access token (60 phút, tự làm mới).</span></div>`;
      el('logout-btn').onclick = () => { saveSession(null); state.me = null; closeWs(); renderAll(); };
      return;
    }
    box.innerHTML = `
      <div class="auth-row">
        <input id="auth-user" placeholder="Tên học sinh" autocomplete="username" maxlength="32">
        <input id="auth-pass" type="password" placeholder="Mật khẩu (8+ ký tự, có số)" autocomplete="current-password">
        <button id="signin-btn" type="button">Đăng nhập</button>
        <button id="signup-btn" class="ghost" type="button">Tạo tài khoản</button>
      </div>
      <div class="err" id="auth-err">Chưa đăng nhập — chỉ xem được tiệm, bảng tin, chat đọc và xếp hạng.</div>`;
    const err = (m) => { el('auth-err').textContent = m; };
    const run = async (signup) => {
      const username = el('auth-user').value.trim();
      const password = el('auth-pass').value;
      if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) return err('Tên 3–32 ký tự: chữ, số, . _ -');
      if (password.length < 8) return err('Mật khẩu ít nhất 8 ký tự.');
      try {
        await cognito('SignUp', { ClientId: cfg.clientId, Username: username, Password: password });
        const data = await cognito('InitiateAuth', {
          AuthFlow: 'USER_PASSWORD_AUTH',
          ClientId: cfg.clientId,
          AuthParameters: { USERNAME: username, PASSWORD: password },
        });
        const r = data.AuthenticationResult || {};
        saveSession({ username, accessToken: r.AccessToken, idToken: r.IdToken, refreshToken: r.RefreshToken });
        toast(signup ? `Đã tạo tài khoản ${username}` : `Chào ${username}`, 'good');
        await afterLogin();
      } catch (e) {
        err(e.message);
      }
    };
    el('signin-btn').onclick = () => run(false);
    el('signup-btn').onclick = () => run(true);
  }

  async function afterLogin() {
    state.me = await api('/me');
    state.saveVersion = null;
    await Promise.all([loadShop(), loadBoard(), loadNews()]);
    connectWs();
    renderAll();
  }

  // ---------- shop ----------
  async function loadShop() {
    try {
      const data = await api('/shop', { auth: false });
      state.shop = data.items || [];
      renderShop();
    } catch (e) { toast(`Không tải được tiệm: ${e.message}`, 'bad'); }
  }

  function renderShop() {
    const grid = el('shop-grid');
    grid.innerHTML = state.shop.map((it) => `
      <div class="item ${it.featured ? 'featured' : ''}">
        <div class="name"><span>${esc(it.name)}</span>${it.featured ? '<span class="tag">XOAY VÒNG −' + esc(it.discountPct) + '%</span>' : it.stock === 0 ? '<span class="tag">HẾT</span>' : ''}</div>
        <div class="desc">${esc(it.desc || '')}</div>
        <div class="price">${it.discountPct ? `<s>${esc(it.basePrice)}$</s>` : ''}${esc(it.price)}$ <span class="muted">· còn ${it.stock < 0 ? '∞' : esc(it.stock)}</span></div>
        <div class="buy">
          <input type="number" min="1" max="99" value="1" data-qty="${esc(it.id)}" aria-label="Số lượng ${esc(it.name)}">
          <button type="button" data-buy="${esc(it.id)}" ${it.stock === 0 ? 'disabled' : ''}>Mua</button>
        </div>
      </div>`).join('') || '<p class="muted">Tiệm chưa có hàng.</p>';
    grid.querySelectorAll('button[data-buy]').forEach((btn) => {
      btn.onclick = () => buy(btn.dataset.buy, btn);
    });
  }

  async function buy(itemId, btn) {
    if (!state.session) { toast('Đăng nhập trước đã.', 'bad'); return; }
    const qty = Number(document.querySelector(`input[data-qty="${CSS.escape(itemId)}"]`)?.value || 1);
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = 'Đang mua…';
    try {
      const order = await api('/shop/buy', { method: 'POST', body: { itemId, qty } });
      toast(`Đơn ${order.orderId.slice(0, 12)}… · ${order.total}$ đang xử lý (Step Functions)`, '');
      let status = 'PENDING';
      for (let i = 0; i < 20 && status === 'PENDING'; i += 1) {
        await sleep(900);
        const o = await api(`/orders/${encodeURIComponent(order.orderId)}`);
        status = o.status;
        if (status === 'FAILED') toast(`Đơn thất bại: ${o.failReason || 'không rõ'}`, 'bad');
        if (status === 'COMPLETED') toast(`Đã mua ${o.itemName} ×${o.qty} (−${o.total}$)`, 'good');
      }
      if (status === 'PENDING') toast('Đơn vẫn đang xử lý, thử tải lại sau.', '');
      state.me = await api('/me');
      await loadShop();
      renderAll();
    } catch (e) {
      toast(`Mua thất bại: ${e.message}`, 'bad');
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }

  // ---------- bag + save ----------
  function renderBag() {
    const host = el('bag-list');
    if (!state.me) { host.innerHTML = '<p class="muted">Đăng nhập để xem túi đồ.</p>'; return; }
    const inv = state.me.inventory;
    host.innerHTML = inv.length
      ? inv.map((i) => `<div class="entry"><div class="who">${esc(i.name || i.itemId)} <span class="muted">· ${esc(i.itemId)}</span></div><div class="val">×${esc(i.qty)}</div></div>`).join('')
      : '<p class="muted">Túi trống.</p>';
  }

  async function saveCloud() {
    if (!state.session) { toast('Đăng nhập trước đã.', 'bad'); return; }
    let save;
    try { save = JSON.parse(el('save-text').value); } catch { toast('JSON trong ô lưu không hợp lệ.', 'bad'); return; }
    try {
      const body = { save, chapter: save.chapter || null };
      if (state.saveVersion !== null) body.version = state.saveVersion;
      const data = await api('/me/save', { method: 'POST', body });
      state.saveVersion = data.version;
      el('save-status').textContent = `đã lưu · phiên bản ${data.version}`;
      toast(`Đã lưu tiến trình (phiên bản ${data.version})`, 'good');
    } catch (e) {
      if (e.code === 'VERSION_CONFLICT') el('save-status').textContent = 'xung đột phiên bản — tải lại rồi sửa';
      toast(`Lưu lỗi: ${e.message}`, 'bad');
    }
  }

  async function loadCloud() {
    if (!state.session) { toast('Đăng nhập trước đã.', 'bad'); return; }
    try {
      const data = await api('/me/save');
      state.saveVersion = data.version;
      if (data.save) el('save-text').value = JSON.stringify(data.save, null, 2);
      el('save-status').textContent = data.version ? `đã tải · phiên bản ${data.version}` : 'chưa có bản lưu';
    } catch (e) { toast(`Tải lỗi: ${e.message}`, 'bad'); }
  }

  // ---------- leaderboard ----------
  async function loadBoard() {
    try {
      const data = await api(`/leaderboard?board=${encodeURIComponent(state.board)}&limit=20`, { auth: false });
      state.boards = data.boards || state.boards;
      renderBoard(data.entries || []);
      const sel = el('board-select');
      const opts = Object.entries(state.boards).map(([k, v]) => `<option value="${esc(k)}" ${k === state.board ? 'selected' : ''}>${esc(v.label)}</option>`).join('');
      if (sel.innerHTML !== opts) sel.innerHTML = opts;
    } catch (e) { toast(`Không tải được xếp hạng: ${e.message}`, 'bad'); }
  }

  function renderBoard(entries) {
    const host = el('board-list');
    host.innerHTML = entries.length
      ? entries.map((e) => `<div class="entry"><div class="rank">#${esc(e.rank)}</div><div class="who">${esc(e.name)}</div><div class="val">${esc(e.score)} ${esc((state.boards[state.board] || {}).unit || '')}</div></div>`).join('')
      : '<p class="muted">Chưa ai có điểm trên bảng này.</p>';
  }

  async function submitScore() {
    if (!state.session) { toast('Đăng nhập trước đã.', 'bad'); return; }
    const score = Number(el('score-input').value);
    if (!Number.isInteger(score)) { toast('Điểm phải là số nguyên.', 'bad'); return; }
    try {
      const data = await api('/me/score', { method: 'POST', body: { board: state.board, score, meta: { source: 'web-showcase' } } });
      el('score-status').textContent = data.improved ? `kỷ lục mới · hạng ${data.rank}` : `chưa phá kỷ lục (tốt nhất ${data.best})`;
      await loadBoard();
    } catch (e) { toast(`Gửi điểm lỗi: ${e.message}`, 'bad'); }
  }

  // ---------- news ----------
  async function loadNews() {
    try {
      const data = await api('/news?limit=12', { auth: false });
      state.news = data.news || [];
      el('news-list').innerHTML = state.news.length
        ? state.news.map((n) => `<div class="news-item"><div class="meta">${esc(n.kind)} · ${esc(new Date(n.publishedAt).toLocaleString('vi-VN'))}</div><h3>${esc(n.title)}</h3><p>${esc(n.body)}</p></div>`).join('')
        : '<p class="muted">Bảng tin trống.</p>';
    } catch (e) { toast(`Không tải được bảng tin: ${e.message}`, 'bad'); }
  }

  // ---------- chat / websocket ----------
  function wsStatus(text, ok) {
    const node = el('ws-status');
    node.innerHTML = `<span class="dot ${ok ? 'ok' : ok === false ? 'bad' : ''}"></span> ${esc(text)}`;
  }

  function closeWs() {
    if (state.ws) {
      try { state.ws.onclose = null; state.ws.close(); } catch { /* ignore */ }
      state.ws = null;
    }
    wsStatus('chưa kết nối', null);
  }

  function connectWs() {
    closeWs();
    if (!state.session?.accessToken) return;
    wsStatus('đang kết nối…', null);
    const ws = new WebSocket(`${cfg.wsUrl}?token=${encodeURIComponent(state.session.accessToken)}`);
    state.ws = ws;
    ws.onopen = () => {
      wsStatus('đã kết nối', true);
      ws.send(JSON.stringify({ action: 'presence' }));
    };
    ws.onclose = () => { wsStatus('mất kết nối', false); if (state.ws === ws) state.ws = null; };
    ws.onerror = () => wsStatus('lỗi kết nối', false);
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'chat') {
        state.chat.push(msg);
        if (state.chat.length > 80) state.chat.shift();
        renderChat();
      } else if (msg.type === 'presence') {
        state.online = msg.online;
        renderChat();
      } else if (msg.type === 'order') {
        toast(`Đơn ${String(msg.orderId).slice(0, 12)}… hoàn tất: ${msg.itemName} ×${msg.qty}`, 'good');
      } else if (msg.type === 'shop_rotated') {
        toast(`Tiệm vừa xoay hàng: ${msg.name} −${msg.discountPct}%`, '');
        loadShop();
      } else if (msg.type === 'news') {
        toast(`Bảng tin mới: ${msg.title}`, '');
        loadNews();
      } else if (msg.type === 'error') {
        toast(msg.message || msg.error, 'bad');
      }
    };
  }

  async function loadChatHistory() {
    try {
      const data = await api('/chat?limit=40', { auth: false });
      state.chat = (data.messages || []).map((m) => ({ ...m, type: 'chat' }));
      renderChat();
    } catch { /* ignore */ }
  }

  function renderChat() {
    const log = el('chat-log');
    const lines = state.chat.map((m) => `<div class="chat-msg"><b>${esc(m.name)}</b>: ${esc(m.text)}<span class="ts">${esc(new Date(m.ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }))}</span></div>`);
    if (state.online !== null) lines.unshift(`<div class="muted">Đang online: ${esc(state.online)}</div>`);
    log.innerHTML = lines.join('') || '<p class="muted">Chưa có tin nhắn.</p>';
    log.scrollTop = log.scrollHeight;
  }

  function sendChat(ev) {
    ev.preventDefault();
    const input = el('chat-input');
    const text = input.value.trim();
    if (!text) return;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) { toast('Chưa kết nối chat — đăng nhập trước.', 'bad'); return; }
    state.ws.send(JSON.stringify({ action: 'chat', text }));
    input.value = '';
  }

  // ---------- infra ----------
  function renderInfra() {
    el('infra-grid').innerHTML = INFRA.map(([name, desc]) => `<div class="svc"><b>${esc(name)}</b><span>${esc(desc)}</span></div>`).join('');
  }

  // ---------- render ----------
  function renderAll() {
    renderAuth();
    renderShop();
    renderBag();
    renderChat();
  }

  // ---------- boot ----------
  async function boot() {
    renderInfra();
    el('shop-reload').onclick = loadShop;
    el('save-btn').onclick = saveCloud;
    el('load-btn').onclick = loadCloud;
    el('score-btn').onclick = submitScore;
    el('board-select').onchange = (e) => { state.board = e.target.value; loadBoard(); };
    el('chat-form').onsubmit = sendChat;

    await loadHealth();
    await Promise.all([loadShop(), loadNews(), loadBoard(), loadChatHistory()]);
    renderAll();

    if (state.session) {
      try {
        state.me = await api('/me');
        await loadBoard();
        connectWs();
        renderAll();
      } catch {
        saveSession(null);
        renderAuth();
      }
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
