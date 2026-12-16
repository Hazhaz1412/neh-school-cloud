// Seeds the shop catalogue and the first news items into DynamoDB.
// Usage: node backend/tools/seed.mjs [--force]
// Reads AWS credentials from the environment / ~/.aws (profile astrialtech).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'ap-southeast-1';
const tables = { shop: process.env.TABLE_SHOP || 'neh-shop-items', news: process.env.TABLE_NEWS || 'neh-news' };
const force = process.argv.includes('--force');
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));

const now = new Date().toISOString();
const shop = JSON.parse(readFileSync(join(root, 'seeds', 'shop_items.json'), 'utf8'));
const news = JSON.parse(readFileSync(join(root, 'seeds', 'news.json'), 'utf8'));

const existing = new Set();
let startKey;
do {
  const res = await ddb.send(new ScanCommand({ TableName: tables.shop, ExclusiveStartKey: startKey, ProjectionExpression: 'itemId' }));
  for (const it of res.Items ?? []) existing.add(it.itemId);
  startKey = res.LastEvaluatedKey;
} while (startKey);

let written = 0;
for (const item of shop) {
  if (existing.has(item.itemId) && !force) continue;
  await ddb.send(new PutCommand({
    TableName: tables.shop,
    Item: { ...item, featured: false, discountPct: 0, updatedAt: now },
  }));
  written += 1;
}
console.log(`shop: ${shop.length} items, wrote ${written} (existing ${existing.size})`);

let newsWritten = 0;
for (const n of news) {
  const publishedAt = now;
  const newsKey = `${publishedAt}#seed-${n.title.slice(0, 12)}`;
  try {
    await ddb.send(new PutCommand({
      TableName: tables.news,
      Item: { channel: 'city', newsKey, newsId: `seed-${newsWritten + 1}`, title: n.title, body: n.body, kind: n.kind, publishedAt },
      ConditionExpression: 'attribute_not_exists(newsKey)',
    }));
    newsWritten += 1;
  } catch (err) {
    if (err?.name !== 'ConditionalCheckFailedException') throw err;
  }
}
console.log(`news: ${news.length} items, wrote ${newsWritten}`);
