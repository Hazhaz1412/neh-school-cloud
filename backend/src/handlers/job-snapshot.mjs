// EventBridge Scheduler (hourly): snapshots every leaderboard to S3 and invalidates CloudFront.
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { CloudFrontClient, CreateInvalidationCommand } from '@aws-sdk/client-cloudfront';
import { ddb, T, REGION, log } from '../lib/common.mjs';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { BOARDS } from '../lib/domain.mjs';

const s3 = new S3Client({ region: REGION });
const cf = new CloudFrontClient({ region: 'us-east-1' });
const KEY = 'snapshots/leaderboard.json';

export const handler = async () => {
  const boards = {};
  for (const name of Object.keys(BOARDS)) {
    const { Items = [] } = await ddb.send(new QueryCommand({
      TableName: T.leaderboard,
      KeyConditionExpression: 'board = :b',
      ExpressionAttributeValues: { ':b': name },
      ScanIndexForward: true,
      Limit: 50,
    }));
    boards[name] = Items.map((it, i) => ({
      rank: i + 1,
      name: it.name,
      score: it.score,
      meta: it.meta ?? null,
      updatedAt: it.updatedAt,
    }));
  }
  const body = JSON.stringify({ generatedAt: new Date().toISOString(), boards }, null, 2);
  await s3.send(new PutObjectCommand({
    Bucket: process.env.SITE_BUCKET,
    Key: KEY,
    Body: body,
    ContentType: 'application/json; charset=utf-8',
    CacheControl: 'public, max-age=60',
  }));
  let invalidation = null;
  if (process.env.CF_DISTRIBUTION_ID) {
    const res = await cf.send(new CreateInvalidationCommand({
      DistributionId: process.env.CF_DISTRIBUTION_ID,
      InvalidationBatch: {
        CallerReference: `snapshot-${Date.now()}`,
        Paths: { Quantity: 1, Items: [`/${KEY}`] },
      },
    }));
    invalidation = res.Invalidation?.Id ?? null;
  }
  log('leaderboard_snapshot', { bytes: body.length, invalidation });
  return { key: KEY, bytes: body.length, invalidation };
};
