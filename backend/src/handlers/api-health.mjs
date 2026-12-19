// GET /api/health — public liveness/version probe the showcase page and smoke test call first.
import { ok, handleHttp, REGION, APP_VERSION } from '../lib/common.mjs';

const SERVICES = [
  'cognito-idp',
  'apigateway-http',
  'apigateway-websocket',
  'lambda',
  'dynamodb',
  'dynamodb-streams',
  's3',
  'cloudfront',
  'stepfunctions',
  'eventbridge',
  'eventbridge-scheduler',
  'sqs',
  'sns',
  'xray',
  'cloudwatch',
  'secretsmanager',
  'ssm',
  'waf',
  'ec2',
];

export const handler = handleHttp(async () => {
  return ok({
    ok: true,
    service: 'neh-school-online',
    version: APP_VERSION,
    region: REGION,
    time: new Date().toISOString(),
    services: SERVICES,
  });
});
