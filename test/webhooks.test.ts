import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { verifiedWebhookBody, verifyWebhookSignature } from '../src/index.ts';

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

test('with requireTimestamp false, a Request without Lakeview-Signature still needs a valid Signature', async () => {
  const request = (signature: string) => new Request('https://app.example.test/webhooks', { method: 'POST', body, headers: { Signature: signature } });
  assert.equal(await verifiedWebhookBody(request(sign('s3cret')), 's3cret', { requireTimestamp: false }), body);
  assert.equal(await verifiedWebhookBody(request(sign('wrong')), 's3cret', { requireTimestamp: false }), null);
});

test('a Request with a Lakeview-Signature header passes only while its time is within the tolerance', async () => {
  const now = 1798020000;
  const header = (time: number, secret = 's3cret') => `t=${time},v1=${sign(secret, `${time}.${body}`)}`;
  const request = (timestamped: string) =>
    new Request('https://app.example.test/webhooks', { method: 'POST', body, headers: { Signature: sign('s3cret'), 'Lakeview-Signature': timestamped } });

  assert.equal(await verifiedWebhookBody(request(header(now - 60)), 's3cret', { now }), body);
  assert.equal(await verifiedWebhookBody(request(header(now - 301)), 's3cret', { now }), null);
  assert.equal(await verifiedWebhookBody(request(header(now - 301)), 's3cret', { now, toleranceSeconds: 600 }), body);
  assert.equal(await verifiedWebhookBody(request(header(now, 'wrong')), 's3cret', { now }), null);
  // The system clock is far from the fixed time above, so this proves the default clock is read.
  assert.equal(await verifiedWebhookBody(request(header(now - 10 * 365 * 86400)), 's3cret'), null);
  assert.equal(await verifiedWebhookBody(request(header(Math.floor(Date.now() / 1000))), 's3cret'), body);
});

test('a Request without Lakeview-Signature is refused by default and when requireTimestamp is true', async () => {
  const request = () => new Request('https://app.example.test/webhooks', { method: 'POST', body, headers: { Signature: sign('s3cret') } });
  assert.equal(await verifiedWebhookBody(request(), 's3cret'), null);
  assert.equal(await verifiedWebhookBody(request(), 's3cret', { requireTimestamp: true }), null);
});
