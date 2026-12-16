// GET /api/me — player profile, wallet and inventory. First call creates the player record.
import { ddb, T, ok, handleHttp, playerOf, nowIso, log } from '../lib/common.mjs';
import { GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { START_MONEY, cleanDisplayName } from '../lib/domain.mjs';

async function ensurePlayer(sub, loginName) {
  const got = await ddb.send(new GetCommand({ TableName: T.players, Key: { playerId: sub } }));
  if (got.Item) return got.Item;
  const now = nowIso();
  const player = {
    playerId: sub,
    name: cleanDisplayName(loginName),
    handle: `hocsinh-${sub.slice(0, 6)}`,
    money: START_MONEY,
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
    if (err?.name === 'ConditionalCheckFailedException') {
      const again = await ddb.send(new GetCommand({ TableName: T.players, Key: { playerId: sub } }));
      return again.Item ?? player;
    }
    throw err;
  }
}

export const handler = handleHttp(async (event) => {
  const { sub, name } = playerOf(event);
  const player = await ensurePlayer(sub, name);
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
    player: {
      playerId: player.playerId,
      name: player.name,
      handle: player.handle,
      money: player.money,
      best: player.best ?? {},
      createdAt: player.createdAt,
      updatedAt: player.updatedAt,
    },
    inventory: (inv.Items ?? []).map((i) => ({
      itemId: i.itemId,
      name: i.name,
      qty: i.qty,
      updatedAt: i.updatedAt,
    })),
    scores: (scores.Items ?? []).map((s) => ({ board: s.board, score: s.score, updatedAt: s.updatedAt })),
    serverTime: nowIso(),
  });
});
