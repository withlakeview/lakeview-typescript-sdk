/**
 * Every item of a list endpoint, read page by page as you iterate:
 *
 *     for await (const video of lakeview.videos.list()) { ... }
 *
 * Nothing is requested until the first item is asked for, and each loop over
 * the same List asks the API again.
 */
export class List<T> implements AsyncIterable<T> {
  readonly #read: () => AsyncGenerator<T, void, undefined>;

  constructor(read: () => AsyncGenerator<T, void, undefined>) {
    this.#read = read;
  }

  [Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    return this.#read();
  }

  /** Reads the list to its end and returns every item. */
  async toArray(): Promise<T[]> {
    const items: T[] = [];
    for await (const item of this) items.push(item);
    return items;
  }
}
