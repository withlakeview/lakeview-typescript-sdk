import { ApiError, InvalidArgumentError, StorageError, TransportError } from './errors.ts';
import { VERSION } from './generated/version.ts';

export interface ClientOptions {
  /**
   * Your API token, sent as a bearer token. Without it the API answers 401, except where an endpoint needs none.
   * A token with a space, a line break or a character outside ASCII in it throws InvalidArgumentError.
   */
  token?: string;
  /** The API address, version included. Defaults to `https://withlakeview.com/api/v1`. */
  baseUrl?: string;
  /** Used in place of the runtime's own `fetch`, for a proxy or a test. */
  fetch?: typeof globalThis.fetch;
  /** Milliseconds one try of an API request may take before it counts as unanswered. Defaults to 8000. */
  timeoutMs?: number;
  /** Used in place of a real wait between tries and polls. For tests. */
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface RequestOptions {
  /**
   * Sent in place of the key the SDK makes for a write. Use the same key again to repeat a write safely across processes.
   * Lakeview takes 1 to 255 printable ASCII characters; any other key throws InvalidArgumentError.
   */
  idempotencyKey?: string;
  /** Stops the call: no further try, poll or part is started once it is aborted, and a wait between two of them ends at once. */
  signal?: AbortSignal;
  /**
   * Sent as `X-Trace-Id` on every API request the call makes, so the call can be
   * followed across your logs and Lakeview's. It must be a ULID: any other id
   * throws InvalidArgumentError. Without one, or with a blank one, the SDK
   * makes a fresh ULID for the call.
   */
  traceId?: string;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A new ULID: 10 characters of the time in milliseconds, then 16 random ones. */
export function ulid(): string {
  let time = Date.now();
  let head = '';
  for (let index = 0; index < 10; index++) {
    head = CROCKFORD[time % 32] + head;
    time = Math.floor(time / 32);
  }
  // 256 is a multiple of 32, so each byte gives an evenly spread character.
  const tail = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => CROCKFORD[byte % 32]).join('');
  return head + tail;
}

/** What Lakeview takes as a ULID: 26 Crockford characters in either case, the first no higher than 7. */
const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

/**
 * The options of one SDK call with its trace id settled. A call that sends
 * several requests settles it once, so they all carry the same id.
 *
 * Lakeview replaces an id that is not a ULID with its own and says nothing. The
 * caller would then search their logs for an id that never arrived, so such an
 * id is refused here.
 */
export function traced<T extends { traceId?: string }>(options: T | undefined): T & { traceId: string } {
  const traceId = options?.traceId?.trim();
  if (traceId && !ULID.test(traceId)) throw new InvalidArgumentError('traceId must be a ULID: 26 characters such as 01JQ8Z5K3V9X2M4N6P8R0T1W3Y.');
  return { ...(options as T), traceId: traceId ? traceId : ulid() };
}

/** The caller's idempotency key when there is one that Lakeview takes, and a fresh key otherwise. */
function idempotencyKey(given: string | undefined): string {
  if (given === undefined) return crypto.randomUUID();
  if (given.length > 255 || given.trim() === '' || /[^\x20-\x7e]/.test(given)) {
    throw new InvalidArgumentError('idempotencyKey must be 1 to 255 printable ASCII characters.');
  }
  return given;
}

export interface ApiRequest {
  method: string;
  /** Starts with `/`, with its parameters already encoded. */
  path: string;
  query?: [string, string][];
  json?: unknown;
  form?: FormData;
  headers?: Record<string, string>;
}

export interface ApiResponse {
  status: number;
  /** The body parsed as JSON; undefined when it is empty or not JSON. */
  body: unknown;
}

export const DEFAULT_BASE_URL = 'https://withlakeview.com/api/v1';

/** An API request is sent at most this many times. */
const API_TRIES = 3;
/** Waited before the second try; doubled before the third. */
const API_RETRY_BASE_MS = 250;
const API_TIMEOUT_MS = 8_000;

const STORAGE_TRIES = 3;
const STORAGE_RETRY_BASE_MS = 100;
/** How long the upload of one part may take, answer included. */
const STORAGE_PUT_MS = 300_000;
/**
 * How long a download may go without a byte arriving. It is not a limit on the
 * whole download: a large original takes far longer than any fixed limit.
 */
const STORAGE_GET_SILENCE_MS = 60_000;

function parseJson(text: string): unknown {
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Keeps the origin and path. Without the signed query string, a logged URL cannot be used to read or overwrite the object. */
function withoutQuery(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return 'the storage URL';
  }
}

export class Http {
  // Private, so the token is not printed with the client, serialized with it or read from outside.
  readonly #token: string | undefined;
  readonly #fetch: typeof globalThis.fetch;
  readonly #sleep: ((milliseconds: number) => Promise<void>) | undefined;
  readonly #timeoutMs: number;
  /** Null in a browser, page or worker: some ignore a User-Agent set by a script, and the others ask the API's leave for it first. */
  readonly #userAgent: string | null;
  readonly baseUrl: string;

  constructor(options: ClientOptions) {
    // A runtime refuses such a token as a header value, and its error quotes the value.
    // That error would travel as the `cause` of a TransportError into the caller's logs.
    if (options.token && /[^\x21-\x7e]/.test(options.token)) {
      throw new InvalidArgumentError(
        'The API token has a space, a line break or a character that cannot be sent in a header. A line break left at the end by reading the token from a file is the usual cause.',
      );
    }
    this.#token = options.token || undefined;
    // Called through a wrapper: some runtimes refuse a `fetch` called as another object's method.
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#sleep = options.sleep;
    this.#timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS;
    // Every browser names itself Mozilla, in a page and in a worker. Node, Bun, Deno and Workers do not.
    const inBrowser = typeof navigator !== 'undefined' && String(navigator.userAgent).startsWith('Mozilla/');
    this.#userAgent = inBrowser ? null : `lakeview-typescript-sdk/${VERSION}`;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  }

  /**
   * Waits between two tries or polls. The wait ends at once, with the signal's
   * reason, when the signal aborts: the server may ask for a wait of minutes.
   */
  #pause(milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = (): void => {
        // A timer left running would keep the process alive until the wait is over.
        clearTimeout(timer);
        reject(signal!.reason);
      };
      const done = (): void => {
        signal?.removeEventListener('abort', stop);
        resolve();
      };
      signal?.addEventListener('abort', stop, { once: true });
      if (this.#sleep) this.#sleep(milliseconds).then(done, reject);
      else timer = setTimeout(done, milliseconds);
    });
  }

  /**
   * Waits what the server asked for, plus up to one second chosen at random,
   * so clients told to wait the same time do not all come back at the same moment.
   */
  async waitAsAsked(seconds: number, signal: AbortSignal | undefined): Promise<void> {
    await this.#pause(seconds * 1000 + Math.floor(Math.random() * 1000), signal);
  }

  /**
   * Sends one API request, trying again when no answer arrived or the error
   * says it is safe to. A write carries one idempotency key on every try, so a
   * retry never applies a change twice.
   */
  async send(request: ApiRequest, options: RequestOptions = {}): Promise<ApiResponse> {
    const query = new URLSearchParams(request.query ?? []).toString();
    const url = `${this.baseUrl}${request.path}${query ? `?${query}` : ''}`;
    const { traceId } = traced(options);
    const headers: Record<string, string> = { Accept: 'application/vnd.api+json', ...request.headers, 'X-Trace-Id': traceId };
    if (this.#userAgent) headers['User-Agent'] = this.#userAgent;
    if (this.#token) headers.Authorization = `Bearer ${this.#token}`;
    if (request.method !== 'GET') headers['Idempotency-Key'] = idempotencyKey(options.idempotencyKey);
    let body: BodyInit | undefined;
    if (request.form) {
      body = request.form;
    } else if (request.json !== undefined) {
      body = JSON.stringify(request.json);
      headers['Content-Type'] = 'application/json';
    }

    for (let attempt = 1; ; attempt++) {
      options.signal?.throwIfAborted();
      let failure: ApiError | null = null;
      let cause: unknown;
      try {
        const response = await this.#fetch(url, {
          method: request.method,
          headers,
          body,
          // A redirect could send a write to another address as a read. It is reported as an error instead.
          redirect: 'manual',
          signal: options.signal ? AbortSignal.any([AbortSignal.timeout(this.#timeoutMs), options.signal]) : AbortSignal.timeout(this.#timeoutMs),
        });
        const text = await response.text();
        if (response.ok) return { status: response.status, body: parseJson(text) };
        // Lakeview answers with the id it logged the request under.
        failure = new ApiError(response.status, parseJson(text), response.headers.get('Retry-After'), response.headers.get('X-Trace-Id') || traceId);
      } catch (error) {
        options.signal?.throwIfAborted();
        cause = error;
      }

      if (attempt >= API_TRIES || (failure && !failure.retryable)) {
        throw failure ?? new TransportError(request.method, request.path, attempt, traceId, cause);
      }
      await this.#pause(API_RETRY_BASE_MS * 2 ** (attempt - 1), options.signal);
      if (failure?.retryAfterSeconds != null) await this.waitAsAsked(failure.retryAfterSeconds, options.signal);
    }
  }

  /**
   * Sends a request to a presigned storage URL: without the API token, and
   * without following a redirect, which would hand the signed URL to another
   * host. `read` turns one answer into the result. A download starts `silence`
   * before it waits for bytes and stops it when they arrive. When `read` throws
   * a StorageError that can be tried again, the request is sent again.
   */
  async storage<T>(
    method: 'GET' | 'PUT',
    url: string,
    init: { body?: () => BodyInit | Promise<BodyInit>; headers?: Record<string, string>; signal?: AbortSignal | undefined },
    read: (response: Response, silence: { start(): void; stop(): void }) => Promise<T>,
  ): Promise<T> {
    const where = `Storage ${method} ${withoutQuery(url)}`;
    for (let attempt = 1; ; attempt++) {
      init.signal?.throwIfAborted();
      let failure: StorageError;
      // Made again for each try: a failed try may have read part of the body. Made
      // outside the `try`, so a file that cannot be read is the caller's error, not storage's.
      const body = init.body ? await init.body() : undefined;
      const stalled = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silence = {
        start: (): void => {
          clearTimeout(timer);
          timer = setTimeout(() => stalled.abort(), method === 'GET' ? STORAGE_GET_SILENCE_MS : STORAGE_PUT_MS);
        },
        stop: (): void => clearTimeout(timer),
      };
      silence.start();
      try {
        let response: Response;
        try {
          response = await this.#fetch(url, {
            method,
            headers: init.headers,
            body,
            redirect: 'manual',
            signal: init.signal ? AbortSignal.any([stalled.signal, init.signal]) : stalled.signal,
          });
        } catch {
          throw new StorageError(`${where} got no answer.`, null);
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw new StorageError(`${where} failed with HTTP ${response.status}.`, response.status);
        }
        // An upload's limit covers the whole part. A download's runs only while the
        // SDK waits for storage's next bytes, so a slow destination is not mistaken for a silent storage.
        if (method === 'GET') silence.stop();
        return await read(response, silence);
      } catch (error) {
        init.signal?.throwIfAborted();
        if (!(error instanceof StorageError)) throw error;
        failure = error;
      } finally {
        clearTimeout(timer);
      }
      const again = failure.status === null || failure.status >= 500 || failure.status === 408 || failure.status === 429;
      if (attempt >= STORAGE_TRIES || !again) throw failure;
      await this.#pause(STORAGE_RETRY_BASE_MS * 2 ** (attempt - 1), init.signal);
    }
  }
}
