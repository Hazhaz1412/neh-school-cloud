// GET  /api/server        — where the Godot game server (Night 1 lobby + co-op) lives and whether
//                            it is up. Public, so the showcase page can show it.
// POST /api/server/wake    — signed-in player asks for the game server (~1 minute).
// Scale to zero: the machine is launched on demand from a launch template the first time a
// player creates/joins a room, and the game server terminates itself (not stop) after a few
// minutes without players, so an idle deployment costs nothing. A short DynamoDB lock makes
// simultaneous wake requests share one launch.
import { randomUUID } from 'node:crypto';
import {
  EC2Client,
  DescribeInstancesCommand,
  RunInstancesCommand,
  StartInstancesCommand,
} from '@aws-sdk/client-ec2';
import { DeleteCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, ok, fail, handleHttp, REGION } from '../lib/common.mjs';

const ec2 = new EC2Client({ region: process.env.GAME_SERVER_REGION || REGION });
const TAG_KEY = process.env.GAME_SERVER_TAG_KEY || 'neh-role';
const TAG_VALUE = process.env.GAME_SERVER_TAG_VALUE || 'game-server';
const HOST = process.env.GAME_SERVER_HOST || '';
const PORT = Number(process.env.GAME_SERVER_PORT || 7777);
const LT_ID = process.env.GAME_SERVER_LT_ID || '';
const LT_VERSION = process.env.GAME_SERVER_LT_VERSION || '$Default';
const LOCK_TABLE = process.env.SERVER_LOCK_TABLE || '';
const LOCK_ID = 'game-server';
const LOCK_TTL_MS = 180_000;

function stateOf(instance) {
  const raw = instance?.State?.Name ?? 'stopped';
  if (raw === 'pending') return 'booting';
  return raw;
}

async function findInstance() {
  const res = await ec2.send(new DescribeInstancesCommand({
    Filters: [
      { Name: `tag:${TAG_KEY}`, Values: [TAG_VALUE] },
      { Name: 'instance-state-name', Values: ['pending', 'running', 'stopping', 'stopped'] },
    ],
  }));
  for (const reservation of res.Reservations ?? []) {
    for (const instance of reservation.Instances ?? []) return instance;
  }
  return null;
}

async function acquireLock() {
  if (!LOCK_TABLE) return true;
  const now = Math.floor(Date.now() / 1000);
  try {
    await ddb.send(new PutCommand({
      TableName: LOCK_TABLE,
      Item: { id: LOCK_ID, owner: randomUUID(), expiresAt: now + Math.ceil(LOCK_TTL_MS / 1000) },
      ConditionExpression: 'attribute_not_exists(id)',
    }));
    return true;
  } catch (err) {
    if (err.name !== 'ConditionalCheckFailedException') throw err;
  }
  // A launch that died before creating its instance leaves a lock behind; reclaim it only
  // after it expires so we never launch a second instance for the same wave of requests.
  try {
    await ddb.send(new UpdateCommand({
      TableName: LOCK_TABLE,
      Key: { id: LOCK_ID },
      UpdateExpression: 'SET #owner = :o, expiresAt = :e',
      ConditionExpression: 'expiresAt < :now',
      ExpressionAttributeNames: { '#owner': 'owner' },
      ExpressionAttributeValues: { ':o': randomUUID(), ':e': now + Math.ceil(LOCK_TTL_MS / 1000), ':now': now },
    }));
    return true;
  } catch (err) {
    if (err.name === 'ConditionalCheckFailedException') return false;
    throw err;
  }
}

async function releaseLock() {
  if (!LOCK_TABLE) return;
  try {
    await ddb.send(new DeleteCommand({ TableName: LOCK_TABLE, Key: { id: LOCK_ID } }));
  } catch (err) {
    console.warn('releaseLock failed', err?.name);
  }
}

async function launchInstance() {
  const res = await ec2.send(new RunInstancesCommand({
    LaunchTemplate: { LaunchTemplateId: LT_ID, Version: LT_VERSION },
    MinCount: 1,
    MaxCount: 1,
    ClientToken: randomUUID(),
  }));
  return res.Instances?.[0] ?? null;
}

export const handler = handleHttp(async (event) => {
  const method = event.requestContext?.http?.method ?? 'GET';
  const instance = await findInstance();
  const state = stateOf(instance);
  const host = instance?.PublicIpAddress || HOST;
  if (instance) await releaseLock();

  if (method === 'POST') {
    if (!instance) {
      if (!LT_ID) return fail(503, 'NO_GAME_SERVER', 'Chưa có máy chủ sảnh trong tài khoản.');
      if (!(await acquireLock())) {
        // Another player's request is already launching the server.
        return ok({ ok: true, state: 'booting', host: HOST, port: PORT }, 202);
      }
      try {
        await launchInstance();
      } catch (err) {
        await releaseLock();
        console.error('RunInstances failed', { name: err?.name, message: err?.message });
        return fail(503, 'LAUNCH_FAILED', 'Không khởi động được máy chủ sảnh. Thử lại sau ít phút.', {
          reason: err?.name ?? 'Unknown',
        });
      }
      return ok({ ok: true, state: 'booting', host: HOST, port: PORT }, 202);
    }
    if (state === 'stopped' || state === 'stopping') {
      await ec2.send(new StartInstancesCommand({ InstanceIds: [instance.InstanceId] }));
      return ok({ ok: true, state: 'booting', host, port: PORT }, 202);
    }
    return ok({ ok: true, state, host, port: PORT });
  }

  return ok({
    ok: true,
    state,
    host,
    port: PORT,
    instanceId: instance?.InstanceId ?? null,
    updatedAt: instance?.LaunchTime ?? null,
  });
});
