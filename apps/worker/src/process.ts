// One job: claim → parse (once) → LLM → validate → fenced commit (ARCHITECTURE.md §4).
import type { PdfStore, PrismaClient } from "@extractor/db";
import {
  ExtractionError,
  extract,
  parsePdf,
  type FieldToExtract,
  type LlmProvider,
} from "@extractor/extraction";
import {
  activeFields,
  claim,
  commitValues,
  loadJob,
  markFailed,
  renewLease,
  saveLlmCall,
  saveParsedText,
  type Fence,
} from "./db.js";
import type { Logger } from "./log.js";

export interface ProcessDeps {
  prisma: PrismaClient;
  pdfs: PdfStore;
  /** Called per job, so a missing API key fails that extraction (llm_not_configured) instead of the worker. */
  provider: () => LlmProvider;
  workerId: string;
  log: Logger;
  leaseSeconds?: number;
  renewEveryMs?: number;
}

/** dropped: not claimed. lost: claimed, but the fence failed at the end, so nothing was written. */
export type Outcome = "dropped" | "extracted" | "failed" | "lost";

export const LEASE_SECONDS = 30;
export const RENEW_EVERY_MS = 10_000;

export async function processExtraction(deps: ProcessDeps, extractionId: string): Promise<Outcome> {
  const { prisma, log } = deps;
  const leaseSeconds = deps.leaseSeconds ?? LEASE_SECONDS;

  const fence = await claim(prisma, extractionId, deps.workerId, leaseSeconds);
  if (!fence) {
    log.info("job dropped (duplicate, superseded or finished)", { extractionId });
    return "dropped";
  }
  log.info("claimed", { extractionId, attempt: fence.attempt });

  const renew = setInterval(() => {
    renewLease(prisma, fence, leaseSeconds).then(
      (held) => held || log.warn("lease lost; the result will be dropped", { extractionId }),
      (error: unknown) => log.warn("lease renewal failed", { extractionId, error: String(error) }),
    );
  }, deps.renewEveryMs ?? RENEW_EVERY_MS);

  try {
    return await run(deps, fence);
  } catch (error) {
    return await fail(deps, fence, error);
  } finally {
    clearInterval(renew);
  }
}

async function run(deps: ProcessDeps, fence: Fence): Promise<Outcome> {
  const { prisma, log } = deps;
  const job = await loadJob(prisma, fence.extractionId);

  let text = job.parsedText;
  if (text === null) {
    let parsed: string;
    try {
      parsed = await parsePdf(await deps.pdfs.get(job.sha256)); // a missing file fails here too
    } catch (error) {
      throw new ExtractionError("parse_error", `The PDF could not be read: ${String(error)}`, undefined, {
        cause: error,
      });
    }
    text = await saveParsedText(prisma, job.versionId, parsed);
  }

  const definitions = await activeFields(prisma, job.documentType);
  const provider = deps.provider();

  let result;
  try {
    result = await extract({
      documentType: job.documentType,
      fields: definitions.map((f) => ({
        fieldKey: f.fieldKey,
        label: f.label,
        dataType: f.dataType as FieldToExtract["dataType"], // seed validates against the registry
        hint: f.hint,
        position: f.position,
      })),
      text,
      provider,
      traceMetadata: { documentId: job.documentId, extractionId: fence.extractionId, attempt: fence.attempt },
    });
  } catch (error) {
    if (error instanceof ExtractionError && error.call) await saveLlmCall(prisma, fence, error.call);
    throw error;
  }
  await saveLlmCall(prisma, fence, result.call);

  const fieldIds = new Map(definitions.map((f) => [f.fieldKey, f.id]));
  if (!(await commitValues(prisma, fence, job, text, fieldIds, result.fields))) {
    log.warn("commit fenced out (lease lost or superseded); result dropped", { extractionId: fence.extractionId });
    return "lost";
  }
  const gaps = result.fields.filter((f) => f.kind === "gap").length;
  log.info("extracted", { extractionId: fence.extractionId, fields: result.fields.length, gaps });
  return "extracted";
}

async function fail(deps: ProcessDeps, fence: Fence, error: unknown): Promise<Outcome> {
  const code = error instanceof ExtractionError ? error.code : "internal_error";
  const message = error instanceof Error ? error.message : String(error);
  deps.log.warn("extraction failed", { extractionId: fence.extractionId, code, message });
  // If this write fails too (e.g. Postgres is down), the error propagates and the
  // lease expires; the reconciler then requeues the extraction.
  return (await markFailed(deps.prisma, fence, code, message)) ? "failed" : "lost";
}
