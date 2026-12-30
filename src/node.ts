// File access for Node, Bun and Deno. The main entry point touches no file
// system, so it also runs where there is none.
import { open, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { LakeviewError } from './errors.ts';
import type { UploadSource } from './uploads.ts';

/**
 * A file on disk, ready for `uploads.start()`. Only one part at a time is read
 * into memory. Throws an `invalid_argument` error when the file is missing or empty.
 */
export async function openFile(path: string): Promise<UploadSource> {
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error('not a file');
    size = info.size;
  } catch {
    throw new LakeviewError('invalid_argument', `Cannot read "${path}": the file is missing or unreadable.`);
  }
  if (size === 0) throw new LakeviewError('invalid_argument', `Cannot upload "${path}": the file is empty.`);

  return {
    name: basename(path),
    size,
    // Opened for each read, so nothing stays open between parts or after an upload that failed.
    async slice(start, end) {
      const file = await open(path, 'r');
      try {
        const bytes = new Uint8Array(end - start);
        let read = 0;
        while (read < bytes.length) {
          const { bytesRead } = await file.read(bytes, read, bytes.length - read, start + read);
          if (bytesRead === 0) throw new LakeviewError('invalid_argument', `"${path}" got shorter while it was being uploaded.`);
          read += bytesRead;
        }
        return bytes;
      } finally {
        await file.close();
      }
    },
  };
}
