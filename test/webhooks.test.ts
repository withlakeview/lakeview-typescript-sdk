import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { verifyWebhook, verifyWebhookSignature } from '../src/index.ts';

const body = '{"event":"video.created","data":{"id":"vid-1"}}';
const sign = (secret: string, text = body): string => createHmac('sha256', secret).update(text).digest('hex');

test('a signature in upper case, or one that is longer or shorter, does not pass', async () => {
  const signature = sign('s3cret');
  assert.equal(await verifyWebhookSignature(body, signature, 's3cret'), true);
  assert.equal(await verifyWebhookSignature(new TextEncoder().encode(body), signature, ['other', 's3cret']), true);
  assert.equal(await verifyWebhookSignature(body, signature.toUpperCase(), 's3cret'), false);
  assert.equal(await verifyWebhookSignature(body, signature.slice(0, 32), 's3cret'), false);
  assert.equal(await verifyWebhookSignature(body, signature + signature, 's3cret'), false);
});

test('a delivery is judged by the system clock unless the caller gives another', async () => {
  const header = (time: number) => `t=${time},v1=${sign('s3cret', `${time}.${body}`)}`;
  const tenYearsAgo = Math.floor(Date.now() / 1000) - 10 * 365 * 86400;
  assert.equal(await verifyWebhook(body, { timestampedSignature: header(tenYearsAgo) }, 's3cret'), false);
  assert.equal(await verifyWebhook(body, { timestampedSignature: header(tenYearsAgo) }, 's3cret', { now: tenYearsAgo }), true);
  assert.equal(await verifyWebhook(body, { timestampedSignature: header(Math.floor(Date.now() / 1000)) }, 's3cret'), true);
});
