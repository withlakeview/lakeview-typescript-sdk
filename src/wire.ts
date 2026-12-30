import { LakeviewError } from './errors.ts';

/**
 * How one wire value becomes its model and back.
 * - `o`: an object with known keys. Each has flags (1: the API always sends it, 2: it may be null, 4: it holds a credential, 8: boolean, 16: number, 32: list) and the shape of its value.
 *   `j` marks a JSON:API resource, whose keys sit under `attributes`; `t` has the keys of the `meta` the resource carries itself.
 * - `l`: a list. `m`: a map whose keys are data and stay as they are. `r`: another shape, by name.
 * A null shape is a value copied as it is.
 */
type Fields = Record<string, [flags: number, shape: Shape | null]>;

export type Shape =
  | { o: Fields; j?: 1; t?: Fields }
  | { l: Shape }
  | { m: Shape | null }
  | { r: string }
  | null;

export interface OperationSpec {
  id: string;
  method: string;
  path: string;
  /** Parameter name in the SDK to its name on the wire and how its value is written. */
  query: Record<string, [wire: string, kind: string]>;
  body?: Shape | 'multipart';
  /** How the answer is read: `none`, `one`, `list` (every record at once), `pages` or `cursor`. */
  result: string;
  model?: string;
  /** Sent with `Prefer: dry-run`: the server estimates the cost and changes nothing. */
  dryRun?: true;
}

const ALWAYS_SENT = 1;
const NULLABLE = 2;
const CREDENTIAL = 4;
const BOOLEAN = 8;
const NUMBER = 16;
const LIST = 32;

/** The method `console.log` and `util.inspect` call to print an object, on Node, Bun and Deno. */
const PRINT = Symbol.for('nodejs.util.inspect.custom');

type Inspect = (value: unknown, options: object) => string;

/**
 * Keeps the credentials of a model out of what `console.log` prints for it:
 * a stream key or a one-time token in a debug line would end up in the caller's
 * logs. The fields stay readable and are still written by `JSON.stringify`.
 */
function hideCredentials(model: Record<string, unknown>, fields: Fields): void {
  const keys = Object.keys(fields).filter((key) => fields[key]![0] & CREDENTIAL).map(camelCase);
  if (keys.length === 0) return;
  // Not enumerable, so the method is no key of the model: it is not copied by a spread or written as JSON.
  Object.defineProperty(model, PRINT, {
    value(this: Record<string, unknown>, depth: number, options: object, inspect: Inspect): string {
      const printed = { ...this };
      for (const key of keys) if (typeof printed[key] === 'string') printed[key] = '[hidden]';
      return inspect(printed, { ...options, depth });
    },
  });
}

export const camelCase = (name: string): string => name.replace(/[_-]+([a-z0-9])/g, (_, char: string) => char.toUpperCase());

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export class Wire {
  readonly #shapes: Record<string, Shape>;
  readonly #included: Record<string, string>;
  /** Model key to wire key for each object shape, built on first use. */
  readonly #wireKeys = new WeakMap<object, Map<string, string>>();

  constructor(shapes: Record<string, Shape>, included: Record<string, string>) {
    this.#shapes = shapes;
    this.#included = included;
  }

  /**
   * Reads a wire value into its model.
   * An older Lakeview may omit a field or send null even after a write succeeds.
   * An always-sent, non-nullable field then reads as its type's empty value.
   * A closed set of words is a string here, so its empty value is `''`.
   */
  read(shape: Shape, value: unknown): unknown {
    if (shape === null || value === null || value === undefined) return value;
    if ('r' in shape) return this.read(this.#shapes[shape.r] ?? null, value);
    if ('l' in shape) return Array.isArray(value) ? value.map((item) => this.read(shape.l, item)) : value;
    if ('m' in shape) {
      if (!isObject(value) || shape.m === null) return value;
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.read(shape.m, item)]));
    }
    if (!isObject(value)) return value;

    const model: Record<string, unknown> = {};
    for (const [key, [flags, child]] of Object.entries(shape.o)) {
      let sent = value[key];
      if (sent === undefined && !(flags & ALWAYS_SENT)) continue;
      if (sent == null && (flags & ALWAYS_SENT) && !(flags & NULLABLE)) {
        if (flags & BOOLEAN) sent = false;
        else if (flags & NUMBER) sent = 0;
        else if (flags & LIST) sent = [];
        else sent = child ? {} : '';
      }
      model[camelCase(key)] = this.read(child, sent ?? null);
    }
    // A field newer than this SDK is passed on as it came.
    for (const [key, sent] of Object.entries(value)) {
      if (!Object.hasOwn(shape.o, key)) model[camelCase(key)] = sent;
    }
    hideCredentials(model, shape.o);
    return model;
  }

  /**
   * Reads a JSON:API resource into its model: the id, the attributes, and each
   * relationship whose resources the document carries in `included`.
   */
  resource(name: string, resource: unknown, included: unknown, status: number): unknown {
    return this.#resource(name, resource, this.#index(included), status);
  }

  #resource(name: string, resource: unknown, included: Map<string, Record<string, unknown>> | null, status: number): unknown {
    if (!isObject(resource)) throw LakeviewError.missingField('data', status);
    if (typeof resource.id !== 'string' && typeof resource.id !== 'number') throw LakeviewError.missingField('id', status);
    const shape = this.#shapes[name] ?? null;
    const attributes = this.read(shape, resource.attributes ?? {});
    const model: Record<string, unknown> = { id: String(resource.id), ...(isObject(attributes) ? attributes : {}) };
    // The resource's own `meta` (a Video's `available_actions`) is read beside the attributes.
    if (shape && 't' in shape && shape.t) {
      const meta = this.read({ o: shape.t }, isObject(resource.meta) ? resource.meta : {});
      if (isObject(meta)) Object.assign(model, meta);
    }
    // The spread above made a new object, so the attributes' credentials are hidden again on this one.
    if (shape && 'o' in shape) hideCredentials(model, shape.o);
    // Resources inside `included` keep their own relationships unread, so two that name each other cannot loop.
    if (included && isObject(resource.relationships)) {
      for (const [key, relationship] of Object.entries(resource.relationships)) {
        if (!isObject(relationship) || !('data' in relationship)) continue;
        const linkage = relationship.data;
        if (Array.isArray(linkage)) {
          model[camelCase(key)] = linkage.flatMap((link) => this.#related(link, included, status) ?? []);
        } else if (linkage === null) {
          model[camelCase(key)] = null;
        } else {
          const related = this.#related(linkage, included, status);
          if (related) model[camelCase(key)] = related;
        }
      }
    }
    return model;
  }

  #related(link: unknown, included: Map<string, Record<string, unknown>>, status: number): unknown {
    if (!isObject(link)) return undefined;
    const resource = included.get(`${String(link.type)}\n${String(link.id)}`);
    if (!resource) return undefined;
    const name = this.#included[String(link.type)];
    return name ? this.#resource(name, resource, null, status) : { id: String(resource.id), ...(isObject(resource.attributes) ? resource.attributes : {}) };
  }

  #index(included: unknown): Map<string, Record<string, unknown>> {
    const index = new Map<string, Record<string, unknown>>();
    if (Array.isArray(included)) {
      for (const resource of included) {
        if (isObject(resource)) index.set(`${String(resource.type)}\n${String(resource.id)}`, resource);
      }
    }
    return index;
  }

  /** Writes a model as the wire spells it. A key the shape does not know is sent as it is; `undefined` is left out. */
  write(shape: Shape, value: unknown): unknown {
    if (shape === null || value === null || value === undefined) return value;
    if ('r' in shape) return this.write(this.#shapes[shape.r] ?? null, value);
    if ('l' in shape) return Array.isArray(value) ? value.map((item) => this.write(shape.l, item)) : value;
    if ('m' in shape) {
      if (!isObject(value) || shape.m === null) return value;
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.write(shape.m, item)]));
    }
    if (!isObject(value)) return value;

    let wireKeys = this.#wireKeys.get(shape);
    if (!wireKeys) {
      wireKeys = new Map(Object.keys(shape.o).map((key) => [camelCase(key), key]));
      this.#wireKeys.set(shape, wireKeys);
    }
    const body: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      const wireKey = wireKeys.get(key);
      body[wireKey ?? key] = wireKey ? this.write(shape.o[wireKey]![1], item) : item;
    }
    return body;
  }
}

/**
 * Percent-encodes a path parameter so that only `A-Z a-z 0-9 - _ . ~` stay as
 * they are. An id that is empty or made only of dots is refused: the URL parser
 * would drop it or walk up a folder, and the request would reach another endpoint.
 */
export function pathSegment(text: string): string {
  if (text === '' || text === '.' || text === '..') {
    throw new LakeviewError('invalid_argument', `"${text}" cannot be used as an id in a request path.`);
  }
  return encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Turns the query parameters of a call into name and value pairs, as the operation's spec says each is written. */
export function queryPairs(spec: OperationSpec, params: Record<string, unknown>): [string, string][] {
  const pairs: [string, string][] = [];
  const text = (value: unknown): string => (typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
  for (const [key, [wire, kind]] of Object.entries(spec.query)) {
    const value = params[key];
    if (value === undefined) continue;
    if (kind === 'csv') {
      // The API takes the list as one value. An empty value is refused, so an empty list is no parameter.
      const words = Array.isArray(value) ? value.join(',') : String(value);
      if (words !== '') pairs.push([wire, words]);
    } else if (kind === 'map') {
      if (!isObject(value)) continue;
      for (const [field, fieldValue] of Object.entries(value)) {
        const name = wire.replace('<key>', field);
        // A filter left undefined or null is no filter. Sent as text it would match nothing.
        if (fieldValue === undefined || fieldValue === null) continue;
        if (Array.isArray(fieldValue)) {
          for (const item of fieldValue) pairs.push([`${name}[]`, String(item)]);
        } else {
          pairs.push([name, String(fieldValue)]);
        }
      }
    } else if (kind === 'rep') {
      if (Array.isArray(value)) for (const item of value) pairs.push([wire, String(item)]);
    } else if (kind === 'true') {
      if (value === true) pairs.push([wire, 'true']);
    } else {
      // The API reads the word `null` as "has none", for a Video in no Folder or a Folder at the top.
      pairs.push([wire, value === null ? 'null' : text(value)]);
    }
  }
  return pairs;
}
