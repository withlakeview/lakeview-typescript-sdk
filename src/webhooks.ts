const encoder = new TextEncoder();

/** The header that carries the time of sending and a signature over that time and the body. */
const TIMESTAMPED_SIGNATURE_HEADER = 'Lakeview-Signature';

/** How a delivery is checked by `verifyWebhook()` and `verifiedWebhookBody()`. */
export interface WebhookCheckOptions {
  /** How many seconds the time in `Lakeview-Signature` may differ from the clock, earlier or later. Defaults to 300. */
  toleranceSeconds?: number;
  /**
   * Require the `Lakeview-Signature` header. Defaults to true.
   * Set this to false to accept a valid `Signature` alone until you fix a proxy
   * that drops `Lakeview-Signature` or test fixtures that omit the header.
   * This opt-out will be removed in a later release.
   */
  requireTimestamp?: boolean;
  /** The clock, in seconds since 1970. Defaults to the system clock; set it in a test. */
  now?: number;
}

/** The two signature headers of a delivery. Leave out, or pass null for, one the request does not have. */
export interface WebhookSignatures {
  /** The `Signature` header. */
  signature?: string | null;
  /** The `Lakeview-Signature` header. */
  timestampedSignature?: string | null;
}

/**
 * Says whether a webhook delivery came from Lakeview, by its `Signature` header
 * alone: the header must equal the lower-case hex HMAC-SHA256 of the raw body
 * under one of your secrets. Pass the body exactly as received, before any
 * JSON parsing.
 *
 * This check knows nothing of time, so it gives no protection against a
 * replay: a captured delivery passes it for ever. Use `verifyWebhook()` or
 * `verifiedWebhookBody()`, which also read the `Lakeview-Signature` header.
 *
 * Pass two secrets while you rotate one.
 */
export async function verifyWebhookSignature(
  body: string | Uint8Array | ArrayBuffer,
  signature: string | null | undefined,
  secrets: string | readonly string[],
): Promise<boolean> {
  if (!signature) return false;
  return matchesUnderASecret(bytesOf(body), [signature], secrets);
}

/**
 * Says whether a webhook delivery came from Lakeview and is fresh. Pass the
 * body exactly as received, before any JSON parsing, and both signature headers.
 *
 * A delivery with a `Lakeview-Signature` header (`t=<seconds>,v1=<hex>`) is
 * judged by it alone. The hex must be the HMAC-SHA256 of the time, a dot and
 * the body under one of your secrets, and the time at most `toleranceSeconds`
 * (300) from the clock. A good `Signature` never makes up for a bad one.
 *
 * A delivery without `Lakeview-Signature` is refused unless `requireTimestamp`
 * is false, in which case `verifyWebhookSignature()` checks `Signature` alone.
 *
 * A captured delivery still passes inside the tolerance, so make your handler
 * ignore an event id it has seen.
 */
export async function verifyWebhook(
  body: string | Uint8Array | ArrayBuffer,
  signatures: WebhookSignatures,
  secrets: string | readonly string[],
  options: WebhookCheckOptions = {},
): Promise<boolean> {
  const timestamped = signatures.timestampedSignature;
  if (timestamped === null || timestamped === undefined) {
    if (options.requireTimestamp !== false) return false;
    return verifyWebhookSignature(body, signatures.signature, secrets);
  }

  const times: string[] = [];
  const candidates: string[] = [];
  for (const part of timestamped.split(',')) {
    const equals = part.indexOf('=');
    const name = equals === -1 ? part : part.slice(0, equals);
    const value = equals === -1 ? '' : part.slice(equals + 1);
    if (name === 't') times.push(value);
    else if (name === 'v1') candidates.push(value);
  }
  const time = times[0];
  if (times.length !== 1 || time === undefined || !/^[0-9]{1,15}$/.test(time)) return false;

  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(time)) > (options.toleranceSeconds ?? 300)) return false;

  const prefix = encoder.encode(`${time}.`);
  const bytes = bytesOf(body);
  const signed = new Uint8Array(prefix.length + bytes.length);
  signed.set(prefix);
  signed.set(bytes, prefix.length);
  return matchesUnderASecret(signed, candidates, secrets);
}

function bytesOf(body: string | Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  return typeof body === 'string' ? encoder.encode(body) : new Uint8Array(body);
}

/** Whether one of `candidates` is the lower-case hex HMAC-SHA256 of `signed` under one of the secrets. */
async function matchesUnderASecret(signed: Uint8Array<ArrayBuffer>, candidates: readonly string[], secrets: string | readonly string[]): Promise<boolean> {
  let valid = false;
  for (const secret of typeof secrets === 'string' ? [secrets] : secrets) {
    // An unset secret would otherwise accept a body anyone can sign with an empty key.
    if (!secret) continue;
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, signed));
    const expected = Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join('');
    // Every secret and candidate is checked even after a match, so the time taken does not say which one matched.
    for (const candidate of candidates) {
      if (sameText(expected, candidate)) valid = true;
    }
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
 * Reads a webhook request and returns its raw body when `verifyWebhook()`
 * passes it, or null when it does not. A request without `Lakeview-Signature`
 * is refused unless `requireTimestamp` is false.
 * Answer 403 on null and parse the body as JSON otherwise.
 */
export async function verifiedWebhookBody(request: Request, secrets: string | readonly string[], options: WebhookCheckOptions = {}): Promise<string | null> {
  const bytes = new Uint8Array(await request.arrayBuffer());
  const signatures = { signature: request.headers.get('Signature'), timestampedSignature: request.headers.get(TIMESTAMPED_SIGNATURE_HEADER) };
  return (await verifyWebhook(bytes, signatures, secrets, options)) ? new TextDecoder().decode(bytes) : null;
}
