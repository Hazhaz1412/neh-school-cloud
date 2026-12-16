// POST /api/shop/buy — creates a PENDING order and starts the Step Functions checkout workflow.
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { ddb, T, ok, fail, handleHttp, playerOf, bodyJson, nowIso, REGION, log } from '../lib/common.mjs';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { parseQty, computeTotal, effectivePrice } from '../lib/domain.mjs';
import { randomUUID } from 'node:crypto';

const sfn = new SFNClient({ region: REGION });

export const handler = handleHttp(async (event) => {
  const { sub, name } = playerOf(event);
  const body = bodyJson(event);
  const itemId = typeof body.itemId === 'string' ? body.itemId.slice(0, 64) : null;
  const qty = parseQty(body.qty ?? 1);
  if (!itemId) return fail(400, 'BAD_ITEM', 'Thiếu itemId.');
  if (qty === null) return fail(400, 'BAD_QTY', 'Số lượng phải từ 1 đến 99.');

  const { Item: item } = await ddb.send(new GetCommand({ TableName: T.shop, Key: { itemId } }));
  if (!item) return fail(404, 'ITEM_NOT_FOUND', 'Tiệm không bán món đó.');
  if (typeof item.stock === 'number' && item.stock >= 0 && item.stock < qty) {
    return fail(409, 'OUT_OF_STOCK', 'Món này đã hết hàng.', { stock: item.stock });
  }

  const unitPrice = effectivePrice(item.price, item.discountPct ?? 0);
  const total = computeTotal(item.price, item.discountPct ?? 0, qty);
  const now = nowIso();
  const orderId = `ord-${randomUUID()}`;
  const order = {
    orderId,
    playerId: sub,
    playerName: name,
    itemId,
    itemName: item.name,
    qty,
    unitPrice,
    total,
    status: 'PENDING',
    createdAt: now,
    updatedAt: now,
  };
  await ddb.send(new PutCommand({
    TableName: T.orders,
    Item: order,
    ConditionExpression: 'attribute_not_exists(orderId)',
  }));

  const input = {
    orderId,
    playerId: sub,
    itemId,
    itemName: item.name,
    qty: String(qty),
    negQty: String(-qty),
    total: String(total),
    now: String(Math.floor(Date.now() / 1000)),
    eventDetail: { orderId, playerId: sub, itemId, itemName: item.name, qty, total },
  };

  try {
    const run = await sfn.send(new StartExecutionCommand({
      stateMachineArn: process.env.STATE_MACHINE_ARN,
      name: orderId,
      input: JSON.stringify(input),
    }));
    await ddb.send(new UpdateCommand({
      TableName: T.orders,
      Key: { orderId },
      UpdateExpression: 'SET executionArn = :a',
      ExpressionAttributeValues: { ':a': run.executionArn },
    }));
    log('order_started', { orderId, playerId: sub, itemId, total });
    return ok({ orderId, status: 'PENDING', itemId, qty, total, executionArn: run.executionArn }, 202);
  } catch (err) {
    console.error(JSON.stringify({ name: 'start_execution_failed', orderId, error: err?.message }));
    await ddb.send(new UpdateCommand({
      TableName: T.orders,
      Key: { orderId },
      UpdateExpression: 'SET #s = :f, failReason = :r, updatedAt = :t',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':f': 'FAILED', ':r': 'CHECKOUT_UNAVAILABLE', ':t': nowIso() },
    })).catch(() => {});
    return fail(503, 'CHECKOUT_UNAVAILABLE', 'Không khởi được quy trình thanh toán.');
  }
});
