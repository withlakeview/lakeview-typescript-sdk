/**
 * Every item of a list endpoint:
 *
 *     for await (const video of lakeview.videos.list()) { ... }
 *
 * Nothing is requested until the first item is asked for, and each loop over
 * the same List asks the API again. A cursor list asks for its next page as you
 * loop; a page-numbered list is read to its end before the first item is handed out.
 */
export class List<T> implements AsyncIterable<T> {
  readonly #read: () => AsyncGenerator<T, void, undefined>;

  constructor(read: () => AsyncGenerator<T, void, undefined>) {
    this.#read = read;
  }

  [Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    return this.#read();
  }
}
