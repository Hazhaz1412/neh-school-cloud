// SQS consumer for game telemetry: bumps per-day counters in DynamoDB and one CloudWatch metric.
import { ddb, T, log, REGION } from '../lib/common.mjs';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';

const cw = new CloudWatchClient({ region: REGION });

export const handler = async (event) => {
  let handled = 0;
  const perDay = new Map();
  for (const record of event.Records ?? []) {
    let body;
    try { body = JSON.parse(record.body); } catch { continue; }
    if (!body?.event) continue;
    const day = String(body.receivedAt ?? new Date().toISOString()).slice(0, 10);
    const metric = `event:${String(body.event).slice(0, 40)}`;
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
    await ddb.send(new UpdateCommand({
      TableName: T.stats,
      Key: { metric, day },
      UpdateExpression: 'ADD #c :one SET updatedAt = :t',
      ExpressionAttributeNames: { '#c': 'count' },
      ExpressionAttributeValues: { ':one': 1, ':t': new Date().toISOString() },
    }));
    handled += 1;
  }
  if (handled) {
    await cw.send(new PutMetricDataCommand({
      Namespace: 'NEH/Game',
      MetricData: [{ MetricName: 'TelemetryEvents', Value: handled, Unit: 'Count' }],
    }));
  }
  log('telemetry_consumed', { handled });
  return { handled };
};
