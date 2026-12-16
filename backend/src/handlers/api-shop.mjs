// GET /api/shop — the unnamed shop's catalogue, read from DynamoDB.
import { ddb, T, ok, handleHttp } from '../lib/common.mjs';
import { QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { effectivePrice } from '../lib/domain.mjs';

export const handler = handleHttp(async () => {
  const { Items = [] } = await ddb.send(
    new ScanCommand({ TableName: T.shop, ConsistentRead: true }),
  );
  const items = Items.map((it) => ({
    id: it.itemId,
    name: it.name,
    desc: it.desc,
    kind: it.kind,
    slot: it.slot ?? null,
    basePrice: it.price,
    discountPct: it.discountPct ?? 0,
    price: effectivePrice(it.price, it.discountPct ?? 0),
    stock: it.stock ?? -1,
    featured: it.featured === true,
    rotation: it.rotation === true,
    updatedAt: it.updatedAt ?? null,
  })).sort((a, b) => {
    if (a.featured !== b.featured) return a.featured ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });
  return ok({ items, count: items.length, serverTime: new Date().toISOString() });
});
