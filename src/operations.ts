import { InvalidArgumentError, OperationFailedError, OperationTimedOutError, UnexpectedOperationStatusError, waitSeconds } from './errors.ts';
import type { Operation, OperationMeta } from './generated/models.ts';
import { OperationsOperations } from './generated/resources.ts';
import { traced, type Http, type RequestOptions } from './http.ts';

/** Used when the server names no wait, so the SDK never polls without a pause. */
const DEFAULT_POLL_AFTER_SECONDS = 2;
/** How many polls a wait makes before it gives up, so a server that never finishes cannot hold the caller for ever. */
export const DEFAULT_MAX_POLLS = 600;

export interface WaitOptions {
  /** How many polls to make before giving up. Defaults to 600. */
  maxPolls?: number;
  /** Stops the wait: it ends at once, and no further poll is sent. */
  signal?: AbortSignal;
  /** Sent as `X-Trace-Id` on every poll; it must be a ULID. Without one the SDK makes a fresh ULID for the wait. */
  traceId?: string;
}

/** What a wait needs to know about the thing it polls: an Operation, or an Export, which has the same statuses. */
export interface Polled {
  id: string;
  type: string;
  status: string;
  error: { class: string | null; reason: string | null } | null;
  /** How long the server asks to wait before the next poll, as it came from the wire. */
  pollAfterSeconds: unknown;
}

/**
 * Every blocking wait polls through this loop, so an Operation and a library
 * Export pause and give up the same way. Returns the answer of the poll that
 * saw `succeeded`.
 */
export async function pollUntilSucceeded<T>(
  http: Http,
  id: string,
  options: WaitOptions,
  poll: () => Promise<T>,
  describe: (latest: T) => Polled,
): Promise<T> {
  const maxPolls = options.maxPolls ?? DEFAULT_MAX_POLLS;
  if (!Number.isInteger(maxPolls) || maxPolls < 1) throw new InvalidArgumentError('maxPolls must be a whole number, 1 or more.');

  for (let attempt = 1; ; attempt++) {
    options.signal?.throwIfAborted();
    const latest = await poll();
    const state = describe(latest);
    if (state.status === 'succeeded') return latest;
    if (state.status === 'failed' || state.status === 'cancelled') {
      throw new OperationFailedError(state.id, state.type, state.status, state.error?.class ?? null, state.error?.reason ?? null);
    }
    if (state.status !== 'queued' && state.status !== 'running') throw new UnexpectedOperationStatusError(id, state.status);
    // A wait after the final poll would only delay the timeout.
    if (attempt >= maxPolls) throw new OperationTimedOutError(id, state.status, maxPolls);
    // A wait that is not a number (a proxy's rewrite, say) counts as none: a poll loop must never run without a pause.
    await http.waitAsAsked(waitSeconds(typeof state.pollAfterSeconds === 'number' ? state.pollAfterSeconds : DEFAULT_POLL_AFTER_SECONDS), options.signal);
  }
}

export type TrackedOperation = Operation & { meta?: OperationMeta };

const describeOperation = (operation: TrackedOperation): Polled => ({
  id: operation.id,
  type: operation.type,
  status: operation.status,
  error: operation.error,
  pollAfterSeconds: operation.pollAfterSeconds ?? operation.meta?.pollAfterSeconds,
});

/** Follows one Operation. Built without sending a request: `latest` is null until `refresh()` or `wait()` asks the server. */
export class OperationHandle {
  readonly id: string;
  /** The Operation as the server last sent it. */
  latest: TrackedOperation | null;
  readonly #http: Http;
  readonly #get: (operationId: string, options: RequestOptions) => Promise<TrackedOperation>;

  /** Built by `operations.track()`. */
  constructor(http: Http, get: (operationId: string, options: RequestOptions) => Promise<TrackedOperation>, id: string, latest: TrackedOperation | null = null) {
    this.#http = http;
    this.#get = get;
    this.id = id;
    this.latest = latest;
  }

  async refresh(options: { signal?: AbortSignal; traceId?: string } = {}): Promise<TrackedOperation> {
    this.latest = await this.#get(this.id, callOptions(options));
    return this.latest;
  }

  /**
   * Polls at the pace the server asks for and returns the Operation once it
   * has succeeded. Throws OperationFailedError when it ends `failed` or
   * `cancelled`, and OperationTimedOutError when it is not final after the last poll.
   */
  async wait(options: WaitOptions = {}): Promise<TrackedOperation> {
    const known = this.latest;
    if (known && ['succeeded', 'failed', 'cancelled'].includes(known.status)) {
      return pollUntilSucceeded(this.#http, this.id, { ...options, maxPolls: 1 }, async () => known, describeOperation);
    }
    const call = traced(options);
    return pollUntilSucceeded(this.#http, this.id, call, () => this.refresh(call), describeOperation);
  }
}

export class Operations extends OperationsOperations {
  /** A handle to follow the Operation with. Pass the Operation itself when you have it, and a finished one is not asked for again. */
  track(operation: string | TrackedOperation): OperationHandle {
    const get = (operationId: string, options: RequestOptions) => this.opOperationsShow(operationId, options);
    return typeof operation === 'string'
      ? new OperationHandle(this.http, get, operation)
      : new OperationHandle(this.http, get, operation.id, operation);
  }

  /**
   * Polls the Operation at the pace the server asks for and returns it once it
   * has succeeded. Throws OperationFailedError when it ends `failed` or
   * `cancelled`, and OperationTimedOutError when it is not final after the last poll.
   */
  wait(operationId: string, options: WaitOptions = {}): Promise<TrackedOperation> {
    return this.track(operationId).wait(options);
  }
}

/** The request options of one SDK call that sends several requests: its signal, and one trace id for all of them. */
export function callOptions(options: { signal?: AbortSignal; traceId?: string }): RequestOptions {
  const { traceId } = traced(options);
  return options.signal ? { signal: options.signal, traceId } : { traceId };
}
