import { GeneratedClient } from './generated/resources.ts';
import { Http, type ClientOptions } from './http.ts';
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
 * The upload of one part may take 300 seconds.
 */
export class Lakeview extends GeneratedClient {
  /** The generated calls, and `upload()`, which sends a file in parts. */
  declare readonly audioTracks: AudioTracks;
  /** The generated calls, and `start()` and `resume()`, which send a file in parts. */
  declare readonly uploads: Uploads;

  constructor(options: ClientOptions = {}) {
    const http = new Http(options);
    super(http, { audioTracks: new AudioTracks(http), uploads: new Uploads(http) });
  }
}
