import { LakeviewError } from './errors.ts';
import { VERSION } from './generated/version.ts';

export interface ClientOptions {
  /**
   * Your API token, sent as a bearer token. Without it the API answers 401, except where an endpoint needs none.
   * A token with a space, a line break or a character outside ASCII in it throws an `invalid_argument` error.
   */
  token?: string;
  /** The API address, version included. Defaults to `https://withlakeview.com/api/v1`. */
  baseUrl?: string;
  /** Used in place of the runtime's own `fetch`, for a proxy or a test. */
  fetch?: typeof globalThis.fetch;
  /**
   * Milliseconds one try of an API request may take before it counts as unanswered. Defaults to 8000, to 30000 for a
   * call that finalizes an upload or replaces a Video's Source, and to 300000 for a request that carries a file. A value
   * you set holds for every request. Set at least 30000 if you upload: Lakeview can take 25 seconds to finalize a large file.
   */
  timeoutMs?: number;
  /** Used in place of a real wait between tries. For tests. */
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface RequestOptions {
  /**
   * Sent in place of the key the SDK makes for a write. Use the same key again to repeat a write safely across processes.
   * Lakeview takes 1 to 255 printable ASCII characters, not only spaces; any other key throws an `invalid_argument` error.
   * A read ignores it, and so do the few writes Lakeview reads no key for, such as making a test account.
   * An upload in parts is several writes and takes no key of yours.
   */
  idempotencyKey?: string;
  /** Stops the call: no further try or part is started once it is aborted, and a wait between two of them ends at once. */
  signal?: AbortSignal;
}

/** The caller's idempotency key when there is one that Lakeview takes, and a fresh key otherwise. */
function idempotencyKey(given: string | undefined): string {
  if (given === undefined) return crypto.randomUUID();
  if (given.length > 255 || given.trim() === '' || /[^\x20-\x7e]/.test(given)) {
    throw new LakeviewError('invalid_argument', 'idempotencyKey must be 1 to 255 printable ASCII characters.');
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

const DEFAULT_BASE_URL = 'https://withlakeview.com/api/v1';

/** An API request is sent at most this many times. */
const API_TRIES = 3;
/** Waited before the second try; doubled before the third. */
const API_RETRY_BASE_MS = 250;
const API_TIMEOUT_MS = 8_000;
/** The same for a request with a form body: its file has to travel, and Lakeview may check it before it answers. */
const API_FILE_TIMEOUT_MS = 300_000;
/** The same for a call that finishes an upload: Lakeview answers it when storage has put the parts together, which it waits up to 25 seconds for. */
const API_FINISH_TIMEOUT_MS = 30_000;

const STORAGE_TRIES = 3;
const STORAGE_RETRY_BASE_MS = 100;
/** How long the upload of one part may take, answer included. */
const STORAGE_PUT_MS = 300_000;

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

function defaultTimeoutMs(request: ApiRequest): number {
  if (request.form) return API_FILE_TIMEOUT_MS;
  const finishesUpload = request.method === 'POST' && /\/(finalize|replace-source)$/.test(request.path);
  return finishesUpload ? API_FINISH_TIMEOUT_MS : API_TIMEOUT_MS;
}

export class Http {
  // Private, so the token is not printed with the client, serialized with it or read from outside.
  readonly #token: string | undefined;
  readonly #fetch: typeof globalThis.fetch;
  readonly #sleep: ((milliseconds: number) => Promise<void>) | undefined;
  readonly #timeoutMs: number | undefined;
  /** Null in a browser, page or worker: some ignore a User-Agent set by a script, and the others ask the API's leave for it first. */
  readonly #userAgent: string | null;
  readonly baseUrl: string;

  constructor(options: ClientOptions) {
    // A runtime refuses such a token as a header value, and its error quotes the value.
    // That error would travel as the `cause` of a TransportError into the caller's logs.
    if (options.token && /[^\x21-\x7e]/.test(options.token)) {
      throw new LakeviewError(
        'invalid_argument',
        'The API token has a space, a line break or a character that cannot be sent in a header. A line break left at the end by reading the token from a file is the usual cause.',
      );
    }
    this.#token = options.token || undefined;
    // Called through a wrapper: some runtimes refuse a `fetch` called as another object's method.
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#sleep = options.sleep;
    this.#timeoutMs = options.timeoutMs;
    // Every browser names itself Mozilla, in a page and in a worker. Node, Bun, Deno and Workers do not.
    const inBrowser = typeof navigator !== 'undefined' && String(navigator.userAgent).startsWith('Mozilla/');
    this.#userAgent = inBrowser ? null : `lakeview-typescript-sdk/${VERSION}`;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  }

  /**
   * Waits between two tries. The wait ends at once, with the signal's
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
   * Sends one API request, trying again when no answer arrived or the error
   * says it is safe to. A write carries one idempotency key on every try, so a
   * retry never applies a change twice.
   */
  async send(request: ApiRequest, options: RequestOptions = {}): Promise<ApiResponse> {
    const query = new URLSearchParams(request.query ?? []).toString();
    const url = `${this.baseUrl}${request.path}${query ? `?${query}` : ''}`;
    const headers: Record<string, string> = { Accept: 'application/vnd.api+json', ...request.headers };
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

    const timeoutMs = this.#timeoutMs ?? defaultTimeoutMs(request);

    for (let attempt = 1; ; attempt++) {
      options.signal?.throwIfAborted();
      let failure: LakeviewError | null = null;
      let cause: unknown;
      try {
        const response = await this.#fetch(url, {
          method: request.method,
          headers,
          body,
          // A redirect could send a write to another address as a read. It is reported as an error instead.
          redirect: 'manual',
          signal: options.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), options.signal]) : AbortSignal.timeout(timeoutMs),
        });
        const text = await response.text();
        if (response.ok) return { status: response.status, body: parseJson(text) };
        failure = LakeviewError.fromAnswer(response.status, parseJson(text), response.headers.get('Retry-After'));
      } catch (error) {
        options.signal?.throwIfAborted();
        cause = error;
      }

      if (attempt >= API_TRIES || (failure && !failure.retryable)) {
        throw failure ?? new LakeviewError('transport', `${request.method} ${request.path} got no answer from the API in ${attempt} tries.`, {}, { cause });
      }
      await this.#pause(API_RETRY_BASE_MS * 2 ** (attempt - 1), options.signal);
      // Up to one second is added at random, so clients told to wait the same time do not all come back at the same moment.
      if (failure?.retryAfterSeconds != null) await this.#pause(failure.retryAfterSeconds * 1000 + Math.floor(Math.random() * 1000), options.signal);
    }
  }

  /**
   * Uploads one part to a presigned storage URL: without the API token, and
   * without following a redirect, which would hand the signed URL to another
   * host. `body` is made again for each try. Returns the part's `ETag` header
   * exactly as storage sent it, quotes included.
   */
  async putPart(url: string, body: () => BodyInit | Promise<BodyInit>, signal: AbortSignal | undefined): Promise<string> {
    const where = `Storage PUT ${withoutQuery(url)}`;
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
      // Made outside the `try`, so a file that cannot be read is the caller's error, not storage's.
      const part = await body();
      const limit = AbortSignal.timeout(STORAGE_PUT_MS);
      let failure: LakeviewError;
      try {
        const response = await this.#fetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: part,
          redirect: 'manual',
          signal: signal ? AbortSignal.any([limit, signal]) : limit,
        });
        await response.body?.cancel().catch(() => {});
        const etag = response.headers.get('ETag');
        if (response.ok && etag) return etag;
        const what = response.ok ? 'returned no ETag header' : `failed with HTTP ${response.status}`;
        failure = new LakeviewError('storage', `${where} ${what}.`, { status: response.status });
      } catch {
        signal?.throwIfAborted();
        // The transport's own error is not attached: its text can carry the full URL.
        failure = new LakeviewError('storage', `${where} got no answer.`);
      }
      const status = failure.status;
      const again = status === null || status >= 500 || status === 408 || status === 429;
      if (attempt >= STORAGE_TRIES || !again) throw failure;
      await this.#pause(STORAGE_RETRY_BASE_MS * 2 ** (attempt - 1), signal);
    }
  }
}
