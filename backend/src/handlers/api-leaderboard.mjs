// GET /api/leaderboard?board=&limit= — top players, best first.
import { ddb, T, ok, fail, handleHttp, queryOf, limitOf } from '../lib/common.mjs';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { BOARDS, boardOf } from '../lib/domain.mjs';

export const handler = handleHttp(async (event) => {
  const board = queryOf(event).board || 'night1:speed';
  if (!boardOf(board)) {
    return fail(400, 'UNKNOWN_BOARD', 'Bảng xếp hạng không tồn tại.', { boards: Object.keys(BOARDS) });
  }
  const limit = limitOf(queryOf(event).limit, 20, 50);
  const { Items = [] } = await ddb.send(
    new QueryCommand({
      TableName: T.leaderboard,
      KeyConditionExpression: 'board = :b',
      ExpressionAttributeValues: { ':b': board },
      ScanIndexForward: true,
      Limit: limit,
    }),
  );
  return ok({
    board,
    boards: Object.fromEntries(Object.entries(BOARDS).map(([k, v]) => [k, { label: v.label, unit: v.unit }])),
    entries: Items.map((it, index) => ({
      rank: index + 1,
      name: it.name,
      score: it.score,
      meta: it.meta ?? null,
      updatedAt: it.updatedAt,
    })),
    generatedAt: new Date().toISOString(),
  });
});
