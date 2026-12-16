// GET /api/presence — how many WebSocket connections are open right now.
import { rawDdb, T, ok, handleHttp } from '../lib/common.mjs';
import { ScanCommand } from '@aws-sdk/client-dynamodb';

export const handler = handleHttp(async () => {
  const { Count = 0 } = await rawDdb.send(new ScanCommand({ TableName: T.connections, Select: 'COUNT' }));
  return ok({ online: Count, time: new Date().toISOString() });
});
