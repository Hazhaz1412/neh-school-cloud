// End-to-end smoke test against the deployed NEH School Online stack.
// Usage: node backend/tools/smoke.mjs [siteUrl] [--no-aws]
// siteUrl defaults to the terraform output (or SMOKE_SITE_URL). AWS checks use the local profile.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { S3Client, HeadObjectCommand } from '@aws-sdk/client-s3';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-southeast-1';
const noAws = process.argv.includes('--no-aws');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));

let site = args[0] || process.env.SMOKE_SITE_URL || '';
if (!site) {
  site = execFileSync('terraform', ['-chdir=' + join(root, 'infra'), 'output', '-raw', 'site_url'], { encoding: 'utf8' }).trim();
}
site = site.replace(/\/$/, '');

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(ok, label, detail = '') {
  results.push({ ok, label, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
}

async function req(path, { method = 'GET', body, token, adminKey, expectJson = true } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (adminKey) headers['x-admin-key'] = adminKey;
  const res = await fetch(site + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  if (expectJson) { try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 200) }; } }
  return { status: res.status, data, text };
}

async function cognito(target, payload) {
  const res = await fetch(`https://cognito-idp.${region}.amazonaws.com/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${target}` },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.__type || data.message || `cognito ${res.status}`);
  return data;
}

function wsRoundTrip(wsUrl, token, text, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), timeoutMs);
    let stage = 'connecting';
    let ws;
    try {
      ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    } catch (e) {
      clearTimeout(timer); resolve({ ok: false, error: e.message }); return;
    }
    const finish = (out) => { clearTimeout(timer); try { ws.close(); } catch { /* ignore */ } resolve(out); };
    ws.onopen = () => {
      stage = 'chat';
      ws.send(JSON.stringify({ action: 'chat', text }));
    };
    ws.onerror = (e) => finish({ ok: false, error: `ws error ${e?.message || ''}` });
    ws.onclose = (e) => { if (stage !== 'done') finish({ ok: false, error: `closed ${e.code}` }); };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'chat' && msg.text === text) {
        stage = 'done';
        finish({ ok: true, echoed: msg });
      }
    };
  });
}

function todayVN() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

async function main() {
  console.log(`→ site: ${site}`);
  const runId = Math.random().toString(36).slice(2, 8);

  // 1. static page + config
  const index = await fetch(site + '/');
  check(index.status === 200, 'GET / → 200', `status ${index.status}`);
  const indexHtml = await index.text();
  check(indexHtml.includes('NEH SCHOOL'), 'index.html is the showcase page');
  const cfgRes = await fetch(site + '/config.js');
  const cfgText = await cfgRes.text();
  const pick = (k) => (cfgText.match(new RegExp(`${k}:\\s*"([^"]+)"`)) || [])[1];
  const cfg = {
    region: pick('region'), userPoolId: pick('userPoolId'), clientId: pick('clientId'),
    wsUrl: pick('wsUrl'), version: pick('version'),
  };
  check(!!(cfg.clientId && cfg.wsUrl), 'config.js has clientId + wsUrl', `client ${String(cfg.clientId).slice(0, 8)}…`);

  // 2. health
  const health = await req('/api/health');
  check(health.status === 200 && health.data?.ok === true, 'GET /api/health ok', `${health.data?.service} v${health.data?.version}`);
  const gameServer = await req('/api/server');
  check(gameServer.status === 200 && ['running', 'stopped', 'booting', 'stopping'].includes(gameServer.data?.state) && !!gameServer.data?.host, 'GET /api/server reports the EC2 game server', `${gameServer.data?.state} ${gameServer.data?.host}:${gameServer.data?.port}`);

  // 3. public catalogue / news / leaderboard
  const shop = await req('/api/shop');
  check(shop.status === 200 && Array.isArray(shop.data?.items) && shop.data.items.length >= 10, 'GET /api/shop has seed items', `${shop.data?.items?.length} items`);
  check(shop.data?.items?.filter((i) => i.kind === 'skin').length >= 6, 'shop has buyable skins', `${shop.data?.items?.filter((i) => i.kind === 'skin').length} skins`);
  const news = await req('/api/news');
  check(news.status === 200 && news.data?.news?.length >= 1, 'GET /api/news has items', `${news.data?.news?.length}`);
  const lb0 = await req('/api/leaderboard?board=night1:speed');
  check(lb0.status === 200 && Array.isArray(lb0.data?.entries), 'GET /api/leaderboard ok');
  const chat0 = await req('/api/chat');
  check(chat0.status === 200 && Array.isArray(chat0.data?.messages), 'GET /api/chat ok');

  // 4. unauthenticated /api/me must be rejected
  const anon = await req('/api/me');
  check(anon.status === 401, 'GET /api/me without token → 401', `status ${anon.status}`);

  // 5. sign up + sign in (Cognito)
  const username = `smk_${runId}`;
  const password = `NehPass${runId}x9`;
  await cognito('SignUp', { ClientId: cfg.clientId, Username: username, Password: password });
  const auth = await cognito('InitiateAuth', {
    AuthFlow: 'USER_PASSWORD_AUTH', ClientId: cfg.clientId, AuthParameters: { USERNAME: username, PASSWORD: password },
  });
  const token = auth.AuthenticationResult?.AccessToken;
  check(!!token, 'Cognito sign up + sign in → access token', username);

  // 6. /api/me creates the player
  const me1 = await req('/api/me', { token });
  check(me1.status === 200 && me1.data?.player?.money === 300, 'GET /api/me → new player with 300$', `money ${me1.data?.player?.money}`);
  const playerId = me1.data?.player?.playerId;

  // 7. cloud save + optimistic lock
  const save1 = await req('/api/me/save', { method: 'POST', token, body: { save: { chapter: 'night1', money: 280, gear: { torch: true } }, chapter: 'night1' } });
  check(save1.status === 200 && save1.data?.version === 1, 'POST /api/me/save → version 1', JSON.stringify(save1.data));
  const saveRead = await req('/api/me/save', { token });
  check(saveRead.status === 200 && saveRead.data?.save?.money === 280, 'GET /api/me/save returns stored save');
  const conflict = await req('/api/me/save', { method: 'POST', token, body: { version: 0, save: { chapter: 'stale' } } });
  check(conflict.status === 409 && conflict.data?.error === 'VERSION_CONFLICT', 'stale version → 409 VERSION_CONFLICT', `status ${conflict.status}`);

  // 8. buy flow through Step Functions
  const buy = await req('/api/shop/buy', { method: 'POST', token, body: { itemId: 'phan', qty: 2 } });
  check(buy.status === 202 && buy.data?.orderId, 'POST /api/shop/buy → 202 PENDING', buy.data?.orderId);
  let order = null;
  for (let i = 0; i < 25; i += 1) {
    await sleep(800);
    const o = await req(`/api/orders/${encodeURIComponent(buy.data.orderId)}`, { token });
    order = o.data;
    if (order?.status && order.status !== 'PENDING') break;
  }
  check(order?.status === 'COMPLETED', 'order reaches COMPLETED (Step Functions)', `status ${order?.status} ${order?.failReason || ''}`);
  const me2 = await req('/api/me', { token });
  const chalk = (me2.data?.inventory || []).find((i) => i.itemId === 'phan');
  check(me2.data?.player?.money === 280 && chalk?.qty === 2, 'wallet -20$ and inventory +2 Phấn', `money ${me2.data?.player?.money}, chalk ${chalk?.qty}`);

  // 9. insufficient funds → FAILED order (ConditionalCheckFailed → MarkFailed)
  const poor = await req('/api/shop/buy', { method: 'POST', token, body: { itemId: 'may-anh', qty: 9 } });
  let poorOrder = null;
  if (poor.status === 202) {
    for (let i = 0; i < 25; i += 1) {
      await sleep(800);
      const o = await req(`/api/orders/${encodeURIComponent(poor.data.orderId)}`, { token });
      poorOrder = o.data;
      if (poorOrder?.status && poorOrder.status !== 'PENDING') break;
    }
  }
  check(poorOrder?.status === 'FAILED' && poorOrder?.failReason === 'INSUFFICIENT_FUNDS', 'too expensive → FAILED INSUFFICIENT_FUNDS', `status ${poor.status} → ${poorOrder?.status}/${poorOrder?.failReason}`);
  const me3 = await req('/api/me', { token });
  check(me3.data?.player?.money === 280, 'wallet unchanged after failed order', `money ${me3.data?.player?.money}`);

  // 9b. skins: buy through Step Functions, equip, refuse unowned, then rename the player
  const skinBuy = await req('/api/shop/buy', { method: 'POST', token, body: { itemId: 'skin-hoc-tro', qty: 1 } });
  let skinOrder = null;
  for (let i = 0; i < 25; i += 1) {
    await sleep(800);
    const o = await req(`/api/orders/${encodeURIComponent(skinBuy.data?.orderId)}`, { token });
    skinOrder = o.data;
    if (skinOrder?.status && skinOrder.status !== 'PENDING') break;
  }
  check(skinOrder?.status === 'COMPLETED', 'skin purchase reaches COMPLETED', `status ${skinOrder?.status} ${skinOrder?.failReason || ''}`);
  const me4 = await req('/api/me', { token });
  const ownsSkin = (me4.data?.inventory || []).some((i) => i.itemId === 'skin-hoc-tro' && i.qty >= 1);
  check(me4.data?.player?.money === 160 && ownsSkin && me4.data?.player?.equippedSkin === 'skin-mac-dinh', 'wallet -120$, skin in inventory, default skin equipped', `money ${me4.data?.player?.money}`);
  const equip = await req('/api/me/equip', { method: 'POST', token, body: { itemId: 'skin-hoc-tro' } });
  check(equip.status === 200 && equip.data?.equippedSkin === 'skin-hoc-tro', 'POST /api/me/equip → wears the bought skin');
  const me5 = await req('/api/me', { token });
  check(me5.data?.player?.equippedSkin === 'skin-hoc-tro', 'GET /api/me keeps the equipped skin');
  const unowned = await req('/api/me/equip', { method: 'POST', token, body: { itemId: 'skin-tham-tu' } });
  check(unowned.status === 403 && unowned.data?.error === 'NOT_OWNED', 'equipping an unowned skin → 403 NOT_OWNED', `status ${unowned.status}`);
  const equipDefault = await req('/api/me/equip', { method: 'POST', token, body: { itemId: 'skin-mac-dinh' } });
  check(equipDefault.status === 200 && equipDefault.data?.equippedSkin === 'skin-mac-dinh', 'free default skin can always be worn');
  const rename = await req('/api/me/profile', { method: 'POST', token, body: { name: ` Học Sinh ${runId} ` } });
  check(rename.status === 200 && rename.data?.name === `Học Sinh ${runId}`, 'POST /api/me/profile renames the player', rename.data?.name);
  const badName = await req('/api/me/profile', { method: 'POST', token, body: { name: 'x' } });
  check(badName.status === 400 && badName.data?.error === 'BAD_NAME', 'too-short name → 400 BAD_NAME', `status ${badName.status}`);
  const me6 = await req('/api/me', { token });
  check(me6.data?.player?.name === `Học Sinh ${runId}`, 'GET /api/me returns the new name');

  // 10. leaderboard submit + read
  const score = 100 + Math.floor(Math.random() * 50);
  const sub = await req('/api/me/score', { method: 'POST', token, body: { board: 'night0:speed', score, meta: { run: runId } } });
  check(sub.status === 200 && sub.data?.improved === true && sub.data?.rank >= 1, 'POST /api/me/score → improved + rank', `score ${score} rank ${sub.data?.rank}`);
  const worse = await req('/api/me/score', { method: 'POST', token, body: { board: 'night0:speed', score: score + 50 } });
  check(worse.status === 200 && worse.data?.improved === false, 'worse score is rejected (keeps best)');
  const lb = await req('/api/leaderboard?board=night0:speed');
  check((lb.data?.entries || []).some((e) => e.name === username && e.score === score), 'leaderboard shows the new entry');

  // 11. websocket chat + presence
  const ws = await wsRoundTrip(cfg.wsUrl, token, `chào từ smoke ${runId}`);
  check(ws.ok, 'WebSocket connect (authorizer) + chat broadcast', ws.error || 'echoed');
  const pres = await req('/api/presence');
  check(pres.status === 200, 'GET /api/presence ok', `online ${pres.data?.online}`);
  const chat1 = await req('/api/chat');
  check((chat1.data?.messages || []).some((m) => m.text === `chào từ smoke ${runId}`), 'chat history stored the message');

  // 12. telemetry → SQS → Lambda → DynamoDB
  const tel = await req('/api/telemetry', { method: 'POST', body: { event: 'smoke_test', data: { runId }, clientTime: new Date().toISOString() } });
  check(tel.status === 202, 'POST /api/telemetry → 202 queued');

  if (!noAws) {
    let stat = null;
    for (let i = 0; i < 20; i += 1) {
      await sleep(1000);
      const got = await ddb.send(new GetCommand({ TableName: 'neh-stats', Key: { metric: 'event:smoke_test', day: todayVN() } }));
      stat = got.Item;
      if (stat?.count >= 1) break;
    }
    check((stat?.count || 0) >= 1, 'telemetry landed in DynamoDB Stats via SQS+Lambda', `count ${stat?.count}`);
    const ordStat = await ddb.send(new GetCommand({ TableName: 'neh-stats', Key: { metric: 'orders_completed', day: todayVN() } }));
    check((ordStat.Item?.count || 0) >= 1, 'orders_stream counted completed orders', `count ${ordStat.Item?.count}`);

    // 13. admin API (x-admin-key from Secrets Manager)
    const sm = new SecretsManagerClient({ region });
    const secret = await sm.send(new GetSecretValueCommand({ SecretId: 'neh-school/admin' }));
    const adminKey = JSON.parse(secret.SecretString).adminKey;
    const badAdmin = await req('/api/admin/news', { method: 'POST', body: { title: 'x', body: 'y' }, adminKey: 'wrong' });
    check(badAdmin.status === 401, 'admin API rejects a wrong key', `status ${badAdmin.status}`);
    const restock = await req('/api/admin/restock', { method: 'POST', adminKey, body: { itemId: 'tram-sac', stock: 5 } });
    check(restock.status === 200 && restock.data?.item?.stock === 5, 'admin restock updates DynamoDB stock');
    const publish = await req('/api/admin/news', { method: 'POST', adminKey, body: { title: `Tin thử ${runId}`, body: 'Bảng tin do smoke test đăng.', kind: 'tin' } });
    check(publish.status === 200 && publish.data?.newsId, 'admin news → DynamoDB + EventBridge', publish.data?.newsId);
    const news2 = await req('/api/news');
    check((news2.data?.news || []).some((n) => n.title === `Tin thử ${runId}`), 'new item appears in GET /api/news');

    // 14. snapshot job → S3 + CloudFront invalidation
    const lambda = new LambdaClient({ region });
    await lambda.send(new InvokeCommand({ FunctionName: 'neh-school-job-snapshot', Payload: Buffer.from('{}') }));
    await sleep(1500);
    const s3 = new S3Client({ region });
    let snap = null;
    for (let i = 0; i < 15; i += 1) {
      try {
        snap = await s3.send(new HeadObjectCommand({ Bucket: process.env.SITE_BUCKET || 'neh-school-site-227281812960', Key: 'snapshots/leaderboard.json' }));
        break;
      } catch { await sleep(1000); }
    }
    check(!!snap, 'job-snapshot wrote snapshots/leaderboard.json to S3', snap ? `${snap.ContentLength} bytes` : 'missing');
    const snapHttp = await fetch(site + '/snapshots/leaderboard.json');
    check(snapHttp.status === 200, 'snapshot is served through CloudFront', `status ${snapHttp.status}`);
  }

  // summary
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log('FAILED:');
    for (const f of failed) console.log(` - ${f.label} ${f.detail}`);
    process.exitCode = 1;
  }
  console.log(`player ${username} (${playerId})`);
}

main().catch((err) => { console.error('smoke crashed:', err); process.exitCode = 1; });
