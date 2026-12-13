// Plays one hub conformance case against the SDK. conformance/README.md
// defines the format; this file is the runner it asks every SDK to have.
import {
  ApiError,
  Lakeview,
  LakeviewError,
  verifyWebhookSignature,
  type AddLiveEventRegistrationParams,
  type ExportDestination,
  type ExportProgress,
  type UploadProgress,
  type UploadSource,
} from '../../src/index.ts';

export interface Exchange {
  request: {
    method: string;
    url: string;
    query: Record<string, string>;
    headers?: Record<string, string | null>;
    idempotency_key?: string | null;
    json?: unknown;
    text?: string;
  };
  wait_before_ms: number;
  response: { status?: number; headers?: Record<string, string>; json?: unknown; text?: string; network_error?: boolean };
}

export interface Case {
  id: string;
  kind: 'call' | 'webhook';
  secrets?: string[];
  body?: string;
  signature?: string | null;
  call?: { resource: string; method: string; args: Record<string, unknown> };
  files?: Record<string, string>;
  exchanges?: Exchange[];
  expect: {
    valid?: boolean;
    result?: unknown;
    error?: Record<string, unknown>;
    progress?: Record<string, number>[];
    files?: Record<string, string>;
  };
}

/** The folder a case runs in: `in/` holds its files, `out/` receives a download. */
export interface Workspace {
  open(name: string): Promise<UploadSource>;
  destination: ExportDestination;
  /** Every file under `out/`, path to content. Also fails when anything was written beside `in/` and `out/`. */
  written(): Promise<Record<string, string>>;
  remove(): Promise<void>;
}

const decoder = new TextDecoder();

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return keysA.length === keysB.length && keysA.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

const show = (value: unknown): string => JSON.stringify(value) ?? 'undefined';

async function bodyBytes(body: unknown): Promise<Uint8Array> {
  if (body === undefined || body === null) return new Uint8Array();
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  return new Uint8Array(await new Response(body as BodyInit).arrayBuffer());
}

/** The fake transport and sleep of one case. Differences are written down, and the request is still answered. */
class Script {
  readonly problems: string[] = [];
  #next = 0;
  #slept = 0;
  readonly #keys = new Map<string, string>();
  readonly #exchanges: Exchange[];

  constructor(exchanges: Exchange[]) {
    this.#exchanges = exchanges;
  }

  sleep = async (milliseconds: number): Promise<void> => {
    this.#slept += milliseconds;
  };

  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const number = this.#next + 1;
    const exchange = this.#exchanges[this.#next++];
    if (!exchange) {
      this.problems.push(`request ${number} (${init.method} ${String(input).split('?')[0]}) was sent after the last exchange`);
      return new Response('{}', { status: 500 });
    }
    const expected = exchange.request;
    const fail = (what: string): void => void this.problems.push(`request ${number}: ${what}`);

    const slept = this.#slept;
    this.#slept = 0;
    const wait = exchange.wait_before_ms;
    if (wait === 0 ? slept !== 0 : slept < wait || slept > wait + 1000) fail(`slept ${slept} ms before it, expected ${wait}`);

    const [url, queryString = ''] = String(input).split('?');
    if (init.method !== expected.method) fail(`method ${init.method}, expected ${expected.method}`);
    if (url !== expected.url) fail(`url ${url}, expected ${expected.url}`);
    const query = Object.fromEntries(new URLSearchParams(queryString));
    if (!same(query, expected.query)) fail(`query ${show(query)}, expected ${show(expected.query)}`);

    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(expected.headers ?? {})) {
      if (headers.get(name) !== value) fail(`header ${name} is ${show(headers.get(name))}, expected ${show(value)}`);
    }
    if ('idempotency_key' in expected) {
      const key = headers.get('Idempotency-Key');
      const label = expected.idempotency_key;
      if (label === null || label === undefined) {
        if (key !== null) fail('has an Idempotency-Key, expected none');
      } else if (!key) {
        fail('has no Idempotency-Key');
      } else {
        const known = this.#keys.get(label);
        if (known !== undefined && known !== key) fail(`Idempotency-Key differs from the earlier one labelled ${label}`);
        if (known === undefined && [...this.#keys.values()].includes(key)) fail(`Idempotency-Key repeats one with another label than ${label}`);
        this.#keys.set(label, key);
      }
    }
    if ('json' in expected || 'text' in expected) {
      const text = decoder.decode(await bodyBytes(init.body));
      if ('text' in expected && text !== expected.text) fail(`body ${show(text)}, expected ${show(expected.text)}`);
      if ('json' in expected) {
        let sent: unknown;
        try {
          sent = JSON.parse(text);
        } catch {
          sent = undefined;
        }
        if (!same(sent, expected.json)) fail(`json ${show(sent)}, expected ${show(expected.json)}`);
      }
    }

    const answer = exchange.response;
    if (answer.network_error) throw new TypeError('fetch failed');
    const body = 'json' in answer ? JSON.stringify(answer.json) : (answer.text ?? null);
    const status = answer.status ?? 200;
    return new Response([204, 205, 304].includes(status) ? null : (body ?? ''), { status, headers: answer.headers ?? {} });
  };

  finish(): void {
    if (this.#next < this.#exchanges.length) this.problems.push(`${this.#exchanges.length - this.#next} exchanges were left over`);
    if (this.#slept !== 0) this.problems.push(`slept ${this.#slept} ms after the last exchange`);
  }
}

const camel = (name: string): string => name.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase());
const camelKeys = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).map(([key, item]) => [camel(key), item]));

/** The one SDK call a case names, and the value the Calls table compares `result` with. */
async function call(lakeview: Lakeview, kase: Case, workspace: Workspace, events: unknown[]): Promise<unknown> {
  const { resource, method, args } = kase.call!;
  const name = `${resource}.${method}`;
  const pauseAfter = args.pause_after as number | undefined;
  const wantsProgress = kase.expect.progress !== undefined || pauseAfter !== undefined;
  const onUpload = (progress: UploadProgress): boolean => {
    events.push({ bytes_uploaded: progress.bytesUploaded, total_bytes: progress.totalBytes, parts_completed: progress.partsCompleted, total_parts: progress.totalParts });
    return events.length !== pauseAfter;
  };
  const onExport = (progress: ExportProgress): boolean => {
    events.push({ objects_completed: progress.objectsCompleted, total_objects: progress.totalObjects, bytes_downloaded: progress.bytesDownloaded });
    return events.length !== pauseAfter;
  };
  const defined = (values: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  const ids = async (list: AsyncIterable<{ id: string }>): Promise<{ ids: string[] }> => {
    const found: string[] = [];
    for await (const item of list) found.push(item.id);
    return { ids: found };
  };
  const uploaded = (result: { complete: boolean; session: { id: string }; video: { id: string } | null }) => ({
    complete: result.complete,
    session_id: result.session.id,
    video_id: result.video?.id ?? null,
  });
  const exported = (outcome: { downloadedKeys: string[]; paused: boolean }) => ({ downloaded_keys: outcome.downloadedKeys, paused: outcome.paused });
  const waitOptions = defined({ maxPolls: args.max_polls });

  switch (name) {
    case 'videos.get':
      return { id: (await lakeview.videos.get(args.video_id as string)).id };
    case 'videos.delete':
      return (await lakeview.videos.delete(args.video_id as string)) ?? null;
    case 'videos.renditions':
      return ids(lakeview.videos.renditions(args.video_id as string));
    case 'videos.list':
      return ids(lakeview.videos.list());
    case 'stats.dailyRows':
      return ids(lakeview.stats.dailyRows());
    case 'operations.wait': {
      const operation = await lakeview.operations.wait(args.operation_id as string, waitOptions);
      return { id: operation.id, status: operation.status };
    }
    case 'uploads.start':
      return uploaded(
        await lakeview.uploads.start(
          await workspace.open(args.file as string),
          defined({
            contentType: args.content_type,
            sourceMetadata: args.source_metadata && camelKeys(args.source_metadata as Record<string, unknown>),
            folderId: args.folder_id,
            onProgress: wantsProgress ? onUpload : undefined,
          }),
        ),
      );
    case 'uploads.resume':
      return uploaded(
        await lakeview.uploads.resume(
          args.upload_session_id as string,
          await workspace.open(args.file as string),
          defined({ onProgress: wantsProgress ? onUpload : undefined }),
        ),
      );
    case 'exports.video':
      return exported(
        await lakeview.exports.video(args.video_id as string, workspace.destination, defined({ tiers: args.tiers, onProgress: wantsProgress ? onExport : undefined })),
      );
    case 'exports.library':
      return exported(
        await lakeview.exports.library(workspace.destination, { ...defined({ tiers: args.tiers, onProgress: wantsProgress ? onExport : undefined }), ...waitOptions }),
      );
    case 'liveEvents.list':
      return ids(lakeview.liveEvents.list());
    case 'liveEvents.createRegistration': {
      const registration = await lakeview.liveEvents.createRegistration(
        args.live_event_id as string,
        {
          firstName: args.first_name as string,
          lastName: args.last_name as string,
          email: args.email as string,
          ...(defined({ notify: args.notify }) as Pick<AddLiveEventRegistrationParams, 'notify'>),
        },
      );
      return { id: registration.id, join_url: registration.joinUrl };
    }
    default:
      throw new Error(`the runner has no line for ${name}`);
  }
}

/** What a case's `expect.error` keys read from an error. */
function errorValues(error: LakeviewError): Record<string, unknown> {
  const values = error as unknown as Record<string, unknown>;
  return {
    kind: error.kind,
    code: values.code,
    status: values.status,
    category: values.category,
    title: values.title,
    detail: values.detail,
    remediation: values.remediation,
    retryable: values.retryable,
    retry_after_seconds: values.retryAfterSeconds,
    docs_url: values.docsUrl,
    field: values.field,
    operation_id: values.operationId,
    operation_type: values.operationType,
    last_status: values.lastStatus,
    max_polls: values.maxPolls,
    error_class: values.errorClass,
    error_reason: values.errorReason,
  };
}

/** Runs one case and returns what differed; an empty list means it passed. */
export async function runCase(kase: Case, makeWorkspace: (files: Record<string, string>) => Promise<Workspace>): Promise<string[]> {
  if (kase.kind === 'webhook') {
    const valid = await verifyWebhookSignature(kase.body!, kase.signature, kase.secrets!);
    return valid === kase.expect.valid ? [] : [`the check answered ${valid}, expected ${kase.expect.valid}`];
  }

  const script = new Script(kase.exchanges ?? []);
  const lakeview = new Lakeview({ baseUrl: 'https://api.example.test/api/v1', token: 'test-token', fetch: script.fetch, sleep: script.sleep });
  const workspace = await makeWorkspace(kase.files ?? {});
  const problems = script.problems;
  const events: unknown[] = [];
  try {
    let result: unknown;
    let error: unknown;
    try {
      result = await call(lakeview, kase, workspace, events);
    } catch (thrown) {
      error = thrown;
    }
    script.finish();

    if (kase.expect.error) {
      if (!(error instanceof LakeviewError)) {
        problems.push(error === undefined ? `returned ${show(result)}, expected the error ${show(kase.expect.error)}` : `threw ${String(error)}, which is not a LakeviewError`);
      } else {
        const actual = errorValues(error);
        for (const [key, expected] of Object.entries(kase.expect.error)) {
          if (!same(actual[key] ?? null, expected)) problems.push(`error ${key} is ${show(actual[key] ?? null)}, expected ${show(expected)}`);
        }
        if (error instanceof ApiError !== Object.hasOwn(kase.expect.error, 'code') && Object.hasOwn(kase.expect.error, 'code')) {
          problems.push('an API error must be an ApiError');
        }
      }
    } else if (error !== undefined) {
      problems.push(`threw ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
    } else if (!same(result, kase.expect.result)) {
      problems.push(`returned ${show(result)}, expected ${show(kase.expect.result)}`);
    }

    if (kase.expect.progress && !same(events, kase.expect.progress)) {
      problems.push(`progress ${show(events)}, expected ${show(kase.expect.progress)}`);
    }
    const written = await workspace.written();
    if (kase.expect.files ? !same(written, kase.expect.files) : false) {
      problems.push(`out/ holds ${show(written)}, expected ${show(kase.expect.files)}`);
    }
  } catch (failure) {
    problems.push(String(failure));
  } finally {
    await workspace.remove();
  }
  return problems;
}
