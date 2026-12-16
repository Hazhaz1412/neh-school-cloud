// POST /api/admin/{proxy+} — live-ops actions guarded by the x-admin-key header (Secrets Manager).
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { ddb, T, ok, fail, handleHttp, bodyJson, nowIso, REGION, log, HttpError } from '../lib/common.mjs';
import { UpdateCommand, PutCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { cleanText } from '../lib/domain.mjs';
import { timingSafeEqual, randomUUID } from 'node:crypto';

const secrets = new SecretsManagerClient({ region: REGION });
const events = new EventBridgeClient({ region: REGION });
let cachedKey = null;

async function adminKey() {
  if (cachedKey) return cachedKey;
  const { SecretString } = await secrets.send(new GetSecretValueCommand({ SecretId: process.env.ADMIN_SECRET_ARN }));
  cachedKey = JSON.parse(SecretString).adminKey;
  return cachedKey;
}

function keyMatches(given, expected) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(expected ?? ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

async function emit(source, detailType, detail) {
  await events.send(new PutEventsCommand({
    Entries: [{ Source: source, DetailType: detailType, EventBusName: process.env.EVENT_BUS_NAME, Detail: JSON.stringify(detail) }],
  }));
}

export const handler = handleHttp(async (event) => {
  const headers = event.headers ?? {};
  const given = headers['x-admin-key'] ?? headers['X-Admin-Key'];
  if (!keyMatches(given, await adminKey())) {
    return fail(401, 'BAD_ADMIN_KEY', 'Khoá quản trị không đúng.');
  }
  const action = event.pathParameters?.proxy;
  const body = bodyJson(event);
  const now = nowIso();

  if (action === 'restock') {
    const itemId = String(body.itemId ?? '');
    const stock = Number(body.stock);
    if (!itemId || !Number.isInteger(stock) || stock < -1) return fail(400, 'BAD_INPUT', 'Cần itemId và stock (>= -1).');
    const res = await ddb.send(new UpdateCommand({
      TableName: T.shop,
      Key: { itemId },
      UpdateExpression: 'SET stock = :s, updatedAt = :t',
      ExpressionAttributeValues: { ':s': stock, ':t': now },
      ConditionExpression: 'attribute_exists(itemId)',
      ReturnValues: 'ALL_NEW',
    }));
    log('admin_restock', { itemId, stock });
    return ok({ ok: true, item: res.Attributes });
  }

  if (action === 'news') {
    const title = cleanText(body.title, { min: 2, max: 120 });
    const text = cleanText(body.body, { min: 2, max: 2000 });
    if (!title || !text) return fail(400, 'BAD_INPUT', 'Cần title và body.');
    const kind = cleanText(body.kind ?? 'tin', { max: 24 }) || 'tin';
    const publishedAt = now;
    const newsId = `n-${randomUUID().slice(0, 8)}`;
    await ddb.send(new PutCommand({
      TableName: T.news,
      Item: { channel: 'city', newsKey: `${publishedAt}#${newsId}`, newsId, title, body: text, kind, publishedAt },
    }));
    await emit('neh.news', 'NewsPublished', { newsId, title, kind });
    log('admin_news', { newsId });
    return ok({ ok: true, newsId, publishedAt });
  }

  if (action === 'grant') {
    const playerId = cleanText(body.playerId, { min: 6, max: 64 });
    const itemId = cleanText(body.itemId, { min: 1, max: 64 });
    const qty = Number(body.qty ?? 1);
    if (!playerId || !itemId || !Number.isInteger(qty) || qty < 1 || qty > 99) {
      return fail(400, 'BAD_INPUT', 'Cần playerId, itemId, qty.');
    }
    const { Item } = await ddb.send(new GetCommand({ TableName: T.shop, Key: { itemId } }));
    await ddb.send(new UpdateCommand({
      TableName: T.inventory,
      Key: { playerId, itemId },
      UpdateExpression: 'ADD qty :q SET updatedAt = :t, #n = :n',
      ExpressionAttributeNames: { '#n': 'name' },
      ExpressionAttributeValues: { ':q': qty, ':t': now, ':n': Item?.name ?? itemId },
    }));
    log('admin_grant', { playerId, itemId, qty });
    return ok({ ok: true });
  }

  if (action === 'discount') {
    const itemId = cleanText(body.itemId, { min: 1, max: 64 });
    const discountPct = Number(body.discountPct);
    if (!itemId || !Number.isInteger(discountPct) || discountPct < 0 || discountPct > 90) {
      return fail(400, 'BAD_INPUT', 'Cần itemId và discountPct 0..90.');
    }
    const res = await ddb.send(new UpdateCommand({
      TableName: T.shop,
      Key: { itemId },
      UpdateExpression: 'SET discountPct = :d, updatedAt = :t',
      ExpressionAttributeValues: { ':d': discountPct, ':t': now },
      ConditionExpression: 'attribute_exists(itemId)',
      ReturnValues: 'ALL_NEW',
    }));
    await emit('neh.shop.admin', 'ShopRotated', { itemId, name: res.Attributes?.name ?? itemId, discountPct });
    return ok({ ok: true, item: res.Attributes });
  }

  throw new HttpError(404, 'UNKNOWN_ACTION', 'Hành động quản trị không tồn tại.');
});
