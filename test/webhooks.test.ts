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

test('a Request gives its raw body back only when its Signature header is valid', async () => {
  const request = (signature: string) => new Request('https://app.example.test/webhooks', { method: 'POST', body, headers: { Signature: signature } });
  assert.equal(await verifiedWebhookBody(request(sign('s3cret')), 's3cret'), body);
  assert.equal(await verifiedWebhookBody(request(sign('wrong')), 's3cret'), null);
});
