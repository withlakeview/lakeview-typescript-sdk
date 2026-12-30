import { LakeviewError } from './errors.ts';
import type { AudioTrack, AudioTrackMimeType, FinalizeUploadSessionParams, UploadSession, Video, VideoMimeType } from './generated/models.ts';
import { AudioTracksOperations, UploadsOperations } from './generated/resources.ts';
import type { Http, RequestOptions } from './http.ts';

/**
 * A file the SDK can cut into parts. A `File` or `Blob` with a name is one
 * already; `openFile()` from `@withlakeview/sdk/node` makes one from a path
 * without reading the file into memory.
 */
export interface UploadSource {
  /** The file's name, ending included. Lakeview keeps it as the name of the upload. */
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
  /** Called after each part. */
  onProgress?: (progress: UploadProgress) => unknown;
  /** What you already know about the file, such as its duration. Sent when the upload is finished. */
  sourceMetadata?: SourceMetadata;
  /** The Folder to file the Video in. */
  folderId?: string;
  /** Stops the upload: no further part is started once it is aborted. */
  signal?: AbortSignal;
}

export interface UploadResult {
  session: UploadSession;
  video: Video;
}

interface Part {
  partNumber: number;
  etag: string;
}

const baseName = (name: string): string => name.split(/[\\/]/).pop() ?? name;

/** Refuses an empty file before any Upload Session exists: a session for an empty file could never be finished. */
function sizeOf(file: UploadSource): number {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    throw new LakeviewError('invalid_argument', `Cannot upload "${file.name}": the file is empty.`);
  }
  return file.size;
}

/**
 * Uploads the parts the session still misses, one at a time, in the order the
 * server lists them. Returns every part in ascending order.
 */
async function uploadParts(http: Http, file: UploadSource, session: UploadSession, options: UploadOptions): Promise<Part[]> {
  const fileSize = sizeOf(file);
  // A file of another size would be cut at the wrong places.
  if (fileSize !== session.fileSize) {
    throw new LakeviewError('invalid_argument', `"${file.name}" is ${fileSize} bytes, but its Upload Session was started for ${session.fileSize}.`);
  }
  // Both are null on a session read back later; only a created or resumed one says where its parts go.
  if (!session.presignedUrls) throw LakeviewError.missingField('presigned_urls', 200);
  if (!session.completedParts) throw LakeviewError.missingField('completed_parts', 200);
  const { partSize, totalParts } = session;
  const offsetOf = (partNumber: number): number => (partNumber - 1) * partSize;
  const lengthOf = (partNumber: number): number => Math.min(partSize, fileSize - offsetOf(partNumber));

  // On a resume, the parts the server already has count toward progress and are not sent again.
  const done: Part[] = [...session.completedParts];
  let bytesUploaded = done.reduce((sum, part) => sum + lengthOf(part.partNumber), 0);

  for (const { partNumber, url } of session.presignedUrls) {
    const offset = offsetOf(partNumber);
    const length = lengthOf(partNumber);
    const etag = await http.putPart(url, async () => (await file.slice(offset, offset + length)) as BodyInit, options.signal);
    done.push({ partNumber, etag });
    bytesUploaded += length;
    await options.onProgress?.({ bytesUploaded, totalBytes: fileSize, partsCompleted: done.length, totalParts });
  }
  return done.sort((a, b) => a.partNumber - b.partNumber);
}

const requestOptions = (signal: AbortSignal | undefined): RequestOptions => (signal ? { signal } : {});

export class Uploads extends UploadsOperations {
  /**
   * Uploads a file in parts and finishes the upload, which creates the Video.
   * `contentType` is sent as it is: Lakeview says which types it takes.
   *
   * If a `LakeviewError` occurs after the Upload Session is created, pass
   * `error.uploadSessionId` and the file to `resume()`. You can also make the
   * session with `createSession()` and keep its id before sending the file.
   */
  async start(file: UploadSource, contentType: VideoMimeType, options: UploadOptions = {}): Promise<UploadResult> {
    const fileSize = sizeOf(file);
    const session = await this.createSession({ fileName: baseName(file.name), fileSize, contentType }, requestOptions(options.signal));
    try {
      return await this.#run(session, file, options);
    } catch (error) {
      if (error instanceof LakeviewError) {
        Object.defineProperty(error, 'uploadSessionId', { value: session.id, enumerable: true });
      }
      throw error;
    }
  }

  /**
   * Uploads only the parts the server is still missing, then finishes the upload.
   * Call it again with the same id when it fails part-way.
   */
  async resume(uploadSessionId: string, file: UploadSource, options: UploadOptions = {}): Promise<UploadResult> {
    return this.#run(await this.resumeSession(uploadSessionId, requestOptions(options.signal)), file, options);
  }

  async #run(session: UploadSession, file: UploadSource, options: UploadOptions): Promise<UploadResult> {
    const parts = await uploadParts(this.http, file, session, options);
    const video = await this.finalize(
      session.id,
      {
        parts,
        sourceMetadata: { durationSeconds: null, resolutionWidth: null, resolutionHeight: null, ...options.sourceMetadata },
        ...(options.folderId == null ? {} : { folderId: options.folderId }),
      },
      requestOptions(options.signal),
    );
    return { session, video };
  }
}

export class AudioTracks extends AudioTracksOperations {
  /**
   * Uploads an audio file in parts as another audio track of the Video.
   * `contentType` is sent as it is. `durationSeconds` is the audio file's length: Lakeview refuses the upload
   * when it is too far from the Video's own, so no encode is spent on the wrong file.
   */
  async upload(videoId: string, file: UploadSource, contentType: AudioTrackMimeType, durationSeconds: number, options: { signal?: AbortSignal } = {}): Promise<AudioTrack> {
    const fileSize = sizeOf(file);
    const call = requestOptions(options.signal);
    const session = await this.createUpload(videoId, { fileName: baseName(file.name), fileSize, contentType }, call);
    const parts = await uploadParts(this.http, file, session, { signal: options.signal });
    return this.finalizeUpload(videoId, session.id, { declaredDurationSeconds: durationSeconds, parts }, call);
  }
}
