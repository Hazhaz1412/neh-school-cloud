// EventBridge rule target: turns domain events (OrderCompleted, ShopRotated, NewsPublished,
// RoomUpdated) into WebSocket messages for the players who are online.
import { ddb, T, log } from '../lib/common.mjs';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { postTo, postToPlayers, broadcast } from '../lib/ws.mjs';
import { connectionsOfPlayer } from '../lib/ws.mjs';

export const handler = async (event) => {
  const type = event['detail-type'];
  const detail = event.detail ?? {};
  if (type === 'OrderCompleted') {
    const conns = await connectionsOfPlayer(detail.playerId);
    let sent = 0;
    for (const conn of conns) {
      if (await postTo(conn.connectionId, {
        type: 'order',
        orderId: detail.orderId,
        itemId: detail.itemId,
        itemName: detail.itemName,
        qty: detail.qty,
        total: detail.total,
        status: 'COMPLETED',
      })) sent += 1;
    }
    log('fanout_order', { orderId: detail.orderId, sent });
    return { sent };
  }
  if (type === 'ShopRotated') {
    const sent = await broadcast({ type: 'shop_rotated', itemId: detail.itemId, name: detail.name, discountPct: detail.discountPct });
    log('fanout_shop_rotated', { itemId: detail.itemId, sent });
    return { sent };
  }
  if (type === 'NewsPublished') {
    const sent = await broadcast({ type: 'news', newsId: detail.newsId, title: detail.title });
    log('fanout_news', { newsId: detail.newsId, sent });
    return { sent };
  }
  if (type === 'RoomUpdated') {
    const { Item: room } = await ddb.send(new GetCommand({ TableName: T.rooms, Key: { roomId: detail.code } }));
    const members = room?.members ?? [];
    const playerIds = members.map((m) => m.playerId);
    const payload = {
      type: 'room',
      code: detail.code,
      event: detail.event,
      name: detail.name ?? null,
      ready: detail.ready ?? null,
      playerId: detail.playerId ?? null,
      status: room?.status ?? null,
      players: members.length,
    };
    const sent = await postToPlayers(playerIds, payload);
    log('fanout_room', { code: detail.code, event: detail.event, sent });
    return { sent };
  }
  log('fanout_ignored', { type });
  return { sent: 0 };
};
