// Shared Lambda plumbing: one DynamoDB document client, JSON replies, HTTP error wrapper.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

export const rawDdb = new DynamoDBClient({});
export const ddb = DynamoDBDocumentClient.from(rawDdb, {
  marshallOptions: { removeUndefinedValues: true },
});

export const T = {
  players: process.env.TABLE_PLAYERS,
  saves: process.env.TABLE_SAVES,
  inventory: process.env.TABLE_INVENTORY,
  shop: process.env.TABLE_SHOP,
  orders: process.env.TABLE_ORDERS,
  leaderboard: process.env.TABLE_LEADERBOARD,
  chat: process.env.TABLE_CHAT,
  connections: process.env.TABLE_CONNECTIONS,
  news: process.env.TABLE_NEWS,
  stats: process.env.TABLE_STATS,
  rooms: process.env.TABLE_ROOMS,
};

export const REGION = process.env.APP_REGION || 'ap-southeast-1';
export const APP_VERSION = process.env.APP_VERSION || '1.0.0';

export const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function ok(body, statusCode = 200) {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(body) };
}

export function fail(statusCode, code, message, extra = {}) {
  return {
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify({ error: code, message, ...extra }),
  };
}

// HTTP API payload v2: requestContext.authorizer.jwt.claims holds the access token claims.
export function claimsOf(event) {
  return event?.requestContext?.authorizer?.jwt?.claims ?? null;
}

export function playerOf(event) {
  const claims = claimsOf(event);
  if (!claims?.sub) throw new HttpError(401, 'UNAUTHENTICATED', 'Cần đăng nhập.');
  return {
    sub: claims.sub,
    name: claims['cognito:username'] || claims.username || claims.sub,
  };
}

export function bodyJson(event) {
  if (!event?.body) return {};
  let raw = event.body;
  if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    throw new HttpError(400, 'BAD_JSON', 'Thân yêu cầu không phải JSON hợp lệ.');
  }
}

export function queryOf(event) {
  return event?.queryStringParameters ?? {};
}

export function limitOf(value, fallback = 20, max = 100) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, Math.floor(n));
}

export function nowIso() {
  return new Date().toISOString();
}

export function log(name, data = {}) {
  console.log(JSON.stringify({ name, ...data }));
}

// Wraps an async handler so thrown HttpErrors become JSON replies and anything else is a 500
// with the stack kept in CloudWatch logs only.
export const handleHttp = (fn) => async (event, context) => {
  try {
    return await fn(event, context);
  } catch (err) {
    if (err instanceof HttpError) {
      return fail(err.status, err.code, err.message, err.extra);
    }
    console.error(JSON.stringify({ name: 'unhandled', error: err?.message, stack: err?.stack }));
    return fail(500, 'INTERNAL_ERROR', 'Máy chủ gặp lỗi, thử lại sau.');
  }
};
