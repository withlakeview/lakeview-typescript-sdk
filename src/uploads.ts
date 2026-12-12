import { wire } from './base.ts';
import { InvalidArgumentError, MissingFieldError, StorageError } from './errors.ts';
import type { AudioTrack, FinalizeUploadSessionParams, OperationCost, UploadSession, Video } from './generated/models.ts';
import { OPS } from './generated/ops.ts';
import { AudioTracksOperations, UploadsOperations } from './generated/resources.ts';
import type { Http, RequestOptions } from './http.ts';
import { callOptions } from './operations.ts';
import { isObject } from './wire.ts';

/**
 * A file the SDK can cut into parts. A `File` or `Blob` with a name is one
 * already; `openFile()` from `@withlakeview/sdk/node` makes one from a path
 * without reading the file into memory.
 */
export interface UploadSource {
  /** The file's name, ending included. The content type is read from the ending. */
  readonly name: string;
  /** Bytes in the file. */
  readonly size: number;
  /** The bytes from `start` up to, not including, `end`. Called again when a part is tried again. */
  slice(start: number, end: number): Blob | Uint8Array | Promise<Blob | Uint8Array>;
}

export interface UploadProgress {
  bytesUploaded: number;
  totalBytes: number;
  partsCompleted: number;
  totalParts: number;
}

export type SourceMetadata = NonNullable<FinalizeUploadSessionParams['sourceMetadata']>;

export interface UploadOptions {
  /** Called after each part. Return `false` to pause; continue later with `uploads.resume()`. */
  onProgress?: (progress: UploadProgress) => boolean | void | Promise<boolean | void>;
  /** What you already know about the file, such as its duration. Sent when the upload is finished. */
  sourceMetadata?: SourceMetadata;
  /**
   * Called with the Upload Session before the first part goes up. Keep its id:
   * when the upload fails part-way, `uploads.resume()` continues from it.
   */
  onSession?: (session: UploadSession) => unknown;
  /** The Folder to file the Video in. */
  folderId?: number | string;
  /** Stops the upload: no further part is started once it is aborted. */
  signal?: AbortSignal;
  /** Sent as `X-Trace-Id` on every API request of the upload; it must be a ULID. Without one the SDK makes a fresh ULID for it. */
  traceId?: string;
}

export interface StartUploadOptions extends UploadOptions {
  /** Needed only when the file's ending is not mp4, webm, mov, qt, mkv or ts. */
  contentType?: string;
}

export interface UploadResult {
  session: UploadSession;
  /** Null only when `onProgress` paused the upload. */
  video: Video | null;
  /** False when `onProgress` paused the upload before its last part. */
  complete: boolean;
}

interface Part {
  partNumber: number;
  etag: string;
}

/** What the API answers when an Upload Session is created or resumed: the session, and where its missing parts go. */
type UploadPlan = UploadSession & { meta?: { presignedUrls: { partNumber: number; url: string }[]; completedParts: Part[] } };

const VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  qt: 'video/quicktime',
  mkv: 'video/x-matroska',
  ts: 'video/mp2t',
};

const AUDIO_TYPES: Record<string, string> = {
  aac: 'audio/aac',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
};

const baseName = (name: string): string => name.split(/[\\/]/).pop() ?? name;

function ending(name: string): string {
  const file = baseName(name);
  const dot = file.lastIndexOf('.');
  return dot < 0 ? '' : file.slice(dot + 1).toLowerCase();
}

/** Refuses an empty file before any Upload Session exists: a session for an empty file could never be finished. */
function sizeOf(file: UploadSource): number {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    throw new InvalidArgumentError(`Cannot upload "${file.name}": the file is empty.`);
  }
  return file.size;
}

/**
 * Uploads the parts the plan still misses, one at a time, in the order the
 * server lists them. Returns every part in ascending order, or null when
 * `onProgress` paused the upload: there is no full part list to finish with yet.
 */
async function uploadParts(http: Http, file: UploadSource, plan: UploadPlan, options: UploadOptions): Promise<Part[] | null> {
  const fileSize = sizeOf(file);
  // A file of another size would be cut at the wrong places.
  if (fileSize !== plan.fileSize) {
    throw new InvalidArgumentError(`"${file.name}" is ${fileSize} bytes, but its Upload Session was started for ${plan.fileSize}.`);
  }
  if (!plan.meta) throw new MissingFieldError('meta', 200);
  const { partSize, totalParts } = plan;
  const offsetOf = (partNumber: number): number => (partNumber - 1) * partSize;
  const lengthOf = (partNumber: number): number => Math.min(partSize, fileSize - offsetOf(partNumber));

  // On a resume, the parts the server already has count toward progress and are not sent again.
  const done = [...plan.meta.completedParts];
  let bytesUploaded = done.reduce((sum, part) => sum + lengthOf(part.partNumber), 0);

  for (const { partNumber, url } of plan.meta.presignedUrls) {
    const offset = offsetOf(partNumber);
    const length = lengthOf(partNumber);
    const etag = await http.storage(
      'PUT',
      url,
      {
        body: async () => (await file.slice(offset, offset + length)) as BodyInit,
        headers: { 'Content-Type': 'application/octet-stream' },
        signal: options.signal,
      },
      async (response) => {
        await response.body?.cancel().catch(() => {});
        // Kept exactly as storage sent it, quotes included: finishing the upload needs it unchanged.
        const header = response.headers.get('ETag');
        if (!header) throw new StorageError(`Storage PUT of part ${partNumber} returned no ETag header.`, response.status);
        return header;
      },
    );
    done.push({ partNumber, etag });
    bytesUploaded += length;
    const goOn = await options.onProgress?.({ bytesUploaded, totalBytes: fileSize, partsCompleted: done.length, totalParts });
    if (goOn === false) return null;
  }
  return done.sort((a, b) => a.partNumber - b.partNumber);
}

export class Uploads extends UploadsOperations {
  /**
   * Uploads a file in parts and finishes the upload, which creates the Video.
   * When `onProgress` pauses it, the result has no Video and `complete` is
   * false; continue with `resume()`.
   */
  async start(file: UploadSource, options: StartUploadOptions = {}): Promise<UploadResult> {
    const call = callOptions(options);
    const plan = await this.opUploadsStore(this.#createParams(file, options.contentType), call);
    return this.#run(plan, file, options, call);
  }

  /** Asks whether this upload fits the quota and what it will cost, without creating anything. */
  async preview(file: UploadSource, options: { contentType?: string; signal?: AbortSignal; traceId?: string } = {}): Promise<OperationCost> {
    const answer = await this.send(OPS.uploadsStore, [], this.#createParams(file, options.contentType), callOptions(options), DRY_RUN);
    return costOf(answer);
  }

  /** Uploads only the parts the server is still missing, then finishes the upload. */
  async resume(uploadSessionId: string, file: UploadSource, options: UploadOptions = {}): Promise<UploadResult> {
    const call = callOptions(options);
    const plan = await this.opUploadsResume(uploadSessionId, call);
    return this.#run(plan, file, options, call);
  }

  async #run(plan: UploadPlan, file: UploadSource, options: UploadOptions, call: RequestOptions): Promise<UploadResult> {
    const { meta: _, ...session } = plan;
    await options.onSession?.(session);
    const parts = await uploadParts(this.http, file, plan, options);
    if (parts === null) return { session, video: null, complete: false };

    const video = await this.opUploadsFinalize(
      session.id,
      {
        parts,
        sourceMetadata: { durationSeconds: null, resolutionWidth: null, resolutionHeight: null, ...options.sourceMetadata },
        ...(options.folderId == null ? {} : { folderId: options.folderId }),
      },
      call,
    );
    return { session, video, complete: true };
  }

  /** `start()` and `preview()` both build their request here, so a preview prices exactly the upload `start()` would create. */
  #createParams(file: UploadSource, contentType: string | undefined) {
    const fileSize = sizeOf(file);
    const type = contentType ?? VIDEO_TYPES[ending(file.name)];
    if (!type) {
      throw new InvalidArgumentError(`Cannot tell the content type of "${file.name}" from its ending. Pass contentType.`);
    }
    return { fileName: baseName(file.name), fileSize, contentType: type as 'video/mp4' };
  }
}

export class AudioTracks extends AudioTracksOperations {
  /**
   * Uploads an aac, mp3 or wav file as another audio track of the Video.
   * `durationSeconds` is the audio file's length: Lakeview refuses the upload
   * when it is too far from the Video's own, so no encode is spent on the wrong file.
   */
  async upload(videoId: string, file: UploadSource, durationSeconds: number, options: { signal?: AbortSignal; traceId?: string } = {}): Promise<AudioTrack> {
    const call = callOptions(options);
    const fileSize = sizeOf(file);
    const contentType = AUDIO_TYPES[ending(file.name)];
    if (!contentType) {
      throw new InvalidArgumentError(`Cannot upload "${file.name}" as an audio track: Lakeview accepts aac, mp3 and wav.`);
    }
    const plan = await this.opVideosAudioTrackUploadsStore(
      videoId,
      { fileName: baseName(file.name), fileSize, contentType: contentType as 'audio/aac' },
      call,
    );
    const parts = (await uploadParts(this.http, file, plan, { signal: options.signal })) as Part[];
    return this.opVideosAudioTrackUploadsFinalize(videoId, plan.id, { declaredDurationSeconds: durationSeconds, parts }, call);
  }
}

/** Turns a write into its dry run: the server estimates the cost and changes nothing. */
export const DRY_RUN = { headers: { Prefer: 'dry-run' } };

/** The cost a dry run answers with, under `meta.cost`. */
export function costOf({ status, body }: { status: number; body: unknown }): OperationCost {
  const meta = isObject(body) && isObject(body.meta) ? body.meta : {};
  if (!isObject(meta.cost)) throw new MissingFieldError('cost', status);
  return wire.read({ r: 'OperationCost' }, meta.cost, status) as OperationCost;
}
