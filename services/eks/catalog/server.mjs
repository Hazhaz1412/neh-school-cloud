// neh-catalog — read-only microservice on EKS Auto Mode. Serves the same shop/leaderboard/rooms
// data the Lambda handlers read from DynamoDB, plus a small CPU loop (/work) used to exercise
// the HorizontalPodAutoscaler during the autoscaling check.
import http from 'node:http';
import os from 'node:os';
import crypto from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';

const REGION = process.env.APP_REGION || process.env.AWS_REGION || 'ap-southeast-1';
const TABLE = {
  shop: process.env.TABLE_SHOP || 'neh-shop-items',
  leaderboard: process.env.TABLE_LEADERBOARD || 'neh-leaderboard',
  rooms: process.env.TABLE_ROOMS || 'neh-rooms',
  stats: process.env.TABLE_STATS || 'neh-stats',
};
const BOARDS = {
  'night1:speed': { label: 'Đêm 1 — thoát nhanh nhất', unit: 'giây', lowerIsBetter: true },
  'night0:speed': { label: 'Đêm 0 — thoát nhanh nhất', unit: 'giây', lowerIsBetter: true },
  'chess:wins': { label: 'Cờ vua — số ván thắng', unit: 'ván', lowerIsBetter: false },
  'caro:wins': { label: 'Caro — số ván thắng', unit: 'ván', lowerIsBetter: false },
};
const POD = os.hostname();
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }), {
  marshallOptions: { removeUndefinedValues: true },
});

function effectivePrice(price, discountPct) {
  const p = Number(price) || 0;
  const d = Math.min(100, Math.max(0, Number(discountPct) || 0));
  return Math.round((p * (100 - d)) / 100);
}

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-neh-pod': POD,
    'x-served-by': 'neh-catalog',
  });
  res.end(text);
}

async function shop() {
  const { Items = [] } = await ddb.send(new ScanCommand({ TableName: TABLE.shop, ConsistentRead: true }));
  const items = Items.map((it) => ({
    id: it.itemId,
    name: it.name,
    desc: it.desc,
    kind: it.kind,
    slot: it.slot ?? null,
    basePrice: it.price,
    discountPct: it.discountPct ?? 0,
    price: effectivePrice(it.price, it.discountPct ?? 0),
    stock: it.stock ?? -1,
    featured: it.featured === true,
    rotation: it.rotation === true,
    updatedAt: it.updatedAt ?? null,
  })).sort((a, b) => {
    if (a.featured !== b.featured) return a.featured ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });
  return { items, count: items.length, servedBy: POD, serverTime: new Date().toISOString() };
}

async function leaderboard(board, limit) {
  const { Items = [] } = await ddb.send(new QueryCommand({
    TableName: TABLE.leaderboard,
    KeyConditionExpression: 'board = :b',
    ExpressionAttributeValues: { ':b': board },
    ScanIndexForward: true,
    Limit: limit,
  }));
  return {
    board,
    boards: Object.fromEntries(Object.entries(BOARDS).map(([k, v]) => [k, { label: v.label, unit: v.unit }])),
    entries: Items.map((it, index) => ({
      rank: index + 1,
      name: it.name,
      score: it.score,
      meta: it.meta ?? null,
      updatedAt: it.updatedAt,
    })),
    servedBy: POD,
    generatedAt: new Date().toISOString(),
  };
}

async function rooms() {
  const { Items = [] } = await ddb.send(new ScanCommand({
    TableName: TABLE.rooms,
    FilterExpression: '#s = :open',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':open': 'OPEN' },
  }));
  return {
    rooms: Items
      .filter((r) => (r.members ?? []).length < r.maxPlayers)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 20)
      .map((r) => ({
        code: r.roomId,
        title: r.title,
        hostName: r.hostName,
        status: r.status,
        maxPlayers: r.maxPlayers,
        players: (r.members ?? []).length,
        createdAt: r.createdAt,
      })),
    servedBy: POD,
    serverTime: new Date().toISOString(),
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
        ok: true, service: 'neh-catalog', pod: POD, region: REGION,
        uptimeSeconds: Math.round(process.uptime()), time: new Date().toISOString(),
      });
    }
    if (url.pathname === '/' ) {
      return send(res, 200, {
        service: 'neh-catalog', pod: POD,
        endpoints: ['/health', '/shop', '/leaderboard?board=night1:speed', '/rooms', '/work?rounds=200000'],
      });
    }
    if (url.pathname === '/shop' && req.method === 'GET') return send(res, 200, await shop());
    if (url.pathname === '/leaderboard' && req.method === 'GET') {
      const board = url.searchParams.get('board') || 'night1:speed';
      if (!BOARDS[board]) return send(res, 400, { error: 'UNKNOWN_BOARD', message: 'Bảng xếp hạng không tồn tại.', boards: Object.keys(BOARDS) });
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20));
      return send(res, 200, await leaderboard(board, limit));
    }
    if (url.pathname === '/rooms' && req.method === 'GET') return send(res, 200, await rooms());
    if (url.pathname === '/work' && req.method === 'GET') {
      const rounds = Math.min(2000000, Math.max(1, Number(url.searchParams.get('rounds')) || 200000));
      return send(res, 200, await work(rounds));
    }
    send(res, 404, { error: 'NOT_FOUND', message: 'Đường dẫn không tồn tại.' });
  } catch (err) {
    send(res, 500, { error: 'INTERNAL', message: String(err?.message || err) });
  }
});

const port = Number(process.env.PORT || 8080);
server.listen(port, '0.0.0.0', () => {
  console.log(`neh-catalog listening on :${port} (pod ${POD}, region ${REGION})`);
});
