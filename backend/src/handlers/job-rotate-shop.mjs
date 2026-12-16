// EventBridge Scheduler (daily 00:05 Asia/Ho_Chi_Minh): rotates the featured shop item at -20%.
import { ddb, T, REGION, log } from '../lib/common.mjs';
import { ScanCommand, BatchWriteCommand } from '@aws-sdk/lib-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { dayOfYear, effectivePrice } from '../lib/domain.mjs';

const events = new EventBridgeClient({ region: REGION });
export const ROTATION_DISCOUNT = 20;

export const handler = async () => {
  const now = new Date();
  const { Items = [] } = await ddb.send(new ScanCommand({ TableName: T.shop }));
  const candidates = Items.filter((it) => it.rotation === true).sort((a, b) => String(a.itemId).localeCompare(String(b.itemId)));
  if (!candidates.length) {
    log('rotate_shop_no_candidates', {});
    return { chosen: null };
  }
  const chosen = candidates[dayOfYear(now, 'Asia/Ho_Chi_Minh') % candidates.length];
  const updated = Items.map((it) => {
    const isChosen = it.itemId === chosen.itemId;
    return {
      ...it,
      featured: isChosen,
      discountPct: isChosen ? ROTATION_DISCOUNT : 0,
      updatedAt: now.toISOString(),
    };
  });
  // BatchWrite supports 25 items per call.
  for (let i = 0; i < updated.length; i += 25) {
    const chunk = updated.slice(i, i + 25);
    await ddb.send(new BatchWriteCommand({
      RequestItems: { [T.shop]: chunk.map((Item) => ({ PutRequest: { Item } })) },
    }));
  }
  await events.send(new PutEventsCommand({
    Entries: [{
      Source: 'neh.shop',
      DetailType: 'ShopRotated',
      EventBusName: process.env.EVENT_BUS_NAME,
      Detail: JSON.stringify({
        itemId: chosen.itemId,
        name: chosen.name,
        discountPct: ROTATION_DISCOUNT,
        price: effectivePrice(chosen.price, ROTATION_DISCOUNT),
      }),
    }],
  }));
  log('rotate_shop', { chosen: chosen.itemId });
  return { chosen: chosen.itemId, discountPct: ROTATION_DISCOUNT, items: updated.length };
};
