import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPdfStore, sha256Of } from "./pdf-store.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pdf-store-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const bytes = new TextEncoder().encode("%PDF-1.4 hello");

describe("createPdfStore", () => {
  it("stores bytes under their sha256 and reads them back", async () => {
    const store = createPdfStore(path.join(dir, "nested")); // creates the dir on first put
    const key = await store.put(bytes);
    expect(key).toBe(sha256Of(bytes));
    expect(Buffer.from(await store.get(key)).equals(Buffer.from(bytes))).toBe(true);
  });

  it("is idempotent: the same bytes keep one file and leave no temp files", async () => {
    const store = createPdfStore(dir);
    await Promise.all([store.put(bytes), store.put(bytes), store.put(bytes)]);
    expect(await readdir(dir)).toEqual([`${sha256Of(bytes)}.pdf`]);
  });

  it("fails on a missing file", async () => {
    await expect(createPdfStore(dir).get(sha256Of(bytes))).rejects.toThrow(/ENOENT/);
  });

  it("rejects a key that isn't a sha256 (no path traversal)", async () => {
    await expect(createPdfStore(dir).get("../../etc/passwd")).rejects.toThrow(/not a sha256/);
  });
});
