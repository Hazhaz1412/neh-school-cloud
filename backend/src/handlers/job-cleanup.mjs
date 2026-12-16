// EventBridge Scheduler (weekly): drops stale WebSocket connections and expires old PENDING orders.
import { ddb, T, log } from '../lib/common.mjs';
import { ScanCommand, DeleteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const STALE_CONNECTION_MS = 2 * 3600 * 1000;
const STALE_ORDER_MS = 60 * 60 * 1000;

export const handler = async () => {
  const now = Date.now();
  let connections = 0;
  let orders = 0;

  const conns = await ddb.send(new ScanCommand({
    TableName: T.connections,
    ProjectionExpression: 'connectionId, connectedAt',
  }));
  for (const c of conns.Items ?? []) {
    const t = Date.parse(c.connectedAt ?? '');
    if (!Number.isFinite(t) || now - t > STALE_CONNECTION_MS) {
      await ddb.send(new DeleteCommand({ TableName: T.connections, Key: { connectionId: c.connectionId } }));
      connections += 1;
    }
  }

  const pending = await ddb.send(new ScanCommand({
    TableName: T.orders,
    FilterExpression: '#s = :p',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':p': 'PENDING' },
    ProjectionExpression: 'orderId, createdAt',
  }));
  for (const o of pending.Items ?? []) {
    const t = Date.parse(o.createdAt ?? '');
    if (!Number.isFinite(t) || now - t > STALE_ORDER_MS) {
      await ddb.send(new UpdateCommand({
        TableName: T.orders,
        Key: { orderId: o.orderId },
        UpdateExpression: 'SET #s = :f, failReason = :r, updatedAt = :t',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':f': 'FAILED', ':r': 'EXPIRED', ':t': new Date().toISOString() },
      }));
      orders += 1;
    }
  }
  log('cleanup', { connections, orders });
  return { staleConnections: connections, expiredOrders: orders };
};
