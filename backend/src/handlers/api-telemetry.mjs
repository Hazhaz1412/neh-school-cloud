// POST /api/telemetry — fire-and-forget game events into the SQS queue (public, throttled by API stage).
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { ok, fail, handleHttp, bodyJson, REGION, log } from '../lib/common.mjs';
import { telemetryEventName } from '../lib/domain.mjs';

const sqs = new SQSClient({ region: REGION });

export const handler = handleHttp(async (event) => {
  const body = bodyJson(event);
  if (!telemetryEventName(body.event)) return fail(400, 'BAD_EVENT', 'Tên sự kiện không hợp lệ.');
  const payload = {
    event: body.event,
    data: body.data && typeof body.data === 'object' ? JSON.stringify(body.data).slice(0, 512) : null,
    clientTime: typeof body.clientTime === 'string' ? body.clientTime.slice(0, 40) : null,
    receivedAt: new Date().toISOString(),
  };
  await sqs.send(new SendMessageCommand({
    QueueUrl: process.env.TELEMETRY_QUEUE_URL,
    MessageBody: JSON.stringify(payload),
  }));
  log('telemetry_queued', { event: body.event });
  return ok({ queued: true }, 202);
});
