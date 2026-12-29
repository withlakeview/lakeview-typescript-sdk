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

/** The error codes the API documents, each with the category an error has when its body names none. */
const CATEGORY_BY_CODE = {
  validation_failed: 'invalid_request',
  resource_not_found: 'invalid_request',
  method_not_allowed: 'invalid_request',
  idempotency_key_reused: 'invalid_request',
  idempotency_conflict_in_flight: 'invalid_request',
  live_stream_state_conflict: 'invalid_request',
  live_event_not_live: 'invalid_request',
  event_file_wrong_type: 'invalid_request',
  event_file_too_large: 'invalid_request',
  event_file_limit_reached: 'invalid_request',
  event_file_infected: 'invalid_request',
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
  overage_limit_reached: 'quota',
  live_allowance_exhausted: 'quota',
  live_concurrency_limit_reached: 'quota',
  provider_budget_exhausted: 'provider',
  live_capacity_unavailable: 'provider',
  live_bridge_dispatch_failed: 'provider',
  upload_size_unverified: 'server',
  event_file_check_unavailable: 'server',
  service_unavailable: 'server',
  server_error: 'server',
} as const;

export type ApiErrorCode = keyof typeof CATEGORY_BY_CODE;

/**
 * What an error is. An error answer from the API has the server's error code
 * when the SDK knows it and `unknown` otherwise. The SDK's own are:
 * - `missing_field`: a successful answer left out, or sent as null, the field named in `field`, which the API always sends. The request may have done its work on the server.
 * - `list_paging`: a list could not be read whole. When `retryable` is true it changed while it was read: ask for it again.
 * - `transport`: no answer arrived on any try of an API request.
 * - `storage`: a request to a presigned storage URL failed for good. `status` is null when no answer arrived.
 * - `invalid_argument`: the caller's input cannot work, and nothing was sent.
 */
export type ErrorKind = ApiErrorCode | 'unknown' | 'missing_field' | 'list_paging' | 'transport' | 'storage' | 'invalid_argument';

/** Used when the server sends a zero or a negative wait: a shorter wait would become a busy loop. */
const MIN_WAIT_SECONDS = 1;
/** One answer from the server must not hold the caller for longer than this. */
const MAX_WAIT_SECONDS = 300;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/** What an error carries beside its kind and message. Each is null, empty or false when the error has no value for it. */
export interface ErrorFields {
  code: string;
  status: number | null;
  category: string | null;
  title: string | null;
  detail: string | null;
  remediation: string | null;
  retryable: boolean;
  retryAfterSeconds: number | null;
  docsUrl: string | null;
  errors: ApiErrorEntry[];
  field: string | null;
  body: unknown;
}

/** The one error the SDK throws. `kind` says what happened; an error answer from the API also carries what the server sent. */
export class LakeviewError extends Error implements ErrorFields {
  readonly kind: ErrorKind;
  /** The server's error code, that of the first entry; empty when there is none. */
  readonly code: string;
  /** The HTTP status of the answer; null when there was none. */
  readonly status: number | null;
  readonly category: string | null;
  readonly title: string | null;
  readonly detail: string | null;
  readonly remediation: string | null;
  /** For an API error, what the server says; when it says nothing, true only for a 429 or a 5xx. */
  readonly retryable: boolean;
  /** Between 1 and 300, or null when the server named no wait. */
  readonly retryAfterSeconds: number | null;
  readonly docsUrl: string | null;
  /** Every entry the server sent, in its order. Read it to show which fields a `validation_failed` refused. */
  readonly errors: ApiErrorEntry[];
  /** For `missing_field`: the field's name as the API spells it, without its parents. */
  readonly field: string | null;
  /** The body of an error answer as it was parsed, with whatever the server sent beside `errors`. */
  readonly body: unknown;

  constructor(kind: ErrorKind, message: string, fields: Partial<ErrorFields> = {}, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LakeviewError';
    this.kind = kind;
    this.code = fields.code ?? '';
    this.status = fields.status ?? null;
    this.category = fields.category ?? null;
    this.title = fields.title ?? null;
    this.detail = fields.detail ?? null;
    this.remediation = fields.remediation ?? null;
    this.retryable = fields.retryable ?? false;
    this.retryAfterSeconds = fields.retryAfterSeconds ?? null;
    this.docsUrl = fields.docsUrl ?? null;
    this.errors = fields.errors ?? [];
    this.field = fields.field ?? null;
    this.body = fields.body;
  }

  /** Reads any error answer, even a broken one (a proxy's HTML page, say). It never throws. */
  static fromAnswer(status: number, body: unknown, retryAfterHeader: string | null): LakeviewError {
    const errors = isObject(body) ? body.errors : null;
    const first = Array.isArray(errors) && isObject(errors[0]) ? errors[0] : {};
    const meta = isObject(first.meta) ? first.meta : {};
    const code = stringOrNull(first.code);
    const known = code !== null && Object.hasOwn(CATEGORY_BY_CODE, code);
    const title = stringOrNull(first.title);
    const detail = stringOrNull(first.detail);
    const seconds = numberOrNull(meta.retry_after_seconds) ?? numberOrNull(retryAfterHeader);

    return new LakeviewError(known ? (code as ApiErrorCode) : 'unknown', detail ?? title ?? `The API answered ${status}${code ? ` (${code})` : ''}.`, {
      code: code ?? '',
      status,
      category: stringOrNull(meta.category) ?? (known ? CATEGORY_BY_CODE[code as ApiErrorCode] : null),
      title,
      detail,
      remediation: stringOrNull(meta.remediation),
      retryable: typeof meta.retryable === 'boolean' ? meta.retryable : status === 429 || status >= 500,
      // Rounded up, so half a second waits a full one and never less than asked.
      retryAfterSeconds: seconds === null ? null : Math.max(MIN_WAIT_SECONDS, Math.min(MAX_WAIT_SECONDS, Math.ceil(seconds))),
      docsUrl: isObject(first.links) ? stringOrNull(first.links.about) : null,
      errors: (Array.isArray(errors) ? errors : []).filter(isObject).map((entry) => {
        const source = isObject(entry.source) ? entry.source : {};
        return {
          code: stringOrNull(entry.code),
          title: stringOrNull(entry.title),
          detail: stringOrNull(entry.detail),
          pointer: stringOrNull(source.pointer),
          parameter: stringOrNull(source.parameter),
        };
      }),
      body,
    });
  }

  /** A successful answer left out, or sent as null, a field the API always sends. */
  static missingField(field: string, status: number): LakeviewError {
    return new LakeviewError('missing_field', `The response has no value for \`${field}\`, which the API always sends. The request may have succeeded on the server.`, { field, status });
  }
}
