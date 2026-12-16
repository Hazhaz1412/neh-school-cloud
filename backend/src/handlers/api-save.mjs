// GET/POST /api/me/save — cloud save with optimistic locking on a version number.
import { ddb, T, ok, fail, handleHttp, playerOf, bodyJson, nowIso, HttpError } from '../lib/common.mjs';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { validateSave, cleanText } from '../lib/domain.mjs';

async function load(sub) {
  const { Item } = await ddb.send(new GetCommand({ TableName: T.saves, Key: { playerId: sub } }));
  return Item ?? null;
}

export const handler = handleHttp(async (event) => {
  const { sub } = playerOf(event);
  const method = event.requestContext?.http?.method ?? 'GET';

  if (method === 'GET') {
    const item = await load(sub);
    if (!item) return ok({ version: 0, save: null, updatedAt: null });
    let save = null;
    try { save = JSON.parse(item.saveJson); } catch { save = null; }
    return ok({ version: item.version, save, chapter: item.chapter ?? null, updatedAt: item.updatedAt });
  }

  if (method !== 'POST' && method !== 'PUT') {
    throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Chỉ GET hoặc POST.');
  }
  const body = bodyJson(event);
  const check = validateSave(body.save);
  if (!check.ok) return fail(400, check.code, check.message);

  const existing = await load(sub);
  const currentVersion = existing?.version ?? 0;
  if (body.version !== undefined && body.version !== currentVersion) {
    return fail(409, 'VERSION_CONFLICT', 'Bản lưu đã thay đổi ở nơi khác.', { currentVersion });
  }
  const nextVersion = currentVersion + 1;
  const now = nowIso();
  const chapter = typeof body.chapter === 'string' ? cleanText(body.chapter, { max: 60 }) : null;
  try {
    await ddb.send(new PutCommand({
      TableName: T.saves,
      Item: {
        playerId: sub,
        saveJson: JSON.stringify(body.save),
        size: check.size,
        version: nextVersion,
        chapter,
        updatedAt: now,
      },
      ConditionExpression: 'attribute_not_exists(playerId) OR version = :prev',
      ExpressionAttributeValues: { ':prev': currentVersion },
    }));
  } catch (err) {
    if (err?.name === 'ConditionalCheckFailedException') {
      return fail(409, 'VERSION_CONFLICT', 'Bản lưu vừa bị ghi đè.', { currentVersion });
    }
    throw err;
  }
  return ok({ version: nextVersion, size: check.size, chapter, updatedAt: now });
});
