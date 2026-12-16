// GET /api/chat?limit=&room= — recent messages. Default room is the campus; ?room=CODE reads a room chat.
import { ddb, T, ok, fail, handleHttp, queryOf, limitOf } from '../lib/common.mjs';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ROOM_ID } from '../lib/domain.mjs';

export const handler = handleHttp(async (event) => {
  const q = queryOf(event);
  const limit = limitOf(q.limit, 30, 100);
  const room = q.room ? String(q.room).toUpperCase() : null;
  if (room && !/^[A-Z2-9]{4}$/.test(room)) return fail(400, 'BAD_ROOM', 'Mã phòng không hợp lệ.');
  const roomId = room ? `room#${room}` : ROOM_ID;
  const { Items = [] } = await ddb.send(new QueryCommand({
    TableName: T.chat,
    KeyConditionExpression: 'roomId = :r',
    ExpressionAttributeValues: { ':r': roomId },
    ScanIndexForward: false,
    Limit: limit,
  }));
  const messages = Items.reverse().map((m) => ({ id: m.messageKey, name: m.name, text: m.text, ts: m.ts }));
  return ok({ room: roomId, messages });
});
