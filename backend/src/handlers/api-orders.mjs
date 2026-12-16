// GET /api/orders — own recent orders; GET /api/orders/{orderId} — poll one order.
import { ddb, T, ok, fail, handleHttp, playerOf } from '../lib/common.mjs';
import { QueryCommand, GetCommand } from '@aws-sdk/lib-dynamodb';

export const handler = handleHttp(async (event) => {
  const { sub } = playerOf(event);
  const orderId = event.pathParameters?.orderId;

  if (orderId) {
    const { Item } = await ddb.send(new GetCommand({ TableName: T.orders, Key: { orderId } }));
    if (!Item || Item.playerId !== sub) return fail(404, 'ORDER_NOT_FOUND', 'Không có đơn đó.');
    return ok({
      orderId: Item.orderId,
      status: Item.status,
      failReason: Item.failReason ?? null,
      itemId: Item.itemId,
      itemName: Item.itemName,
      qty: Item.qty,
      unitPrice: Item.unitPrice,
      total: Item.total,
      createdAt: Item.createdAt,
      updatedAt: Item.updatedAt,
    });
  }

  const { Items = [] } = await ddb.send(new QueryCommand({
    TableName: T.orders,
    IndexName: 'byPlayer',
    KeyConditionExpression: 'playerId = :p',
    ExpressionAttributeValues: { ':p': sub },
    ScanIndexForward: false,
    Limit: 20,
  }));
  return ok({
    orders: Items.map((o) => ({
      orderId: o.orderId,
      status: o.status,
      failReason: o.failReason ?? null,
      itemId: o.itemId,
      itemName: o.itemName,
      qty: o.qty,
      total: o.total,
      createdAt: o.createdAt,
    })),
  });
});
