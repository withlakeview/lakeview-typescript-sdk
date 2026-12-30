import { LakeviewError } from './errors.ts';
import { INCLUDED, SHAPES } from './generated/ops.ts';
import type { ApiResponse, Http, RequestOptions } from './http.ts';
import { List } from './list.ts';
import { isObject, pathSegment, queryPairs, Wire, type OperationSpec } from './wire.ts';

const wire = new Wire(SHAPES, INCLUDED);

/**
 * How many times in all a page-numbered list is read from page 1, first read
 * included, before the SDK gives up on one that keeps getting shorter.
 */
const PAGED_LIST_READS = 3;

type Params = object | undefined;

/** The part every resource shares: it sends an operation and reads the answer into its model. */
export class ResourceBase {
  protected readonly http: Http;

  constructor(http: Http) {
    this.http = http;
  }

  async #send(spec: OperationSpec, ids: string[], params: Params, options: RequestOptions | undefined, paging: [string, string][] = []): Promise<ApiResponse> {
    let next = 0;
    const path = spec.path.replace(/\{\w+\}/g, () => pathSegment(ids[next++] ?? ''));
    const request: Parameters<Http['send']>[0] = { method: spec.method, path, query: paging };
    if (spec.dryRun) request.headers = { Prefer: 'dry-run' };
    if (typeof FormData !== 'undefined' && params instanceof FormData) {
      request.form = params;
    } else if (params) {
      request.query = [...queryPairs(spec, params as Record<string, unknown>), ...paging];
      // Without a body, a key that is no query parameter would be dropped unseen. The usual cause is request options passed in the place of the parameters.
      const stray = spec.body === undefined ? Object.keys(params).find((key) => !Object.hasOwn(spec.query, key)) : undefined;
      if (stray !== undefined) throw new LakeviewError('invalid_argument', `${stray} is not a parameter of this call. Request options go in the argument after the parameters.`);
      if (spec.body !== undefined && spec.body !== 'multipart') {
        // A query parameter left in the body would be sent twice, and the API refuses a body key it does not know.
        const body = Object.fromEntries(Object.entries(params).filter(([key]) => !Object.hasOwn(spec.query, key)));
        request.json = wire.write(spec.body, body);
      }
    }
    return this.http.send(request, options);
  }

  /** For an operation that answers with no content. */
  protected async sendNone(spec: OperationSpec, ids: string[], params: Params, options?: RequestOptions): Promise<void> {
    await this.#send(spec, ids, params, options);
  }

  /** For an operation that answers with one resource. */
  protected async sendOne<T>(spec: OperationSpec, ids: string[], params: Params, options?: RequestOptions): Promise<T> {
    const { status, body } = await this.#send(spec, ids, params, options);
    const document = isObject(body) ? body : {};
    return wire.resource(spec.model!, document.data, document.included, status) as T;
  }

  /** For an operation that answers with many resources, whichever way the API pages them. */
  protected sendList<T extends { id: string }>(spec: OperationSpec, ids: string[], params: Params, options?: RequestOptions): List<T> {
    const page: PageReader<T> = async (paging) => {
      const { status, body } = await this.#send(spec, ids, params ?? {}, options, paging);
      const document = isObject(body) ? body : {};
      if (!Array.isArray(document.data)) throw LakeviewError.missingField('data', status);
      const items = document.data.map((resource) => wire.resource(spec.model!, resource, document.included, status) as T);
      return { status, items, meta: isObject(document.meta) ? document.meta : {} };
    };
    if (spec.result === 'pages') return new List(() => this.#everyPage(page));
    if (spec.result === 'cursor') return new List(() => this.#everyCursorPage(page));
    return new List(async function* () {
      yield* (await page([])).items;
    });
  }

  /** For a write that answers with many resources: sent once, when it is called. */
  protected async sendMany<T extends { id: string }>(spec: OperationSpec, ids: string[], params: Params, options?: RequestOptions): Promise<T[]> {
    const items: T[] = [];
    for await (const item of this.sendList<T>(spec, ids, params, options)) items.push(item);
    return items;
  }

  /**
   * Pages are counted by position, so an item deleted between two requests
   * moves a later item onto a page already read, where it is never seen. So
   * when `meta.total` drops below the highest total seen in this read, the list
   * is read again from page 1. Nothing can be handed out before the last page
   * is in, because a second read replaces the first.
   *
   * A list that grows is not read again: busy lists grow all the time. An added
   * item only pushes one already read onto the next page; it is kept once, where
   * it was last read.
   */
  async *#everyPage<T extends { id: string }>(page: PageReader<T>): AsyncGenerator<T, void, undefined> {
    for (let read = 1; ; read++) {
      const items = await this.#readPagesOnce(page, read === PAGED_LIST_READS);
      if (items) {
        yield* items;
        return;
      }
    }
  }

  /** One walk from page 1. Null when `meta.total` dropped, so the walk must start over; on the last read that throws instead. */
  async #readPagesOnce<T extends { id: string }>(page: PageReader<T>, lastRead: boolean): Promise<T[] | null> {
    const items = new Map<string, T>();
    let highestTotal: number | null = null;
    let firstLastPage: number | null = null;
    for (let number = 1; ; number++) {
      const { status, items: pageItems, meta } = await page([['page', String(number)]]);
      const lastPage = requiredNumber(meta, 'last_page', status);
      const total = requiredNumber(meta, 'total', status);
      firstLastPage ??= lastPage;

      if (highestTotal !== null && total < highestTotal) {
        if (lastRead) {
          throw pagingError('The list kept getting shorter while its pages were read, so it cannot be read whole. Ask for it again later.', true);
        }
        return null;
      }
      highestTotal = total;

      // A wrong, large `last_page` would otherwise be walked to its end through empty pages.
      if (pageItems.length === 0 && number < lastPage) {
        throw pagingError(`Page ${number} of ${lastPage} came back with no items, so the rest of the list cannot be read.`, false);
      }
      for (const item of pageItems) {
        items.delete(item.id);
        items.set(item.id, item);
      }
      if (number >= lastPage) return [...items.values()];
      if (number >= 2 * firstLastPage) {
        throw pagingError('The list kept growing while its pages were read, so it cannot be read whole. Ask for it again later.', true);
      }
    }
  }

  async *#everyCursorPage<T>(page: PageReader<T>): AsyncGenerator<T, void, undefined> {
    const followed = new Set<string>();
    let query: [string, string][] = [];
    for (;;) {
      const { status, items, meta } = await page(query);
      yield* items;
      // Only a null here says no page follows, so the key itself must be there.
      if (!Object.hasOwn(meta, 'next_cursor')) throw LakeviewError.missingField('next_cursor', status);
      const cursor = meta.next_cursor;
      if (cursor === null) return;
      if (typeof cursor !== 'string' || cursor === '') {
        throw pagingError('The server sent an empty `meta.next_cursor`, so the rest of the list cannot be read.', false);
      }
      if (followed.has(cursor)) {
        throw pagingError('The server sent a `meta.next_cursor` it had already sent, so reading on would never end.', false);
      }
      followed.add(cursor);
      query = [['cursor', cursor]];
    }
  }
}

type PageReader<T> = (query: [string, string][]) => Promise<{ status: number; items: T[]; meta: Record<string, unknown> }>;

const pagingError = (message: string, retryable: boolean): LakeviewError => new LakeviewError('list_paging', message, { retryable });

function requiredNumber(meta: Record<string, unknown>, key: string, status: number): number {
  const value = meta[key];
  if (typeof value !== 'number') throw LakeviewError.missingField(key, status);
  return value;
}
