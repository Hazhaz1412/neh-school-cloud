// GET  /api/server        — where the Godot game server (Night 1 lobby + co-op) lives and whether
//                            the EC2 instance is up. Public, so the showcase page can show it.
// POST /api/server/wake    — signed-in player asks EC2 to start the stopped instance (~1 minute).
// The instance is tagged neh-role=game-server and stops itself after a while with nobody playing.
import { EC2Client, DescribeInstancesCommand, StartInstancesCommand } from '@aws-sdk/client-ec2';
import { ok, fail, handleHttp, REGION } from '../lib/common.mjs';

const ec2 = new EC2Client({ region: process.env.GAME_SERVER_REGION || REGION });
const TAG_KEY = process.env.GAME_SERVER_TAG_KEY || 'neh-role';
const TAG_VALUE = process.env.GAME_SERVER_TAG_VALUE || 'game-server';
const HOST = process.env.GAME_SERVER_HOST || '';
const PORT = Number(process.env.GAME_SERVER_PORT || 7777);

function stateOf(instance) {
  const raw = instance?.State?.Name ?? 'not_found';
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

export const handler = handleHttp(async (event) => {
  const method = event.requestContext?.http?.method ?? 'GET';
  const instance = await findInstance();
  const state = stateOf(instance);

  if (method === 'POST') {
    if (!instance) return fail(503, 'NO_GAME_SERVER', 'Chưa có máy chủ sảnh trong tài khoản.');
    if (state === 'stopped' || state === 'stopping') {
      await ec2.send(new StartInstancesCommand({ InstanceIds: [instance.InstanceId] }));
      return ok({ ok: true, state: 'booting', host: HOST, port: PORT }, 202);
    }
    return ok({ ok: true, state, host: HOST, port: PORT });
  }

  return ok({
    ok: true,
    state,
    host: HOST,
    port: PORT,
    instanceId: instance?.InstanceId ?? null,
    updatedAt: instance?.LaunchTime ?? null,
  });
});
