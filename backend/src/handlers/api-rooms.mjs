// Rooms for "Chơi mạng": create / list / get / join / leave / ready / start.
// A room is one DynamoDB item (members embedded, max 8) with a 6-hour TTL.
// Every change is published on the EventBridge bus so online players get a WebSocket nudge.
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { ddb, T, ok, fail, handleHttp, playerOf, bodyJson, queryOf, nowIso, REGION, log, HttpError } from '../lib/common.mjs';
import { GetCommand, PutCommand, UpdateCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { cleanText, cleanDisplayName } from '../lib/domain.mjs';
import { randomInt } from 'node:crypto';

const events = new EventBridgeClient({ region: REGION });
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-Z2-9]{4}$/;
const ROOM_TTL_SECONDS = 6 * 3600;

function newCode() {
  let out = '';
  for (let i = 0; i < 4; i += 1) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}

function view(room, viewerId = null) {
  const members = room.members ?? [];
  return {
    code: room.roomId,
    title: room.title,
    hostName: room.hostName,
    status: room.status,
    maxPlayers: room.maxPlayers,
    players: members.length,
    isHost: viewerId ? room.hostId === viewerId : false,
    joined: viewerId ? members.some((m) => m.playerId === viewerId) : false,
    members: members.map((m) => ({ name: m.name, ready: m.ready === true, host: m.playerId === room.hostId })),
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  };
}

async function emit(code, event, extra = {}) {
  await events.send(new PutEventsCommand({
    Entries: [{
      Source: 'neh.rooms',
      DetailType: 'RoomUpdated',
      EventBusName: process.env.EVENT_BUS_NAME,
      Detail: JSON.stringify({ code, event, ...extra }),
    }],
  }));
}

async function getRoom(code) {
  if (!CODE_RE.test(code)) return null;
  const { Item } = await ddb.send(new GetCommand({ TableName: T.rooms, Key: { roomId: code } }));
  if (!Item || Item.status === 'CLOSED') return null;
  return Item;
}

export const handler = handleHttp(async (event) => {
  const { sub, name } = playerOf(event);
  const method = event.requestContext?.http?.method ?? 'GET';
  const routeKey = event.routeKey || '';
  const code = String(event.pathParameters?.code ?? '').toUpperCase();
  const body = bodyJson(event);
  const now = nowIso();

  // POST /api/rooms — create a room
  if (routeKey === 'POST /api/rooms' || (method === 'POST' && !code)) {
    const title = cleanText(body.title ?? 'Phòng của ' + cleanDisplayName(name), { min: 1, max: 60 }) || 'Phòng mới';
    const maxPlayers = Number.isInteger(body.maxPlayers) ? Math.min(8, Math.max(2, body.maxPlayers)) : 4;
    const hostName = cleanDisplayName(name);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const roomId = newCode();
      const item = {
        roomId,
        hostId: sub,
        hostName,
        title,
        mode: 'coop',
        maxPlayers,
        status: 'OPEN',
        members: [{ playerId: sub, name: hostName, ready: false, joinedAt: now }],
        createdAt: now,
        updatedAt: now,
        ttl: Math.floor(Date.now() / 1000) + ROOM_TTL_SECONDS,
      };
      try {
        await ddb.send(new PutCommand({ TableName: T.rooms, Item: item, ConditionExpression: 'attribute_not_exists(roomId)' }));
        log('room_created', { code: roomId, host: sub, maxPlayers });
        return ok({ room: view(item, sub) }, 201);
      } catch (err) {
        if (err?.name !== 'ConditionalCheckFailedException') throw err;
      }
    }
    return fail(503, 'NO_CODE', 'Không sinh được mã phòng, thử lại.');
  }

  // GET /api/rooms — list open rooms
  if (routeKey === 'GET /api/rooms') {
    const { Items = [] } = await ddb.send(new ScanCommand({
      TableName: T.rooms,
      FilterExpression: '#s = :open',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':open': 'OPEN' },
    }));
    const rooms = Items
      .filter((r) => (r.members ?? []).length < r.maxPlayers)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 20)
      .map((r) => view(r, sub));
    return ok({ rooms });
  }

  const room = await getRoom(code);
  if (!room) return fail(404, 'ROOM_NOT_FOUND', 'Phòng không tồn tại hoặc đã đóng.');
  const members = room.members ?? [];

  // GET /api/rooms/{code}
  if (method === 'GET') {
    return ok({ room: view(room, sub) });
  }

  // POST /api/rooms/{code}/join
  if (routeKey.endsWith('/join')) {
    if (room.status !== 'OPEN') return fail(409, 'ROOM_CLOSED', 'Phòng đã bắt đầu hoặc đã đóng.', { status: room.status });
    if (members.some((m) => m.playerId === sub)) return ok({ room: view(room, sub) });
    if (members.length >= room.maxPlayers) return fail(409, 'ROOM_FULL', 'Phòng đã đủ người.');
    const entry = { playerId: sub, name: cleanDisplayName(name), ready: false, joinedAt: now };
    try {
      await ddb.send(new UpdateCommand({
        TableName: T.rooms,
        Key: { roomId: code },
        UpdateExpression: 'SET members = list_append(if_not_exists(members, :empty), :new), updatedAt = :now',
        ConditionExpression: '#s = :open AND size(members) < :max',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':empty': [], ':new': [entry], ':open': 'OPEN', ':max': room.maxPlayers, ':now': now },
      }));
    } catch (err) {
      if (err?.name === 'ConditionalCheckFailedException') return fail(409, 'ROOM_FULL', 'Phòng vừa đủ người hoặc đã đóng.');
      throw err;
    }
    await emit(code, 'joined', { playerId: sub, name: entry.name });
    return ok({ room: view({ ...room, members: [...members, entry], updatedAt: now }, sub) });
  }

  // POST /api/rooms/{code}/leave
  if (routeKey.endsWith('/leave')) {
    const rest = members.filter((m) => m.playerId !== sub);
    const closing = rest.length === 0 || room.hostId === sub;
    const next = { ...room, members: rest, status: closing ? 'CLOSED' : room.status, updatedAt: now };
    await ddb.send(new UpdateCommand({
      TableName: T.rooms,
      Key: { roomId: code },
      UpdateExpression: 'SET members = :m, #s = :s, updatedAt = :now',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':m': rest, ':s': next.status, ':now': now },
    }));
    await emit(code, closing ? 'closed' : 'left', { playerId: sub, name: cleanDisplayName(name) });
    return ok({ ok: true, closed: closing });
  }

  // POST /api/rooms/{code}/ready
  if (routeKey.endsWith('/ready')) {
    const me = members.find((m) => m.playerId === sub);
    if (!me) return fail(409, 'NOT_IN_ROOM', 'Bạn chưa vào phòng này.');
    me.ready = body.ready === true;
    await ddb.send(new UpdateCommand({
      TableName: T.rooms,
      Key: { roomId: code },
      UpdateExpression: 'SET members = :m, updatedAt = :now',
      ExpressionAttributeValues: { ':m': members, ':now': now },
    }));
    await emit(code, 'ready', { playerId: sub, name: me.name, ready: me.ready });
    return ok({ room: view({ ...room, members }, sub) });
  }

  // POST /api/rooms/{code}/start (host only)
  if (routeKey.endsWith('/start')) {
    if (room.hostId !== sub) return fail(403, 'NOT_HOST', 'Chỉ chủ phòng được bắt đầu.');
    if (room.status !== 'OPEN') return fail(409, 'ROOM_CLOSED', 'Phòng không còn mở.');
    await ddb.send(new UpdateCommand({
      TableName: T.rooms,
      Key: { roomId: code },
      UpdateExpression: 'SET #s = :playing, updatedAt = :now',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':playing': 'PLAYING', ':now': now },
    }));
    await emit(code, 'started', { playerId: sub, name: cleanDisplayName(name) });
    return ok({ room: view({ ...room, status: 'PLAYING' }, sub) });
  }

  throw new HttpError(404, 'UNKNOWN_ROUTE', 'Hành động phòng không hỗ trợ.');
});
