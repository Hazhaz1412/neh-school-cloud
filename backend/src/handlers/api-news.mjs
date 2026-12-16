// GET /api/news — city bulletin (live-ops announcements) from DynamoDB.
import { ddb, T, ok, handleHttp, queryOf, limitOf } from '../lib/common.mjs';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';

export const handler = handleHttp(async (event) => {
  const limit = limitOf(queryOf(event).limit, 20, 50);
  const { Items = [] } = await ddb.send(
    new QueryCommand({
      TableName: T.news,
      KeyConditionExpression: 'channel = :c',
      ExpressionAttributeValues: { ':c': 'city' },
      ScanIndexForward: false,
      Limit: limit,
    }),
  );
  return ok({
    channel: 'city',
    news: Items.map((n) => ({
      id: n.newsId,
      title: n.title,
      body: n.body,
      kind: n.kind ?? 'tin',
      publishedAt: n.publishedAt,
    })),
  });
});
