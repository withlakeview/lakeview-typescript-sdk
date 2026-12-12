import { Exports } from './exports.ts';
import {
  ApiTokensOperations,
  CapabilitiesOperations,
  FieldSchemasOperations,
  ImportsOperations,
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
 *     const lakeview = new Lakeview({ token: process.env.LAKEVIEW_TOKEN });
 *     const video = await lakeview.videos.get('vid_123');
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
