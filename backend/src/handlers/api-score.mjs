// POST /api/me/score — submit a board score; keeps only each player's best and returns the rank.
import { ddb, T, ok, fail, handleHttp, playerOf, bodyJson, nowIso, log } from '../lib/common.mjs';
import { QueryCommand, PutCommand, DeleteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { boardOf, validateScore, isBetter, sortKeyFor, cleanDisplayName } from '../lib/domain.mjs';

export const handler = handleHttp(async (event) => {
  const { sub, name } = playerOf(event);
  const body = bodyJson(event);
  const board = body.board;
  const score = body.score;
  const check = validateScore(board, score);
  if (!check.ok) return fail(400, check.code, check.message);

  let meta = null;
  if (body.meta !== undefined) {
    if (body.meta === null || typeof body.meta !== 'object' || Array.isArray(body.meta)) {
      return fail(400, 'BAD_META', 'meta phải là đối tượng.');
    }
    meta = JSON.stringify(body.meta);
    if (meta.length > 512) return fail(400, 'BAD_META', 'meta quá lớn.');
  }

  const previous = await ddb.send(new QueryCommand({
    TableName: T.leaderboard,
    IndexName: 'byPlayer',
    KeyConditionExpression: 'playerId = :p AND board = :b',
    ExpressionAttributeValues: { ':p': sub, ':b': board },
    Limit: 1,
  }));
  const prev = previous.Items?.[0] ?? null;
  if (prev && !isBetter(board, score, prev.score)) {
    return ok({ improved: false, best: prev.score, rank: null, message: 'Chưa phá kỷ lục cũ.' });
  }

  const now = nowIso();
  const sortKey = sortKeyFor(board, score, sub);
  await ddb.send(new PutCommand({
    TableName: T.leaderboard,
    Item: {
      board,
      sortKey,
      playerId: sub,
      name: cleanDisplayName(name),
      score,
      meta: meta ? JSON.parse(meta) : null,
      updatedAt: now,
    },
  }));
  if (prev && prev.sortKey !== sortKey) {
    await ddb.send(new DeleteCommand({
      TableName: T.leaderboard,
      Key: { board, sortKey: prev.sortKey },
    }));
  }
  await ddb.send(new UpdateCommand({
    TableName: T.players,
    Key: { playerId: sub },
    UpdateExpression: 'SET best.#b = :s, updatedAt = :now',
    ExpressionAttributeNames: { '#b': board.replace(/[^a-zA-Z0-9_]/g, '_') },
    ExpressionAttributeValues: { ':s': score, ':now': now },
  })).catch((err) => log('best_update_skipped', { error: err?.name }));

  // Rank = how many entries sit before this one.
  const { Count = 0 } = await ddb.send(new QueryCommand({
    TableName: T.leaderboard,
    KeyConditionExpression: 'board = :b AND sortKey < :k',
    ExpressionAttributeValues: { ':b': board, ':k': sortKey },
    Select: 'COUNT',
    Limit: 2000,
  }));
  log('score_submitted', { board, playerId: sub, score });
  return ok({ improved: true, best: score, rank: Count + 1, board: boardOf(board).label, updatedAt: now });
});
