// GET  /api/me          — player profile, wallet, inventory and equipped skin. First call creates the player.
// POST /api/me/equip    — wear a skin the player owns (or the free default one).
// POST /api/me/profile  — change the display name shown in the lobby and on teammates' screens.
import { ddb, T, ok, fail, handleHttp, playerOf, bodyJson, nowIso, log } from '../lib/common.mjs';
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { START_MONEY, DEFAULT_SKIN, cleanDisplayName, cleanText } from '../lib/domain.mjs';

async function ensurePlayer(sub, loginName) {
  const got = await ddb.send(new GetCommand({ TableName: T.players, Key: { playerId: sub } }));
  if (got.Item) return got.Item;
  const now = nowIso();
  const player = {
    playerId: sub,
    name: cleanDisplayName(loginName),
    handle: `hocsinh-${sub.slice(0, 6)}`,
    money: START_MONEY,
    equippedSkin: DEFAULT_SKIN,
    best: {},
    createdAt: now,
    updatedAt: now,
  };
  try {
    await ddb.send(new PutCommand({
      TableName: T.players,
      Item: player,
      ConditionExpression: 'attribute_not_exists(playerId)',
    }));
    log('player_created', { playerId: sub });
    return player;
  } catch (err) {
    if (err?.name !== 'ConditionalCheckFailedException') throw err;
    const again = await ddb.send(new GetCommand({ TableName: T.players, Key: { playerId: sub } }));
    return again.Item ?? player;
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

export const handler = handleHttp(async (event) => {
  const { sub, name } = playerOf(event);
  const routeKey = event.routeKey || '';
  const method = event.requestContext?.http?.method ?? 'GET';
  const player = await ensurePlayer(sub, name);
  const body = bodyJson(event);

  // POST /api/me/equip — only items that are skins in the shop catalogue, and only if owned.
  if (routeKey === 'POST /api/me/equip' || (method === 'POST' && String(event.rawPath ?? '').endsWith('/api/me/equip'))) {
    const itemId = String(body.itemId ?? '').trim();
    if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(itemId)) return fail(400, 'BAD_SKIN', 'Mã trang phục không hợp lệ.');
    if (itemId !== DEFAULT_SKIN) {
      const { Item: item } = await ddb.send(new GetCommand({ TableName: T.shop, Key: { itemId } }));
      if (!item || item.kind !== 'skin') return fail(404, 'NOT_A_SKIN', 'Món này không phải trang phục.');
      const { Item: owned } = await ddb.send(new GetCommand({
        TableName: T.inventory,
        Key: { playerId: sub, itemId },
      }));
      if (!owned || Number(owned.qty ?? 0) < 1) return fail(403, 'NOT_OWNED', 'Bạn chưa mua trang phục này.');
    }
    const now = nowIso();
    await ddb.send(new UpdateCommand({
      TableName: T.players,
      Key: { playerId: sub },
      UpdateExpression: 'SET equippedSkin = :s, updatedAt = :u',
      ExpressionAttributeValues: { ':s': itemId, ':u': now },
    }));
    log('skin_equipped', { playerId: sub, itemId });
    return ok({ ok: true, equippedSkin: itemId });
  }

  // POST /api/me/profile — rename (2..24 visible characters, HTML punctuation stripped).
  if (routeKey === 'POST /api/me/profile' || (method === 'POST' && String(event.rawPath ?? '').endsWith('/api/me/profile'))) {
    const cleaned = cleanText(String(body.name ?? ''), { min: 2, max: 24 });
    if (!cleaned) return fail(400, 'BAD_NAME', 'Tên cần từ 2 đến 24 ký tự.');
    const display = cleanDisplayName(cleaned);
    if (display.length < 2) return fail(400, 'BAD_NAME', 'Tên cần từ 2 đến 24 ký tự.');
    const now = nowIso();
    await ddb.send(new UpdateCommand({
      TableName: T.players,
      Key: { playerId: sub },
      UpdateExpression: 'SET #n = :n, updatedAt = :u',
      ExpressionAttributeNames: { '#n': 'name' },
      ExpressionAttributeValues: { ':n': display, ':u': now },
    }));
    log('player_renamed', { playerId: sub });
    return ok({ ok: true, name: display });
  }

  const inv = await ddb.send(new QueryCommand({
    TableName: T.inventory,
    KeyConditionExpression: 'playerId = :p',
    ExpressionAttributeValues: { ':p': sub },
  }));
  const scores = await ddb.send(new QueryCommand({
    TableName: T.leaderboard,
    IndexName: 'byPlayer',
    KeyConditionExpression: 'playerId = :p',
    ExpressionAttributeValues: { ':p': sub },
  }));
  return ok({
    player: playerView(player),
    inventory: (inv.Items ?? []).map((i) => ({
      itemId: i.itemId,
      name: i.name,
      kind: i.kind ?? null,
      qty: i.qty,
      updatedAt: i.updatedAt,
    })),
    scores: (scores.Items ?? []).map((s) => ({ board: s.board, score: s.score, updatedAt: s.updatedAt })),
    serverTime: nowIso(),
  });
});
