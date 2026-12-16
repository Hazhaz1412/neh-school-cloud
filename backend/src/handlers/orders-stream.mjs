// DynamoDB Streams consumer on the Orders table: counts completed/failed orders into the Stats
// table and emits a custom CloudWatch metric.
import { ddb, T, log, REGION } from '../lib/common.mjs';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';

const cw = new CloudWatchClient({ region: REGION });

export const handler = async (event) => {
  let completed = 0;
  let failed = 0;
  for (const record of event.Records ?? []) {
    if (record.eventName !== 'MODIFY' && record.eventName !== 'INSERT') continue;
    const rev = record.dynamodb?.NewImage ? unmarshall(record.dynamodb.NewImage) : null;
    const old = record.dynamodb?.OldImage ? unmarshall(record.dynamodb.OldImage) : null;
    if (!rev || old?.status === rev.status) continue;
    if (rev.status !== 'COMPLETED' && rev.status !== 'FAILED') continue;
    const day = new Date(record.dynamodb.ApproximateCreationDateTime * 1000 || Date.now()).toISOString().slice(0, 10);
    const metric = rev.status === 'COMPLETED' ? 'orders_completed' : 'orders_failed';
    if (rev.status === 'COMPLETED') completed += 1; else failed += 1;
    await ddb.send(new UpdateCommand({
      TableName: T.stats,
      Key: { metric, day },
      UpdateExpression: 'ADD #c :one SET updatedAt = :t',
      ExpressionAttributeNames: { '#c': 'count' },
      ExpressionAttributeValues: { ':one': 1, ':t': new Date().toISOString() },
    }));
  }
  if (completed || failed) {
    await cw.send(new PutMetricDataCommand({
      Namespace: 'NEH/Shop',
      MetricData: [
        ...(completed ? [{ MetricName: 'OrdersCompleted', Value: completed, Unit: 'Count' }] : []),
        ...(failed ? [{ MetricName: 'OrdersFailed', Value: failed, Unit: 'Count' }] : []),
      ],
    }));
  }
  log('orders_stream', { completed, failed });
  return { completed, failed };
};
