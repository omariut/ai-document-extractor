// Seeds document types and field definitions from fixtures/expected-fields.json,
// and version 1 of each document in fixtures/documents.json with a queued extraction.
// Idempotent: types/fields are upserted; a document is inserted only if its
// external_id is new. Never touches Redis: the worker's reconciler enqueues queued rows.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_TYPES } from "@extractor/core";
import { z } from "zod";
import { createPdfStore, createPrisma } from "./index.js";

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  PDF_DIR: z.string().min(1),
  // dist/seed.js → repo root fixtures/ (same layout on host and in the migrate image)
  FIXTURES_DIR: z
    .string()
    .default(fileURLToPath(new URL("../../../fixtures/", import.meta.url))),
});

const ExpectedFields = z.record(
  z.string().min(1),
  z.array(z.object({ field: z.string().min(1), type: z.enum(DATA_TYPES) })).min(1),
);

const Documents = z.array(
  z.object({
    id: z.string().min(1),
    type: z.string().min(1),
    title: z.string().min(1),
    versions: z
      .array(z.object({ version: z.number().int().positive(), file: z.string().min(1) }))
      .min(1),
  }),
);

/** 'market_report' → 'Market report' */
export function humanize(key: string): string {
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

async function readJson<T>(schema: z.ZodType<T>, file: string): Promise<T> {
  return schema.parse(JSON.parse(await readFile(file, "utf8")));
}

async function main(): Promise<void> {
  const env = Env.parse(process.env);
  const fields = await readJson(ExpectedFields, path.join(env.FIXTURES_DIR, "expected-fields.json"));
  const documents = await readJson(Documents, path.join(env.FIXTURES_DIR, "documents.json"));

  // Store PDFs before opening the transaction; seed v1 only (later versions exercise re-extraction).
  const pdfs = createPdfStore(env.PDF_DIR);
  const seeds = await Promise.all(
    documents.map(async (doc) => {
      if (!(doc.type in fields)) throw new Error(`${doc.id}: unknown document type '${doc.type}'`);
      const v1 = doc.versions.find((v) => v.version === 1);
      if (!v1) throw new Error(`${doc.id}: no version 1`);
      const sha256 = await pdfs.put(await readFile(path.join(env.FIXTURES_DIR, v1.file)));
      return { doc, sha256 };
    }),
  );

  const prisma = createPrisma(env.DATABASE_URL);
  try {
    const inserted = await prisma.$transaction(async (tx) => {
      for (const [key, defs] of Object.entries(fields)) {
        await tx.documentType.upsert({
          where: { key },
          create: { key, name: humanize(key) },
          update: { name: humanize(key) },
        });
        for (const [position, def] of defs.entries()) {
          const data = { dataType: def.type, label: humanize(def.field), position };
          await tx.fieldDefinition.upsert({
            where: { documentType_fieldKey: { documentType: key, fieldKey: def.field } },
            create: { documentType: key, fieldKey: def.field, ...data },
            update: data,
          });
        }
      }

      let count = 0;
      for (const { doc, sha256 } of seeds) {
        if (await tx.document.findUnique({ where: { externalId: doc.id } })) continue;
        const document = await tx.document.create({
          data: { externalId: doc.id, documentType: doc.type, title: doc.title },
        });
        const version = await tx.documentVersion.create({
          data: { documentId: document.id, versionNo: 1, sha256 },
        });
        await tx.document.update({
          where: { id: document.id },
          data: { currentVersionId: version.id },
        });
        await tx.extraction.create({ data: { documentVersionId: version.id } });
        count++;
      }
      return count;
    });
    console.log(`seed: ${Object.keys(fields).length} types, ${inserted} new documents`);
  } finally {
    await prisma.$disconnect();
  }
}

await main();
