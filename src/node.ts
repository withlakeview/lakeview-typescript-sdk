// File access for Node, Bun and Deno. The main entry point touches no file
// system, so it also runs where there is none.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { InvalidArgumentError, UnsafeExportKeyError } from './errors.ts';
import { assertSafeExportKey, type ExportDestination } from './exports.ts';
import type { UploadSource } from './uploads.ts';

/**
 * A file on disk, ready for `uploads.start()`. Only one part at a time is read
 * into memory. Throws InvalidArgumentError when the file is missing or empty.
 */
export async function openFile(path: string): Promise<UploadSource> {
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error('not a file');
    size = info.size;
  } catch {
    throw new InvalidArgumentError(`Cannot read "${path}": the file is missing or unreadable.`);
  }
  if (size === 0) throw new InvalidArgumentError(`Cannot upload "${path}": the file is empty.`);

  return {
    name: basename(path),
    size,
    // Opened for each read, so nothing stays open between parts or after a paused upload.
    async slice(start, end) {
      const file = await open(path, 'r');
      try {
        const bytes = new Uint8Array(end - start);
        let read = 0;
        while (read < bytes.length) {
          const { bytesRead } = await file.read(bytes, read, bytes.length - read, start + read);
          if (bytesRead === 0) throw new InvalidArgumentError(`"${path}" got shorter while it was being uploaded.`);
          read += bytesRead;
        }
        return bytes;
      } finally {
        await file.close();
      }
    },
  };
}

/**
 * A folder for `exports.video()` and `exports.library()` to download into.
 * Each object lands at `<path>/<key>`. A download is written to a temporary
 * file and moved into place when complete, so a failed one leaves no partial file.
 */
export function directory(path: string): ExportDestination {
  const root = resolve(path);
  // Only `/` parts folders in a key. On Unix a backslash is a character of the file's name.
  const target = (key: string): string => join(root, ...key.split('/'));

  return {
    async check(key) {
      assertSafeExportKey(key);
      // The check compares real paths, so the folder has to exist first.
      await mkdir(root, { recursive: true });
      const base = await realpath(root);
      // Resolve the deepest folder that exists, not just the parent. For `link/sub/file`,
      // `link/sub` does not exist yet, and checking only it would let through a
      // symlink `link` that points outside the destination.
      let ancestor = dirname(target(key));
      let real: string | null = null;
      while (real === null) {
        try {
          real = await realpath(ancestor);
        } catch {
          if (ancestor === dirname(ancestor)) break;
          ancestor = dirname(ancestor);
        }
      }
      if (real !== base && !`${real}${sep}`.startsWith(`${base}${sep}`)) {
        throw new UnsafeExportKeyError(`Unsafe export key "${key}": it resolves outside the destination folder.`);
      }
    },

    async write(key, body) {
      const destination = target(key);
      await mkdir(dirname(destination), { recursive: true });
      const temporary = join(dirname(destination), `.lkv-${randomUUID()}`);
      try {
        await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(temporary));
        // A rename replaces a symlink at the destination; it does not write through it.
        await rename(temporary, destination);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
    },
  };
}
