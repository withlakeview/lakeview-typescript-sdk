import { wire } from './base.ts';
import { ExportManifestMissingError, ExportObjectMissingError, StorageError, UnsafeExportKeyError } from './errors.ts';
import type { ExportOperation } from './generated/models.ts';
import { ExportsOperations, type ExportsManifestForVideoParams } from './generated/resources.ts';
import type { RequestOptions } from './http.ts';
import { callOptions, pollUntilSucceeded, type WaitOptions } from './operations.ts';
import type { Shape } from './wire.ts';

/** One file of an export: where it belongs under the destination, and the presigned URL to fetch it from. */
export interface ExportObject {
  videoId: string;
  kind: string;
  type: string | null;
  language: string | null;
  /** The object's path under the destination, with `/` between folders. */
  key: string;
  url: string;
}

type ManifestDocument = Awaited<ReturnType<ExportsOperations['opVideosExport']>>;
export type ExportManifest = Omit<ManifestDocument, 'objects'> & { objects: ExportObject[] };

// The spec leaves a manifest object's fields open, so they are stated here.
const EXPORT_OBJECT: Shape = { o: { video_id: [1, null], kind: [1, null], type: [3, null], language: [3, null], key: [1, null], url: [1, null] } };

function manifestOf(document: { objects: unknown }, status: number): ExportManifest {
  return { ...document, objects: wire.read({ l: EXPORT_OBJECT }, document.objects, status) } as ExportManifest;
}

/**
 * Where an export's files go. `directory()` from `@withlakeview/sdk/node`
 * writes them into a folder; write your own to store them elsewhere.
 */
export interface ExportDestination {
  /** Throws UnsafeExportKeyError for a key this destination cannot place safely. Called for every key of the manifest before the first object is fetched, and again for each key just before its own object is. */
  check?(key: string): void | Promise<void>;
  /**
   * Stores the object. When `body` fails part-way, the download was cut short:
   * nothing may be left under the key, and `write` must reject. It is then called again with a fresh body.
   */
  write(key: string, body: ReadableStream<Uint8Array>): Promise<void>;
}

export interface ExportProgress {
  objectsCompleted: number;
  totalObjects: number;
  bytesDownloaded: number;
}

export interface ExportOptions {
  /** Adds `renditions` or `assets` to the Source and uploaded Assets. */
  tiers?: ('renditions' | 'assets')[];
  /** Called after each object. Return `false` to pause. */
  onProgress?: (progress: ExportProgress) => boolean | void | Promise<boolean | void>;
  /** Stops the export: no further poll or object is started once it is aborted. */
  signal?: AbortSignal;
  /** Sent as `X-Trace-Id` on every API request of the export; it must be a ULID. Without one the SDK makes a fresh ULID for it. */
  traceId?: string;
}

export interface ExportOutcome {
  /** The key of every object downloaded, in order. */
  downloadedKeys: string[];
  /** True when `onProgress` paused the download before its last object. */
  paused: boolean;
}

/** Caps how often one object's URLs are signed again, so storage that always answers 403 cannot keep the SDK asking for ever. */
const MAX_REFETCHES_PER_OBJECT = 2;

/**
 * Object keys come from the server, so a hostile key such as `../../.bashrc`
 * must never be handed to a destination.
 */
export function assertSafeExportKey(key: string): void {
  if (key === '') throw new UnsafeExportKeyError('An export object has an empty key.');
  if (key.startsWith('/') || key.startsWith('\\')) {
    throw new UnsafeExportKeyError(`Unsafe export key "${key}": absolute paths are not allowed.`);
  }
  if (/^[A-Za-z]:/.test(key)) {
    throw new UnsafeExportKeyError(`Unsafe export key "${key}": drive letters are not allowed.`);
  }
  if (key.split(/[\\/]/).includes('..')) {
    throw new UnsafeExportKeyError(`Unsafe export key "${key}": ".." is not allowed.`);
  }
}

export class Exports extends ExportsOperations {
  /** The files of one Video's export, each with a presigned URL that expires. */
  async manifestForVideo(videoId: string, params?: ExportsManifestForVideoParams, options?: RequestOptions): Promise<ExportManifest> {
    return manifestOf(await this.opVideosExport(videoId, params, options), 200);
  }

  /** Downloads one Video's files into the destination, each under its object key. */
  async video(videoId: string, destination: ExportDestination, options: ExportOptions = {}): Promise<ExportOutcome> {
    const call = callOptions(options);
    const read = () => this.manifestForVideo(videoId, options.tiers ? { tiers: options.tiers } : undefined, call);
    return this.#download(await read(), destination, read, options);
  }

  /**
   * Asks Lakeview for an export of the whole library, waits for it, and
   * downloads every file into the destination, each under its object key.
   */
  async library(destination: ExportDestination, options: ExportOptions & WaitOptions = {}): Promise<ExportOutcome> {
    const call = callOptions(options);
    const created = await this.opExportsStore(options.tiers ? { tiers: options.tiers } : undefined, call);
    // An Export is not an Operation: only `/exports/{id}` serves it, and only its answer carries the manifest.
    const wait = async (): Promise<ExportManifest> => {
      const done = await pollUntilSucceeded(
        this.http,
        created.id,
        options,
        () => this.opExportsShow(created.id, call),
        (latest: ExportOperation & { meta?: { pollAfterSeconds: number | null } }) => ({
          id: latest.id,
          type: latest.type,
          status: latest.status,
          error: latest.error,
          pollAfterSeconds: latest.meta?.pollAfterSeconds,
        }),
      );
      if (!done.meta?.manifest) throw new ExportManifestMissingError(created.id);
      return manifestOf(done.meta.manifest, 200);
    };
    return this.#download(await wait(), destination, wait, options);
  }

  /**
   * A long download can outlive its presigned URLs, and storage then answers
   * 403. `refetch` returns the manifest again with freshly signed URLs, and the
   * object is tried again with them.
   */
  async #download(
    manifest: ExportManifest,
    destination: ExportDestination,
    refetch: () => Promise<ExportManifest>,
    options: ExportOptions,
  ): Promise<ExportOutcome> {
    const urlsOf = (from: ExportManifest) => new Map(from.objects.map((object) => [object.key, object.url]));
    // Replaced on a refetch, so later objects use the freshly signed URLs too.
    let urls = urlsOf(manifest);
    const downloadedKeys: string[] = [];
    let bytesDownloaded = 0;

    // The whole manifest is checked before the first download, so a manifest with one unsafe key writes nothing.
    for (const { key } of manifest.objects) {
      assertSafeExportKey(key);
      await destination.check?.(key);
    }

    for (const { key } of manifest.objects) {
      // Checked again: on a long export the folder may have changed since the first check.
      await destination.check?.(key);
      for (let refetches = 0; ; refetches++) {
        const url = urls.get(key);
        if (url === undefined) throw new ExportObjectMissingError(key);
        try {
          bytesDownloaded += await this.#fetchObject(key, url, destination, options.signal);
          break;
        } catch (error) {
          const expired = error instanceof StorageError && error.status === 403;
          if (!expired || refetches >= MAX_REFETCHES_PER_OBJECT) throw error;
          urls = urlsOf(await refetch());
        }
      }

      downloadedKeys.push(key);
      const goOn = await options.onProgress?.({ objectsCompleted: downloadedKeys.length, totalObjects: manifest.objects.length, bytesDownloaded });
      if (goOn === false) return { downloadedKeys, paused: true };
    }
    return { downloadedKeys, paused: false };
  }

  #fetchObject(key: string, url: string, destination: ExportDestination, signal: AbortSignal | undefined): Promise<number> {
    return this.http.storage('GET', url, { signal }, async (response, silence) => {
      // A body the runtime decompressed no longer has the length the header names.
      const declared = response.headers.get('Content-Encoding') ? null : response.headers.get('Content-Length');
      const expected = declared === null || declared === '' ? null : Number(declared);
      const reader = (response.body ?? new Blob([]).stream()).getReader();
      let bytes = 0;
      let cutShort = false;
      const fail = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
        cutShort = true;
        controller.error(new Error('The download was cut short.'));
      };
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          let chunk: ReadableStreamReadResult<Uint8Array>;
          silence.start();
          try {
            chunk = await reader.read();
          } catch {
            return fail(controller);
          } finally {
            silence.stop();
          }
          if (!chunk.done) {
            bytes += chunk.value.byteLength;
            return controller.enqueue(chunk.value);
          }
          // A connection that dropped can look like a normal end; the declared length tells them apart.
          if (expected !== null && bytes !== expected) return fail(controller);
          controller.close();
        },
        cancel: (reason) => reader.cancel(reason),
      });

      try {
        await destination.write(key, body);
      } catch (error) {
        // Without a status, so the download is tried again.
        if (cutShort) throw new StorageError(`The download of "${key}" was cut short after ${bytes} bytes.`, null);
        throw error;
      }
      return bytes;
    });
  }
}
