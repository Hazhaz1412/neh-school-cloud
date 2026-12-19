// Smoke test for the EKS microservices (neh-catalog + neh-player) over their public NLBs.
// Usage: NEH_EKS_CATALOG_URL=http://... NEH_EKS_PLAYER_URL=http://... node backend/tools/eks_smoke.mjs
const CATALOG = (process.env.NEH_EKS_CATALOG_URL || '').replace(/\/$/, '');
const PLAYER = (process.env.NEH_EKS_PLAYER_URL || '').replace(/\/$/, '');
const SITE = (process.env.NEH_SITE_URL || 'https://d1wjup3gcbd6an.cloudfront.net').replace(/\/$/, '');
const REGION = process.env.AWS_DEFAULT_REGION || 'ap-southeast-1';
if (!CATALOG || !PLAYER) {
  console.error('set NEH_EKS_CATALOG_URL and NEH_EKS_PLAYER_URL (source /tmp/neh_eks_urls.env)');
  process.exit(2);
}

const results = [];
function check(ok, label, detail = '') {
  results.push({ ok, label, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
}

async function req(base, path, { method = 'GET', body, token } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 200) }; }
  return { status: res.status, data, pod: res.headers.get('x-neh-pod') || '' };
}

async function cognito(target, payload) {
  const res = await fetch(`https://cognito-idp.${REGION}.amazonaws.com/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${target}` },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.__type || data.message || `cognito ${res.status}`);
  return data;
}

async function main() {
  console.log(`catalog: ${CATALOG}\nplayer:  ${PLAYER}\n`);
  const h = await req(CATALOG, '/health');
  check(h.status === 200 && h.data?.ok === true && h.data?.service === 'neh-catalog', 'catalog /health ok', `pod ${h.data?.pod || h.pod}`);
  const hp = await req(PLAYER, '/health');
  check(hp.status === 200 && hp.data?.ok === true && hp.data?.service === 'neh-player', 'player /health ok', `pod ${hp.data?.pod || hp.pod}`);

  const shop = await req(CATALOG, '/shop');
  const skins = (shop.data?.items || []).filter((i) => i.kind === 'skin');
  check(shop.status === 200 && (shop.data?.items || []).length >= 18, 'catalog /shop reads DynamoDB', `${shop.data?.items?.length} items, pod ${shop.data?.servedBy}`);
  check(skins.length >= 6, 'catalog /shop has 6 skins', `${skins.length}`);
  const lb = await req(CATALOG, '/leaderboard?board=night1:speed');
  check(lb.status === 200 && Array.isArray(lb.data?.entries), 'catalog /leaderboard reads DynamoDB', `${lb.data?.entries?.length} entries`);
  const rooms = await req(CATALOG, '/rooms');
  check(rooms.status === 200 && Array.isArray(rooms.data?.rooms), 'catalog /rooms reads DynamoDB', `${rooms.data?.rooms?.length} open`);
  const work = await req(CATALOG, '/work?rounds=50000');
  check(work.status === 200 && work.data?.ok === true, 'catalog /work CPU endpoint', `${work.data?.rounds} rounds in ${work.data?.ms} ms`);

  const cfg = await (await fetch(SITE + '/config.js')).text();
  const clientId = (cfg.match(/clientId:\s*"([^"]+)"/) || [])[1];
  const anon = await req(PLAYER, '/me');
  check(anon.status === 401, 'player /me without token → 401', `status ${anon.status}`);

  const run = Math.random().toString(36).slice(2, 8);
  const username = `eks_${run}`;
  const password = `NehPass${run}x9`;
  await cognito('SignUp', { ClientId: clientId, Username: username, Password: password });
  const auth = await cognito('InitiateAuth', {
    AuthFlow: 'USER_PASSWORD_AUTH', ClientId: clientId, AuthParameters: { USERNAME: username, PASSWORD: password },
  });
  const token = auth.AuthenticationResult?.AccessToken;
  check(!!token, 'Cognito sign-up + sign-in for the player microservice', username);
  const me = await req(PLAYER, '/me', { token });
  check(me.status === 200 && me.data?.player?.money === 300 && me.data?.player?.equippedSkin === 'skin-mac-dinh', 'player GET /me (JWT verified via JWKS) → new player 300$', `pod ${me.data?.servedBy || me.pod}`);
  const rename = await req(PLAYER, '/profile', { method: 'POST', token, body: { name: ` EKS ${run} ` } });
  check(rename.status === 200 && rename.data?.name === `EKS ${run}`, 'player POST /profile renames', rename.data?.name);
  const equip = await req(PLAYER, '/equip', { method: 'POST', token, body: { itemId: 'skin-mac-dinh' } });
  check(equip.status === 200 && equip.data?.equippedSkin === 'skin-mac-dinh', 'player POST /equip default skin');
  const unowned = await req(PLAYER, '/equip', { method: 'POST', token, body: { itemId: 'skin-tham-tu' } });
  check(unowned.status === 403 && unowned.data?.error === 'NOT_OWNED', 'player POST /equip unowned → 403 NOT_OWNED', `status ${unowned.status}`);
  const me2 = await req(PLAYER, '/me', { token });
  check(me2.data?.player?.name === `EKS ${run}`, 'player GET /me shows the renamed player');

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    for (const f of failed) console.log(` - ${f.label} ${f.detail}`);
    process.exitCode = 1;
  }
}

main().catch((err) => { console.error('eks smoke crashed:', err); process.exitCode = 1; });
