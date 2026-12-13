import { Exports } from './exports.ts';
import {
  ApiTokensOperations,
  CapabilitiesOperations,
  FieldSchemasOperations,
  ImportsOperations,
  LiveEventsOperations,
  LiveStreamsOperations,
  RenditionsOperations,
  SearchOperations,
  StatsOperations,
  TeamOperations,
  TestAccountsOperations,
  WebhookEndpointsOperations,
} from './generated/resources.ts';
import { Http, type ClientOptions } from './http.ts';
import { Operations } from './operations.ts';
import { Assets, Folders, Screenings, Videos } from './resources.ts';
import { AudioTracks, Uploads } from './uploads.ts';

/**
 * The client for the Lakeview API. Each part of the API is a property:
 *
 *     const lakeview = new Lakeview({ token: process.env.LAKEVIEW_API_TOKEN });
 *     const video = await lakeview.videos.get('vid_123');
 *
 * An API request is sent up to 3 times: again when the server marks the error
 * as retryable (a 429 or a 5xx when it says nothing), and again when no answer
 * arrives. Between tries the SDK waits 250 ms, then 500 ms, plus the time the
 * server asks for, at most 300 seconds. Only the last failure is thrown.
 *
 * The upload of one part may take 300 seconds. A download has no limit on its
 * whole time: it fails, and is tried again, when no byte arrives for 60 seconds.
 */
export class Lakeview {
  readonly apiTokens: ApiTokensOperations;
  readonly assets: Assets;
  readonly audioTracks: AudioTracks;
  readonly capabilities: CapabilitiesOperations;
  readonly exports: Exports;
  readonly fieldSchemas: FieldSchemasOperations;
  readonly folders: Folders;
  readonly imports: ImportsOperations;
  readonly liveEvents: LiveEventsOperations;
  readonly liveStreams: LiveStreamsOperations;
  readonly operations: Operations;
  readonly renditions: RenditionsOperations;
  readonly screenings: Screenings;
  readonly search: SearchOperations;
  readonly stats: StatsOperations;
  readonly team: TeamOperations;
  /** Needs no token: it is how you get one for a 12-hour test account. */
  readonly testAccounts: TestAccountsOperations;
  readonly uploads: Uploads;
  readonly videos: Videos;
  readonly webhookEndpoints: WebhookEndpointsOperations;

  constructor(options: ClientOptions = {}) {
    const http = new Http(options);
    this.apiTokens = new ApiTokensOperations(http);
    this.assets = new Assets(http);
    this.audioTracks = new AudioTracks(http);
    this.capabilities = new CapabilitiesOperations(http);
    this.exports = new Exports(http);
    this.fieldSchemas = new FieldSchemasOperations(http);
    this.folders = new Folders(http);
    this.imports = new ImportsOperations(http);
    this.liveEvents = new LiveEventsOperations(http);
    this.liveStreams = new LiveStreamsOperations(http);
    this.operations = new Operations(http);
    this.renditions = new RenditionsOperations(http);
    this.screenings = new Screenings(http);
    this.search = new SearchOperations(http);
    this.stats = new StatsOperations(http);
    this.team = new TeamOperations(http);
    this.testAccounts = new TestAccountsOperations(http);
    this.uploads = new Uploads(http);
    this.videos = new Videos(http);
    this.webhookEndpoints = new WebhookEndpointsOperations(http);
  }
}
