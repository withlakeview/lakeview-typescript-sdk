import type { OperationCost } from './generated/models.ts';

/** Every error the SDK raises itself extends this, so one `instanceof` catches them all. `kind` tells them apart. */
export class LakeviewError extends Error {
  readonly kind: string;

  constructor(kind: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.kind = kind;
  }
}

/** The error codes the API documents, each with the category an error has when its body names none. */
const CATEGORY_BY_CODE = {
  validation_failed: 'invalid_request',
  resource_not_found: 'invalid_request',
  method_not_allowed: 'invalid_request',
  idempotency_key_reused: 'invalid_request',
  idempotency_conflict_in_flight: 'invalid_request',
  live_stream_state_conflict: 'invalid_request',
  conflict: 'invalid_request',
  request_rejected: 'invalid_request',
  forbidden: 'authorization',
  missing_ability: 'authorization',
  team_blocked: 'authorization',
  unauthenticated: 'authentication',
  rate_limited: 'rate_limit',
  storage_quota_exceeded: 'quota',
  feature_not_on_plan: 'quota',
  allowance_exceeded: 'quota',
  overage_budget_exceeded: 'quota',
  live_allowance_exhausted: 'quota',
  live_concurrency_limit_reached: 'quota',
  provider_budget_exhausted: 'provider',
  live_capacity_unavailable: 'provider',
  live_disabled: 'provider',
  live_bridge_dispatch_failed: 'provider',
  service_unavailable: 'server',
  server_error: 'server',
} as const;

export type ApiErrorCode = keyof typeof CATEGORY_BY_CODE;
export type ApiErrorKind = ApiErrorCode | 'unknown';

/** Used when the server sends no wait, a zero or a negative one: a shorter wait would become a busy loop. */
const MIN_WAIT_SECONDS = 1;
/** One answer from the server must not hold the caller for longer than this. */
const MAX_WAIT_SECONDS = 300;

/** Rounds up, so half a second waits a full one and never less than asked. Anything that is not a number waits the shortest time. */
export function waitSeconds(seconds: unknown): number {
  if (typeof seconds !== 'number' || Number.isNaN(seconds)) return MIN_WAIT_SECONDS;
  return Math.max(MIN_WAIT_SECONDS, Math.min(MAX_WAIT_SECONDS, Math.ceil(seconds)));
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/**
 * The cost sits in the document's top-level `meta`, beside `errors`. A cost
 * block that cannot be read gives null: it must not hide the denial it came with.
 */
function costFrom(body: unknown): OperationCost | null {
  const cost = isObject(body) && isObject(body.meta) ? body.meta.cost : null;
  if (!isObject(cost) || typeof cost.verdict !== 'string' || !Array.isArray(cost.meters)) return null;
  if (typeof cost.would_incur_overage !== 'boolean' || typeof cost.would_cross_budget !== 'boolean') return null;
  const meters = [];
  for (const meter of cost.meters) {
    if (!isObject(meter) || typeof meter.meter !== 'string' || typeof meter.unit !== 'string') return null;
    if (typeof meter.estimated_quantity !== 'number') return null;
    meters.push({ meter: meter.meter, estimatedQuantity: meter.estimated_quantity, unit: meter.unit });
  }
  return {
    meters,
    wouldIncurOverage: cost.would_incur_overage,
    wouldCrossBudget: cost.would_cross_budget,
    verdict: cost.verdict as OperationCost['verdict'],
    reason: stringOrNull(cost.reason),
    estimatedCost: typeof cost.estimated_cost === 'number' ? cost.estimated_cost : null,
  };
}

/** One entry of an error answer. A failed validation sends one for each field that was refused. */
export interface ApiErrorEntry {
  code: string | null;
  title: string | null;
  detail: string | null;
  /** The body field the entry is about, as a JSON pointer such as `/title`. */
  pointer: string | null;
  /** The query parameter or header the entry is about. */
  parameter: string | null;
}

/**
 * An error answer from the API. `kind` is the server's error code when the SDK
 * knows it and `unknown` otherwise; `code` is always what the server sent.
 * `code`, `title` and `detail` are those of the first entry; `errors` has them all.
 */
export class ApiError extends LakeviewError {
  declare readonly kind: ApiErrorKind;
  /** The server's error code; empty when the body carried none. */
  readonly code: string;
  readonly status: number;
  readonly category: string | null;
  readonly title: string | null;
  readonly detail: string | null;
  readonly remediation: string | null;
  /** What the server says; when it says nothing, true only for a 429 or a 5xx. */
  readonly retryable: boolean;
  /** Between 1 and 300, or null when the server named no wait. */
  readonly retryAfterSeconds: number | null;
  readonly docsUrl: string | null;
  /** The cost estimate the server sends with a quota or budget refusal. */
  readonly cost: OperationCost | null;
  /** Every entry the server sent, in its order. Read it to show which fields a `validation_failed` refused. */
  readonly errors: ApiErrorEntry[];

  /** Names this request in Lakeview's logs. Quote it when you write to support. */
  readonly traceId: string;

  /** Reads any error body, even a broken one (a proxy's HTML page, say). It never throws. */
  constructor(status: number, body: unknown, retryAfterHeader: string | null, traceId: string) {
    const errors = isObject(body) ? body.errors : null;
    const first = Array.isArray(errors) && isObject(errors[0]) ? errors[0] : {};
    const meta = isObject(first.meta) ? first.meta : {};
    const code = stringOrNull(first.code);
    const known = code !== null && Object.hasOwn(CATEGORY_BY_CODE, code);
    const title = stringOrNull(first.title);
    const detail = stringOrNull(first.detail);

    super(known ? code : 'unknown', `${detail ?? title ?? `The API answered ${status}${code ? ` (${code})` : ''}.`} (trace id ${traceId})`);
    this.traceId = traceId;
    this.code = code ?? '';
    this.status = status;
    this.category = stringOrNull(meta.category) ?? (known ? CATEGORY_BY_CODE[code as ApiErrorCode] : null);
    this.title = title;
    this.detail = detail;
    this.remediation = stringOrNull(meta.remediation);
    this.retryable = typeof meta.retryable === 'boolean' ? meta.retryable : status === 429 || status >= 500;
    const seconds = numberOrNull(meta.retry_after_seconds) ?? numberOrNull(retryAfterHeader);
    this.retryAfterSeconds = seconds === null ? null : waitSeconds(seconds);
    this.docsUrl = isObject(first.links) ? stringOrNull(first.links.about) : null;
    this.cost = costFrom(body);
    this.errors = (Array.isArray(errors) ? errors : []).filter(isObject).map((entry) => {
      const source = isObject(entry.source) ? entry.source : {};
      return {
        code: stringOrNull(entry.code),
        title: stringOrNull(entry.title),
        detail: stringOrNull(entry.detail),
        pointer: stringOrNull(source.pointer),
        parameter: stringOrNull(source.parameter),
      };
    });
  }
}

/**
 * A successful answer left out, or sent as null, a field the API always sends.
 * The request may have done its work on the server: read the resource again
 * before sending a write a second time.
 */
export class MissingFieldError extends LakeviewError {
  declare readonly kind: 'missing_field';
  readonly retryable = false;
  /** The field's name as the API spells it, without its parents. */
  readonly field: string;
  readonly status: number;

  constructor(field: string, status: number) {
    super('missing_field', `The response has no value for \`${field}\`, which the API always sends. The request may have succeeded on the server.`);
    this.field = field;
    this.status = status;
  }
}

/** A list could not be read whole. When `retryable` is true the list changed while it was read: ask for it again. */
export class ListPagingError extends LakeviewError {
  declare readonly kind: 'list_paging';
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super('list_paging', message);
    this.retryable = retryable;
  }
}

/** No answer arrived on any try of an API request: Lakeview was unreachable or too slow. */
export class TransportError extends LakeviewError {
  declare readonly kind: 'transport';
  /** The id every try was sent with. Quote it when you write to support. */
  readonly traceId: string;

  constructor(method: string, path: string, tries: number, traceId: string, cause: unknown) {
    super('transport', `${method} ${path} got no answer from the API in ${tries} tries (trace id ${traceId}).`, { cause });
    this.traceId = traceId;
  }
}

/** A waited Operation or Export ended `failed` or `cancelled`. */
export class OperationFailedError extends LakeviewError {
  declare readonly kind: 'operation_failed';
  readonly operationId: string;
  readonly operationType: string;
  readonly status: string;
  readonly errorClass: string | null;
  readonly errorReason: string | null;

  constructor(operationId: string, operationType: string, status: string, errorClass: string | null, errorReason: string | null) {
    super('operation_failed', `Operation ${operationId} (${operationType}) ended ${status}${errorReason ? `: ${errorReason}` : ''}.`);
    this.operationId = operationId;
    this.operationType = operationType;
    this.status = status;
    this.errorClass = errorClass;
    this.errorReason = errorReason;
  }
}

/** A waited Operation or Export was still queued or running after its last poll. */
export class OperationTimedOutError extends LakeviewError {
  declare readonly kind: 'operation_timed_out';
  readonly operationId: string;
  readonly lastStatus: string;
  readonly maxPolls: number;

  constructor(operationId: string, lastStatus: string, maxPolls: number) {
    super('operation_timed_out', `Operation ${operationId} was still ${lastStatus} after ${maxPolls} polls.`);
    this.operationId = operationId;
    this.lastStatus = lastStatus;
    this.maxPolls = maxPolls;
  }
}

/** An Operation has a status this version of the SDK does not know, so it cannot tell whether to keep waiting. */
export class UnexpectedOperationStatusError extends LakeviewError {
  declare readonly kind: 'unexpected_operation_status';
  readonly operationId: string;
  readonly status: string;

  constructor(operationId: string, status: string) {
    super('unexpected_operation_status', `Operation ${operationId} has the status "${status}", which this SDK does not know.`);
    this.operationId = operationId;
    this.status = status;
  }
}

/**
 * A request to a presigned storage URL failed for good. The URL's query string
 * is a working credential, so the message names only the host and path, and the
 * transport's own error is not attached: its text can carry the full URL.
 */
export class StorageError extends LakeviewError {
  declare readonly kind: 'storage';
  /** Null when no answer arrived. */
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super('storage', message);
    this.status = status;
  }
}

/** An export manifest has a key that would write outside the destination. No object of that manifest was downloaded. */
export class UnsafeExportKeyError extends LakeviewError {
  declare readonly kind: 'unsafe_export_key';

  constructor(message: string) {
    super('unsafe_export_key', message);
  }
}

/** An Export succeeded but its answer carried no manifest, so there is nothing to download from. */
export class ExportManifestMissingError extends LakeviewError {
  declare readonly kind: 'export_manifest_missing';
  readonly exportId: string;

  constructor(exportId: string) {
    super('export_manifest_missing', `Export ${exportId} succeeded without a manifest.`);
    this.exportId = exportId;
  }
}

/** The download URLs expired, and the manifest read again no longer lists an object that was still to be downloaded. */
export class ExportObjectMissingError extends LakeviewError {
  declare readonly kind: 'export_object_missing';
  readonly key: string;

  constructor(key: string) {
    super('export_object_missing', `Object "${key}" is no longer in the manifest that was read again.`);
    this.key = key;
  }
}

/** The caller's input cannot work: a missing or empty file, an empty id, a trace id that is not a ULID, a token that cannot be a header. */
export class InvalidArgumentError extends LakeviewError {
  declare readonly kind: 'invalid_argument';

  constructor(message: string) {
    super('invalid_argument', message);
  }
}
