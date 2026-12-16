// WebSocket $connect — records the open connection under the authorised player.
import { ddb, T, nowIso, log } from '../lib/common.mjs';
import { PutCommand } from '@aws-sdk/lib-dynamodb';

export const handler = async (event) => {
  const rc = event.requestContext ?? {};
  const connectionId = rc.connectionId;
  const sub = rc.authorizer?.sub;
  const name = rc.authorizer?.name || sub;
  const now = nowIso();
  await ddb.send(new PutCommand({
    TableName: T.connections,
    Item: { connectionId, playerId: sub, name, connectedAt: now },
  }));
  log('ws_connected', { connectionId, playerId: sub });
  return { statusCode: 200 };
};
