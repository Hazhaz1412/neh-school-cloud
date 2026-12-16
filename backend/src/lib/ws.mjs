// WebSocket fan-out helpers shared by ws-message and events-fanout.
// The management endpoint is either derived from the request context (ws-message) or read from
// SSM Parameter Store (events-fanout), which keeps the Lambda env free of API Gateway ids.
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { ddb, T, REGION } from './common.mjs';
import { ScanCommand, QueryCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';

let endpoint = null;
let client = null;

export function setEndpoint(value) {
  if (value && value !== endpoint) {
    endpoint = value;
    client = null;
  }
}

async function ensureEndpoint() {
  if (endpoint) return endpoint;
  if (process.env.WS_ENDPOINT_PARAM) {
    const ssm = new SSMClient({ region: REGION });
    const res = await ssm.send(new GetParameterCommand({ Name: process.env.WS_ENDPOINT_PARAM }));
    setEndpoint(res.Parameter?.Value);
  }
  return endpoint;
}

function apiClient() {
  if (!client) client = new ApiGatewayManagementApiClient({ endpoint });
  return client;
}

export async function postTo(connectionId, payload) {
  try {
    await ensureEndpoint();
    await apiClient().send(new PostToConnectionCommand({
      ConnectionId: connectionId,
      Data: Buffer.from(JSON.stringify(payload)),
    }));
    return true;
  } catch (err) {
    if (err?.name === 'GoneException' || err?.$metadata?.httpStatusCode === 410) {
      await ddb.send(new DeleteCommand({ TableName: T.connections, Key: { connectionId } })).catch(() => {});
      return false;
    }
    console.error(JSON.stringify({ name: 'post_failed', connectionId, error: err?.message }));
    return false;
  }
}

export async function connectionsOfPlayer(playerId) {
  const { Items = [] } = await ddb.send(new QueryCommand({
    TableName: T.connections,
    IndexName: 'byPlayer',
    KeyConditionExpression: 'playerId = :p',
    ExpressionAttributeValues: { ':p': playerId },
  }));
  return Items;
}

export async function postToPlayers(playerIds, payload) {
  let sent = 0;
  for (const playerId of playerIds) {
    for (const conn of await connectionsOfPlayer(playerId)) {
      if (await postTo(conn.connectionId, payload)) sent += 1;
    }
  }
  return sent;
}

export async function allConnections() {
  const out = [];
  let ExclusiveStartKey;
  do {
    const res = await ddb.send(new ScanCommand({
      TableName: T.connections,
      ExclusiveStartKey,
      ProjectionExpression: 'connectionId, playerId, #n',
      ExpressionAttributeNames: { '#n': 'name' },
    }));
    out.push(...(res.Items ?? []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

export async function broadcast(payload, { except } = {}) {
  const conns = await allConnections();
  let sent = 0;
  await Promise.all(conns.map(async (c) => {
    if (c.connectionId === except) return;
    if (await postTo(c.connectionId, payload)) sent += 1;
  }));
  return sent;
}
