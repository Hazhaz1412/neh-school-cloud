// WebSocket $disconnect — removes the connection record.
import { ddb, T, log } from '../lib/common.mjs';
import { DeleteCommand } from '@aws-sdk/lib-dynamodb';

export const handler = async (event) => {
  const connectionId = event.requestContext?.connectionId;
  await ddb.send(new DeleteCommand({ TableName: T.connections, Key: { connectionId } }));
  log('ws_disconnected', { connectionId });
  return { statusCode: 200 };
};
