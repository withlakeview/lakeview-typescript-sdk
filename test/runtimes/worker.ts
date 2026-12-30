// Runs the conformance cases inside the Workers runtime, where there is no file
// system: a `File` stands in for a file on disk. scripts/runtimes.sh serves this with wrangler and reads the answer.
// The case files are named one by one here, so that script counts the cases on disk and fails when one is left out.
import errors from '../../conformance/cases/errors.json' with { type: 'json' };
import idempotency from '../../conformance/cases/idempotency.json' with { type: 'json' };
import lists from '../../conformance/cases/lists.json' with { type: 'json' };
import liveEvents from '../../conformance/cases/live-events.json' with { type: 'json' };
import liveStreams from '../../conformance/cases/live-streams.json' with { type: 'json' };
import missingFields from '../../conformance/cases/missing-fields.json' with { type: 'json' };
import paths from '../../conformance/cases/paths.json' with { type: 'json' };
import retries from '../../conformance/cases/retries.json' with { type: 'json' };
import uploads from '../../conformance/cases/uploads.json' with { type: 'json' };
import webhooks from '../../conformance/cases/webhooks.json' with { type: 'json' };
import { runCase, type Case, type Workspace } from '../support/conformance.ts';

// Needs a path that does not exist, which only a file system has.
const NEEDS_A_FILE_SYSTEM = ['uploads/missing-file'];

async function memoryWorkspace(files: Record<string, string>): Promise<Workspace> {
  return {
    async open(name) {
      return new File([files[name]!], name);
    },
    written: async () => ({}),
    remove: async () => {},
  };
}

export default {
  async fetch(): Promise<Response> {
    const cases = [errors, idempotency, lists, liveEvents, liveStreams, missingFields, paths, retries, uploads, webhooks].flat() as Case[];
    const failures: Record<string, string[]> = {};
    let ran = 0;
    for (const kase of cases) {
      if (NEEDS_A_FILE_SYSTEM.includes(kase.id)) continue;
      ran++;
      const problems = await runCase(kase, memoryWorkspace);
      if (problems.length > 0) failures[kase.id] = problems;
    }
    return Response.json({ cases: cases.length, ran, failed: Object.keys(failures).length, failures });
  },
};
