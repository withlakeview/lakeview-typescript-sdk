const encoder = new TextEncoder();

/**
 * Says whether a webhook delivery came from Lakeview: its `Signature` header
 * must equal the lower-case hex HMAC-SHA256 of the raw body under one of your
 * secrets. Pass the body exactly as received, before any JSON parsing.
 *
 * Pass two secrets while you rotate one, so deliveries already queued under
 * the old secret still pass. The signature covers only the body, so a delivery
 * sent twice passes both times: make your handler ignore an event it has seen.
 */
export async function verifyWebhookSignature(
  body: string | Uint8Array | ArrayBuffer,
  signature: string | null | undefined,
  secrets: string | readonly string[],
): Promise<boolean> {
  if (!signature) return false;
  const bytes = typeof body === 'string' ? encoder.encode(body) : new Uint8Array(body);
  let valid = false;
  for (const secret of typeof secrets === 'string' ? [secrets] : secrets) {
    // An unset secret would otherwise accept a body anyone can sign with an empty key.
    if (!secret) continue;
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes));
    const expected = Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join('');
    // Every secret is checked even after a match, so the time taken does not say which one matched.
    if (sameText(expected, signature)) valid = true;
  }
  return valid;
}

/** Compares in the same time wherever the first difference is, so the time taken does not reveal how much of a guess was right. */
function sameText(expected: string, given: string): boolean {
  let difference = expected.length ^ given.length;
  for (let index = 0; index < expected.length; index++) {
    difference |= expected.charCodeAt(index) ^ given.charCodeAt(index % (given.length || 1));
  }
  return difference === 0;
}

/**
 * Reads a webhook request and returns its raw body when the signature is
 * valid, or null when it is not. For any server that hands you a standard
 * `Request`: answer 403 on null, and parse the body as JSON otherwise.
 */
export async function verifiedWebhookBody(request: Request, secrets: string | readonly string[]): Promise<string | null> {
  const bytes = new Uint8Array(await request.arrayBuffer());
  const valid = await verifyWebhookSignature(bytes, request.headers.get('Signature'), secrets);
  return valid ? new TextDecoder().decode(bytes) : null;
}
