// WebSocket $connect REQUEST authorizer: verifies the Cognito access token from ?token=...
// WebSocket authorizers answer with an IAM policy; the context (sub, name) reaches $connect.
import { CognitoJwtVerifier } from 'aws-jwt-verify';

const verifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID,
  tokenUse: 'access',
  clientId: process.env.CLIENT_ID,
});

const policy = (event, principalId, effect, context) => ({
  principalId,
  policyDocument: {
    Version: '2012-10-17',
    Statement: [{
      Action: 'execute-api:Invoke',
      Effect: effect,
      Resource: event.methodArn,
    }],
  },
  context,
});

export const handler = async (event) => {
  let token = event.queryStringParameters?.token;
  if (!token) {
    const header = event.headers?.Authorization || event.headers?.authorization || '';
    if (header.startsWith('Bearer ')) token = header.slice(7);
  }
  if (!token) return policy(event, 'anonymous', 'Deny', {});
  try {
    const payload = await verifier.verify(token);
    return policy(event, String(payload.sub), 'Allow', {
      sub: String(payload.sub),
      name: String(payload['cognito:username'] || payload.username || payload.sub),
    });
  } catch (err) {
    console.log(JSON.stringify({ name: 'ws_authorizer_denied', reason: err?.message }));
    return policy(event, 'anonymous', 'Deny', {});
  }
};
