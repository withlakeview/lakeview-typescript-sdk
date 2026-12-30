import { Lakeview, type ClientOptions } from '../../src/index.ts';

export interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
  redirect: RequestRedirect | undefined;
}

type Answer = Response | Error | (() => Response | Promise<Response>);

/** A client whose requests are answered from `answers`, in order, and written down in `sent`. Sleeps return at once and land in `slept`. */
export function fakeClient(answers: Answer[], options: ClientOptions = {}) {
  const sent: Sent[] = [];
  const slept: number[] = [];
  const lakeview = new Lakeview({
    token: 'secret-token-value',
    baseUrl: 'https://api.example.test/api/v1',
    sleep: async (milliseconds) => void slept.push(milliseconds),
    fetch: async (input, init = {}) => {
      sent.push({ method: init.method ?? 'GET', url: new URL(String(input)), headers: new Headers(init.headers), body: init.body, redirect: init.redirect });
      const answer = answers.shift();
      if (answer === undefined) throw new Error(`no answer left for ${init.method} ${String(input)}`);
      if (answer instanceof Error) throw answer;
      return typeof answer === 'function' ? answer() : answer;
    },
    ...options,
  });
  return { lakeview, sent, slept };
}

/** Every item of a list, read to its end. */
export async function all<T>(list: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of list) items.push(item);
  return items;
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers });

export const apiError = (status: number, code: string, headers: Record<string, string> = {}): Response =>
  json({ errors: [{ status: String(status), code, title: `Title for ${code}.` }] }, status, headers);

/** A Video as the API sends it, with every attribute the spec says is always sent. */
export function videoResource(id: string, attributes: Record<string, unknown> = {}) {
  return {
    id,
    type: 'videos',
    attributes: {
      team_id: '42',
      created_by: { type: 'api_key', id: '7' },
      title: `Title of ${id}`,
      description: null,
      tags: ['onboarding'],
      custom_fields: { partner_name: 'Acme' },
      field_schema_id: null,
      not_matching_fields: [],
      status: 'ready',
      origin: 'uploaded',
      live_stream_id: null,
      archived_at: null,
      archived_reason: null,
      replaced_at: null,
      orientation: 'landscape',
      duration: 142,
      thumbnail_url: null,
      resolution_width: 1920,
      resolution_height: 1080,
      file_size: 8388608,
      mime_type: 'video/mp4',
      folder_id: null,
      processing_status: 'completed',
      processing_stages: null,
      search_listing: false,
      search_markup: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-02T00:00:00Z',
      ...attributes,
    },
    meta: { available_actions: ['show_video', 'archive_video'] },
  };
}

export function operationResource(id: string, status: string, attributes: Record<string, unknown> = {}) {
  return {
    id,
    type: 'operations',
    attributes: { type: 'media.transcode', status, status_reason: null, progress: { percentage: 0, stages: {} }, result: null, error: null, poll_after_seconds: 1, ...attributes },
  };
}
