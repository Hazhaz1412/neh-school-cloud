// WebSocket $default — message actions: chat | room_chat | ping | presence.
import { ddb, rawDdb, T, log } from '../lib/common.mjs';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ScanCommand } from '@aws-sdk/client-dynamodb';
import { cleanChat, ROOM_ID } from '../lib/domain.mjs';
import { postTo, broadcast, setEndpoint, postToPlayers } from '../lib/ws.mjs';
import { randomUUID } from 'node:crypto';

async function presenceCount() {
  const { Count = 0 } = await rawDdb.send(new ScanCommand({ TableName: T.connections, Select: 'COUNT' }));
  return Count;
}

async function saveAndSend({ roomId, conn, text, broadcastFn }) {
  const ts = Date.now();
  const messageKey = `${String(ts).padStart(15, '0')}-${randomUUID().slice(0, 8)}`;
  const entry = {
    roomId,
    messageKey,
    playerId: conn.playerId,
    name: conn.name,
    text,
    ts: new Date(ts).toISOString(),
    ttl: Math.floor(ts / 1000) + 7 * 86400,
  };
  await ddb.send(new PutCommand({ TableName: T.chat, Item: entry }));
  const payload = { type: 'chat', room: roomId, id: messageKey, name: entry.name, text, ts: entry.ts };
  const sent = await broadcastFn(payload);
  log('chat_broadcast', { roomId, name: entry.name, sent });
  return sent;
}

export const handler = async (event) => {
  const rc = event.requestContext ?? {};
  const connectionId = rc.connectionId;
  // The management endpoint is the same API and stage that delivered this message.
  if (rc.domainName && rc.stage) setEndpoint(`https://${rc.domainName}/${rc.stage}`);
  let message = {};
  try { message = JSON.parse(event.body || '{}'); } catch { message = {}; }
  const action = message.action ?? 'chat';

  if (action === 'ping') {
    await postTo(connectionId, { type: 'pong', t: Date.now() });
    return { statusCode: 200 };
  }

  if (action === 'presence') {
    await postTo(connectionId, { type: 'presence', online: await presenceCount() });
    return { statusCode: 200 };
  }

  if (action !== 'chat' && action !== 'room_chat') {
    await postTo(connectionId, { type: 'error', error: 'UNKNOWN_ACTION', message: 'Hành động không hỗ trợ.' });
    return { statusCode: 200 };
  }

  const text = cleanChat(message.text);
  if (!text) {
    await postTo(connectionId, { type: 'error', error: 'BAD_TEXT', message: 'Tin nhắn trống hoặc quá 280 ký tự.' });
    return { statusCode: 200 };
  }

  const { Item: conn } = await ddb.send(new GetCommand({ TableName: T.connections, Key: { connectionId } }));
  if (!conn) {
    await postTo(connectionId, { type: 'error', error: 'NOT_CONNECTED', message: 'Kết nối chưa đăng ký.' });
    return { statusCode: 200 };
  }

  if (action === 'chat') {
    await saveAndSend({ roomId: ROOM_ID, conn, text, broadcastFn: (p) => broadcast(p) });
    return { statusCode: 200 };
  }

  // room_chat: only members of the room; broadcast only to those members' connections.
  const code = String(message.room ?? '').toUpperCase();
  if (!/^[A-Z2-9]{4}$/.test(code)) {
    await postTo(connectionId, { type: 'error', error: 'BAD_ROOM', message: 'Mã phòng không hợp lệ.' });
    return { statusCode: 200 };
  }
  const { Item: room } = await ddb.send(new GetCommand({ TableName: T.rooms, Key: { roomId: code } }));
  const members = room?.members ?? [];
  if (!members.some((m) => m.playerId === conn.playerId)) {
    await postTo(connectionId, { type: 'error', error: 'NOT_IN_ROOM', message: 'Bạn chưa vào phòng này.' });
    return { statusCode: 200 };
  }
  await saveAndSend({
    roomId: `room#${code}`,
    conn,
    text,
    broadcastFn: (p) => postToPlayers(members.map((m) => m.playerId), p),
  });
  return { statusCode: 200 };
};
