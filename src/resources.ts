import { requiredNumber } from './base.ts';
import type { Asset, Folder, OperationCost, RequestCaptionTranslationParams, RetranscribeParams, Video } from './generated/models.ts';
import { OPS } from './generated/ops.ts';
import {
  AssetsOperations,
  FoldersOperations,
  ScreeningsOperations,
  VideosOperations,
  type VideosListParams,
} from './generated/resources.ts';
import type { RequestOptions } from './http.ts';
import type { List } from './list.ts';
import { costOf, DRY_RUN } from './uploads.ts';
import { isObject } from './wire.ts';

/** One page of the Video list, for a picker that shows a page at a time. */
export interface VideoPage {
  videos: Video[];
  page: number;
  lastPage: number;
  total: number;
  /** How many Videos in the whole list can play now. */
  readyTotal: number;
}

export class Videos extends VideosOperations {
  /**
   * Every Video, newest first. `folderId: null` keeps only the Videos in no
   * Folder. A list that gets shorter while it is read is read again, so nothing
   * is handed out before the last page is in.
   */
  list(params?: VideosListParams, options?: RequestOptions): List<Video> {
    return this.opVideosIndex(params, options);
  }

  /** One page of the Video list, newest first. `list()` reads every page. */
  async page(page = 1, params?: VideosListParams, options?: RequestOptions): Promise<VideoPage> {
    const { status, body } = await this.send(OPS.videosIndex, [], params ?? {}, options, { query: [['page', String(page)]] });
    const document = isObject(body) ? body : {};
    const meta = isObject(document.meta) ? document.meta : {};
    return {
      videos: this.readMany<Video>(OPS.videosIndex, status, document),
      page,
      lastPage: requiredNumber(meta, 'last_page', status),
      total: requiredNumber(meta, 'total', status),
      readyTotal: requiredNumber(meta, 'ready_total', status),
    };
  }

  /** What `retranscribe()` with the same arguments would cost. Nothing is changed. */
  async previewRetranscribe(videoId: string, params?: RetranscribeParams, options?: RequestOptions): Promise<OperationCost> {
    return costOf(await this.send(OPS.videosRetranscribe, [videoId], params ?? {}, options, DRY_RUN));
  }

  /** What `transcribeAnyway()` would cost. Nothing is changed. */
  async previewTranscribeAnyway(videoId: string, options?: RequestOptions): Promise<OperationCost> {
    return costOf(await this.send(OPS.videosTranscribeAnyway, [videoId], undefined, options, DRY_RUN));
  }

  /** What `requestCaptionTranslations()` with the same arguments would cost. Nothing is changed. */
  async previewRequestCaptionTranslations(videoId: string, params: RequestCaptionTranslationParams, options?: RequestOptions): Promise<OperationCost> {
    return costOf(await this.send(OPS.videosCaptionTranslationsStore, [videoId], params, options, DRY_RUN));
  }

  /** What `reprocess()` would cost. Nothing is changed. */
  async previewReprocess(videoId: string, options?: RequestOptions): Promise<OperationCost> {
    return costOf(await this.send(OPS.videosReprocess, [videoId], undefined, options, DRY_RUN));
  }

  /** What `retryFailed()` would cost. Nothing is changed. */
  async previewRetryFailed(videoId: string, options?: RequestOptions): Promise<OperationCost> {
    return costOf(await this.send(OPS.videosRetryFailed, [videoId], undefined, options, DRY_RUN));
  }
}

export class Folders extends FoldersOperations {
  /** The Folders that sit in no other Folder. */
  topLevel(options?: RequestOptions): List<Folder> {
    return this.list({ parentId: null }, options);
  }

  /** The Folders directly inside one Folder. */
  inside(parentId: number | string, options?: RequestOptions): List<Folder> {
    return this.list({ parentId }, options);
  }
}

export class Screenings extends ScreeningsOperations {
  /** An HLS link is revoked the way a watch link is: the API has one endpoint for both. */
  async revokeHlsLink(hlsLinkId: string, options?: RequestOptions): Promise<void> {
    await this.send(OPS.watchLinksDestroy, [hlsLinkId], undefined, options);
  }
}

/** A caption file: its bytes, and the name to send it under. */
export interface CaptionFile {
  contents: Blob | Uint8Array | string;
  fileName: string;
}

function captionForm(file: CaptionFile, language?: string): FormData {
  const form = new FormData();
  if (language !== undefined) form.append('language', language);
  const blob = file.contents instanceof Blob ? file.contents : new Blob([file.contents as BlobPart]);
  form.append('file', blob, file.fileName);
  return form;
}

export class Assets extends AssetsOperations {
  /** Adds a caption file to the Video, for one language. */
  attach(videoId: string, language: string, file: CaptionFile, options?: RequestOptions): Promise<Asset> {
    return this.opVideosAssetsStore(videoId, captionForm(file, language), options);
  }

  /** Replaces the caption file of an Asset. */
  update(assetId: string, file: CaptionFile, options?: RequestOptions): Promise<Asset> {
    return this.opAssetsUpdate(assetId, captionForm(file), options);
  }
}
