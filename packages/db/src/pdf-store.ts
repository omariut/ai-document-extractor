// PDF bytes live on disk (a Docker volume in compose), named by their sha256.
// Postgres stays the source of truth: document_versions.sha256 is the key.
//
// put() runs BEFORE the row is committed, so a committed row always has its file.
// A failed commit leaves an unused file, which is harmless. Files are never
// changed or deleted (versions are immutable), and identical uploads share one file.
//
// Swapping this for S3/GCS means another PdfStore with the same two methods.
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export interface PdfStore {
  /** Stores the bytes and returns their sha256 (the key). Idempotent. */
  put(bytes: Uint8Array): Promise<string>;
  get(sha256: string): Promise<Uint8Array>;
}

export const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const SHA256 = /^[0-9a-f]{64}$/;

export function createPdfStore(dir: string): PdfStore {
  const fileFor = (sha256: string): string => {
    if (!SHA256.test(sha256)) throw new Error(`not a sha256: ${sha256}`);
    return path.join(dir, `${sha256}.pdf`);
  };

  return {
    async put(bytes) {
      const sha256 = sha256Of(bytes);
      const file = fileFor(sha256);
      const exists = await access(file).then(
        () => true,
        () => false,
      );
      if (!exists) {
        await mkdir(dir, { recursive: true });
        // Write to a temp name, then rename: readers never see a half-written file.
        const tmp = `${file}.${randomUUID()}.tmp`;
        await writeFile(tmp, bytes, { flush: true });
        await rename(tmp, file);
      }
      return sha256;
    },
    async get(sha256) {
      return new Uint8Array(await readFile(fileFor(sha256)));
    },
  };
}
