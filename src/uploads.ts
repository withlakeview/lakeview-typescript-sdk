import { LakeviewError } from './errors.ts';
import type { AudioTrack, FinalizeUploadSessionParams, UploadSession, Video } from './generated/models.ts';
import { AudioTracksOperations, UploadsOperations } from './generated/resources.ts';
import type { Http, RequestOptions } from './http.ts';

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
  folderId?: string;
  /** Stops the upload: no further part is started once it is aborted. */
  signal?: AbortSignal;
}

export interface StartUploadOptions extends UploadOptions {
  /** Needed only when the file's ending is not mp4, webm, mov, qt, mkv or ts. */
  contentType?: string;
}

export interface UploadResult {
  session: UploadSession;
  /** Null only when `onProgress` paused the upload. */
  video: Video | null;
  /** False when `onProgress` paused the upload: it is not finished, and `resume()` finishes it. */
  complete: boolean;
}

interface Part {
  partNumber: number;
  etag: string;
}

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
    throw new LakeviewError('invalid_argument', `Cannot upload "${file.name}": the file is empty.`);
  }
  return file.size;
}

/**
 * Uploads the parts the plan still misses, one at a time, in the order the
 * server lists them. Returns every part in ascending order, or null when
 * `onProgress` paused the upload: there is no full part list to finish with yet.
 */
async function uploadParts(http: Http, file: UploadSource, session: UploadSession, options: UploadOptions): Promise<Part[] | null> {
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
    const goOn = await options.onProgress?.({ bytesUploaded, totalBytes: fileSize, partsCompleted: done.length, totalParts });
    if (goOn === false) return null;
  }
  return done.sort((a, b) => a.partNumber - b.partNumber);
}

const requestOptions = (signal: AbortSignal | undefined): RequestOptions => (signal ? { signal } : {});

export class Uploads extends UploadsOperations {
  /**
   * Uploads a file in parts and finishes the upload, which creates the Video.
   * When `onProgress` pauses it, the result has no Video and `complete` is
   * false; continue with `resume()`.
   */
  async start(file: UploadSource, options: StartUploadOptions = {}): Promise<UploadResult> {
    const fileSize = sizeOf(file);
    const contentType = options.contentType ?? VIDEO_TYPES[ending(file.name)];
    if (!contentType) {
      throw new LakeviewError('invalid_argument', `Cannot tell the content type of "${file.name}" from its ending. Pass contentType.`);
    }
    const session = await this.createSession({ fileName: baseName(file.name), fileSize, contentType: contentType as 'video/mp4' }, requestOptions(options.signal));
    return this.#run(session, file, options);
  }

  /** Uploads only the parts the server is still missing, then finishes the upload. */
  async resume(uploadSessionId: string, file: UploadSource, options: UploadOptions = {}): Promise<UploadResult> {
    return this.#run(await this.resumeSession(uploadSessionId, requestOptions(options.signal)), file, options);
  }

  async #run(session: UploadSession, file: UploadSource, options: UploadOptions): Promise<UploadResult> {
    await options.onSession?.(session);
    const parts = await uploadParts(this.http, file, session, options);
    if (parts === null) return { session, video: null, complete: false };

    const video = await this.finalize(
      session.id,
      {
        parts,
        sourceMetadata: { durationSeconds: null, resolutionWidth: null, resolutionHeight: null, ...options.sourceMetadata },
        ...(options.folderId == null ? {} : { folderId: options.folderId }),
      },
      requestOptions(options.signal),
    );
    return { session, video, complete: true };
  }
}

export class AudioTracks extends AudioTracksOperations {
  /**
   * Uploads an aac, mp3 or wav file in parts as another audio track of the Video.
   * `durationSeconds` is the audio file's length: Lakeview refuses the upload
   * when it is too far from the Video's own, so no encode is spent on the wrong file.
   */
  async upload(videoId: string, file: UploadSource, durationSeconds: number, options: { signal?: AbortSignal } = {}): Promise<AudioTrack> {
    const fileSize = sizeOf(file);
    const contentType = AUDIO_TYPES[ending(file.name)];
    if (!contentType) {
      throw new LakeviewError('invalid_argument', `Cannot upload "${file.name}" as an audio track: Lakeview accepts aac, mp3 and wav.`);
    }
    const call = requestOptions(options.signal);
    const session = await this.createUpload(videoId, { fileName: baseName(file.name), fileSize, contentType: contentType as 'audio/aac' }, call);
    const parts = (await uploadParts(this.http, file, session, { signal: options.signal })) as Part[];
    return this.finalizeUpload(videoId, session.id, { declaredDurationSeconds: durationSeconds, parts }, call);
  }
}
