// neh-player — authenticated player microservice on EKS Auto Mode. Verifies Cognito access tokens
// with the JWKS (no shared secret), then reads/writes the same DynamoDB tables as the Lambda API:
// GET /me, POST /equip, POST /profile, GET /health, GET /work (CPU loop for the HPA check).
import http from 'node:http';
import os from 'node:os';
import crypto from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { CognitoJwtVerifier } from 'aws-jwt-verify';

const REGION = process.env.APP_REGION || process.env.AWS_REGION || 'ap-southeast-1';
const TABLE = {
  players: process.env.TABLE_PLAYERS || 'neh-players',
  inventory: process.env.TABLE_INVENTORY || 'neh-inventory',
  shop: process.env.TABLE_SHOP || 'neh-shop-items',
  leaderboard: process.env.TABLE_LEADERBOARD || 'neh-leaderboard',
};
const DEFAULT_SKIN = 'skin-mac-dinh';
const START_MONEY = 300;
const POD = os.hostname();
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }), {
  marshallOptions: { removeUndefinedValues: true },
});
const verifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID,
  clientId: process.env.CLIENT_ID,
  tokenUse: 'access',
});

function cleanDisplayName(name) {
  if (typeof name !== 'string') return 'Học sinh';
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f<>"&]/g, '').trim().slice(0, 40);
  return cleaned.length ? cleaned : 'Học sinh';
}

function send(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-neh-pod': POD,
    'x-served-by': 'neh-player',
  });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 65536) req.destroy();
    });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(raw || '{}');
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

async function auth(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  try {
    const payload = await verifier.verify(token);
    return { sub: payload.sub, name: payload['cognito:username'] || payload.username || payload.sub };
  } catch {
    return null;
  }
}

async function ensurePlayer(claim) {
  const { Item } = await ddb.send(new GetCommand({ TableName: TABLE.players, Key: { playerId: claim.sub } }));
  if (Item) return Item;
  const now = new Date().toISOString();
  const player = {
    playerId: claim.sub,
    name: cleanDisplayName(claim.name),
    handle: `hocsinh-${claim.sub.slice(0, 6)}`,
    money: START_MONEY,
    equippedSkin: DEFAULT_SKIN,
    best: {},
    createdAt: now,
    updatedAt: now,
  };
  try {
    await ddb.send(new PutCommand({
      TableName: TABLE.players,
      Item: player,
      ConditionExpression: 'attribute_not_exists(playerId)',
    }));
    return player;
  } catch (err) {
    if (err?.name !== 'ConditionalCheckFailedException') throw err;
    const { Item: again } = await ddb.send(new GetCommand({ TableName: TABLE.players, Key: { playerId: claim.sub } }));
    return again ?? player;
  }
}

function playerView(player) {
  return {
    playerId: player.playerId,
    name: player.name,
    handle: player.handle,
    money: player.money,
    equippedSkin: player.equippedSkin ?? DEFAULT_SKIN,
    best: player.best ?? {},
    createdAt: player.createdAt,
    updatedAt: player.updatedAt,
  };
}

async function work(rounds) {
  const t0 = Date.now();
  let hash = crypto.createHash('sha256');
  for (let i = 0; i < rounds; i += 1) {
    hash.update(`neh-${i}`);
    if (i % 5000 === 0) hash = crypto.createHash('sha256').update(hash.digest());
    // Yield every 10k rounds so health/readiness probes keep answering while the pod is under load.
    if (i > 0 && i % 10000 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  const digest = hash.digest('hex').slice(0, 16);
  return { ok: true, rounds, ms: Date.now() - t0, digest, pod: POD };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') {
      return send(res, 200, {
        ok: true, service: 'neh-player', pod: POD, region: REGION,
        uptimeSeconds: Math.round(process.uptime()), time: new Date().toISOString(),
      });
    }
    if (url.pathname === '/work' && req.method === 'GET') {
      const rounds = Math.min(2000000, Math.max(1, Number(url.searchParams.get('rounds')) || 200000));
      return send(res, 200, await work(rounds));
    }
    const claim = await auth(req);
    if (!claim) {
      return send(res, 401, { error: 'UNAUTHENTICATED', message: 'Cần token Cognito hợp lệ.' });
    }
    const player = await ensurePlayer(claim);

    if (url.pathname === '/me' && req.method === 'GET') {
      const { Items = [] } = await ddb.send(new QueryCommand({
        TableName: TABLE.inventory,
        KeyConditionExpression: 'playerId = :p',
        ExpressionAttributeValues: { ':p': claim.sub },
      }));
      const { Items: scores = [] } = await ddb.send(new QueryCommand({
        TableName: TABLE.leaderboard,
        IndexName: 'byPlayer',
        KeyConditionExpression: 'playerId = :p',
        ExpressionAttributeValues: { ':p': claim.sub },
      }));
      return send(res, 200, {
        player: playerView(player),
        inventory: Items.map((i) => ({ itemId: i.itemId, name: i.name, kind: i.kind ?? null, qty: i.qty, updatedAt: i.updatedAt })),
        scores: scores.map((s) => ({ board: s.board, score: s.score, updatedAt: s.updatedAt })),
        servedBy: POD,
        serverTime: new Date().toISOString(),
      });
    }

    if (url.pathname === '/equip' && req.method === 'POST') {
      const body = await readJson(req);
      if (body === null) return send(res, 400, { error: 'BAD_JSON', message: 'Thân yêu cầu không phải JSON hợp lệ.' });
      const itemId = String(body.itemId ?? '').trim();
      if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(itemId)) return send(res, 400, { error: 'BAD_SKIN', message: 'Mã trang phục không hợp lệ.' });
      if (itemId !== DEFAULT_SKIN) {
        const { Item: item } = await ddb.send(new GetCommand({ TableName: TABLE.shop, Key: { itemId } }));
        if (!item || item.kind !== 'skin') return send(res, 404, { error: 'NOT_A_SKIN', message: 'Món này không phải trang phục.' });
        const { Item: owned } = await ddb.send(new GetCommand({ TableName: TABLE.inventory, Key: { playerId: claim.sub, itemId } }));
        if (!owned || Number(owned.qty ?? 0) < 1) return send(res, 403, { error: 'NOT_OWNED', message: 'Bạn chưa mua trang phục này.' });
      }
      await ddb.send(new UpdateCommand({
        TableName: TABLE.players,
        Key: { playerId: claim.sub },
        UpdateExpression: 'SET equippedSkin = :s, updatedAt = :u',
        ExpressionAttributeValues: { ':s': itemId, ':u': new Date().toISOString() },
      }));
      return send(res, 200, { ok: true, equippedSkin: itemId, servedBy: POD });
    }

    if (url.pathname === '/profile' && req.method === 'POST') {
      const body = await readJson(req);
      if (body === null) return send(res, 400, { error: 'BAD_JSON', message: 'Thân yêu cầu không phải JSON hợp lệ.' });
      const raw = String(body.name ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
      if (raw.length < 2 || raw.length > 24) return send(res, 400, { error: 'BAD_NAME', message: 'Tên cần từ 2 đến 24 ký tự.' });
      const display = cleanDisplayName(raw);
      if (display.length < 2) return send(res, 400, { error: 'BAD_NAME', message: 'Tên cần từ 2 đến 24 ký tự.' });
      await ddb.send(new UpdateCommand({
        TableName: TABLE.players,
        Key: { playerId: claim.sub },
        UpdateExpression: 'SET #n = :n, updatedAt = :u',
        ExpressionAttributeNames: { '#n': 'name' },
        ExpressionAttributeValues: { ':n': display, ':u': new Date().toISOString() },
      }));
      return send(res, 200, { ok: true, name: display, servedBy: POD });
    }

    send(res, 404, { error: 'NOT_FOUND', message: 'Đường dẫn không tồn tại.' });
  } catch (err) {
    send(res, 500, { error: 'INTERNAL', message: String(err?.message || err) });
  }
});

const port = Number(process.env.PORT || 8080);
server.listen(port, '0.0.0.0', () => {
  console.log(`neh-player listening on :${port} (pod ${POD}, region ${REGION})`);
});
