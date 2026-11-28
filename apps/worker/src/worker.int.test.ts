// Coordination tests (ARCHITECTURE.md §4, §9): real Postgres and Redis, fake LLM.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inject } from "vitest";
import { createPrisma, type PrismaClient } from "@extractor/db";
import {
  createExtractionQueue,
  enqueueExtraction,
  ExtractionError,
  fakeProvider,
  producerConnection,
  type ExtractionJob,
  type LlmProvider,
} from "@extractor/extraction";
import type { Queue } from "bullmq";
import { Redis } from "ioredis";
import { claim, commitValues, loadJob, markFailed } from "./db.js";
import { silentLogger } from "./log.js";
import { processExtraction, type ProcessDeps } from "./process.js";
import { reconcile } from "./reconciler.js";
import { fixture, hookedProvider, INVOICE_REPLY, queuedDocument, testPdfs } from "./test/helpers.js";
import { startWorker } from "./worker.js";

let prisma: PrismaClient;
let redis: Redis;
let queue: Queue<ExtractionJob>;
let invoicePdf: Buffer;

beforeAll(async () => {
  prisma = createPrisma(inject("databaseUrl"));
  redis = new Redis(inject("redisUrl"));
  queue = createExtractionQueue(producerConnection(inject("redisUrl")));
  invoicePdf = await fixture("invoice-001.pdf");
});
afterAll(async () => {
  await queue.close();
  redis.disconnect();
  await prisma.$disconnect();
});
beforeEach(async () => {
  await redis.flushall();
});

const deps = (provider: () => LlmProvider, workerId = "test-worker"): ProcessDeps => ({
  prisma,
  pdfs: testPdfs(),
  provider,
  workerId,
  log: silentLogger,
});
const invoiceProvider = () => fakeProvider(INVOICE_REPLY);

const extraction = (id: string) => prisma.extraction.findUniqueOrThrow({ where: { id } });
const valuesOf = (extractionId: string) =>
  prisma.extractedValue.findMany({ where: { extractionId }, include: { field: true } });
const callsOf = (extractionId: string) => prisma.llmCall.findMany({ where: { extractionId } });

/** Simulates a dead worker: the lease ran out. */
const expireLease = (id: string) =>
  prisma.$executeRaw`UPDATE extractions SET lease_expires_at = now() - interval '1 second' WHERE id = ${id}::uuid`;

// ── One job ───────────────────────────────────────────────────────────────────

describe("processExtraction", () => {
  it("parses once, stores the call, and commits values and gaps", async () => {
    const { extractionId, versionId } = await queuedDocument(prisma, invoicePdf);

    expect(await processExtraction(deps(invoiceProvider), extractionId)).toBe("extracted");

    expect(await extraction(extractionId)).toMatchObject({ status: "extracted", attempt: 1 });
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version.parsedText).toContain("INV-2025-0847");

    const byKey = Object.fromEntries((await valuesOf(extractionId)).map((v) => [v.field.fieldKey, v]));
    expect(Object.keys(byKey).sort()).toEqual(
      ["due_date", "invoice_number", "issue_date", "total_amount", "vendor_name"],
    );
    expect(byKey.invoice_number).toMatchObject({ value: "INV-2025-0847", gapReason: null, changeKind: "new" });
    const quote = byKey.invoice_number!;
    expect(version.parsedText!.slice(quote.evidenceStart!, quote.evidenceEnd!)).toBe("Invoice Number: INV-2025-0847");
    // The invented quote is rejected, never stored as a value.
    expect(byKey.due_date).toMatchObject({
      value: null,
      gapReason: "evidence_not_in_text",
      evidence: "Payment due: whenever convenient",
    });
    expect(byKey.issue_date).toMatchObject({ value: null, gapReason: "not_found" });

    const [call] = await callsOf(extractionId);
    expect(call).toMatchObject({ attempt: 1, model: "claude-sonnet-5-5", error: null, inputTokens: 1200 });
    expect(Number(call!.costUsd)).toBeGreaterThan(0);
  });

  it("drops a duplicate delivery: one set of values, one LLM call", async () => {
    const { extractionId } = await queuedDocument(prisma, invoicePdf);

    const outcomes = await Promise.all([
      processExtraction(deps(invoiceProvider, "worker-a"), extractionId),
      processExtraction(deps(invoiceProvider, "worker-b"), extractionId),
    ]);

    expect(outcomes.sort()).toEqual(["dropped", "extracted"]);
    expect(await valuesOf(extractionId)).toHaveLength(5);
    expect(await callsOf(extractionId)).toHaveLength(1);
    // A late redelivery after success is dropped too.
    expect(await processExtraction(deps(invoiceProvider), extractionId)).toBe("dropped");
  });

  it("rejects a zombie's commit after its lease was taken over", async () => {
    const { extractionId } = await queuedDocument(prisma, invoicePdf);

    // While worker A waits on the LLM, its lease expires and worker B finishes the job.
    let bOutcome: string | undefined;
    const zombie = hookedProvider(INVOICE_REPLY, async () => {
      await expireLease(extractionId);
      bOutcome = await processExtraction(deps(invoiceProvider, "worker-b"), extractionId);
    });

    expect(await processExtraction(deps(() => zombie, "worker-a"), extractionId)).toBe("lost");
    expect(bOutcome).toBe("extracted");
    expect(await extraction(extractionId)).toMatchObject({ status: "extracted", attempt: 2 });
    expect(await valuesOf(extractionId)).toHaveLength(5);
    // Both calls are history, each with its own attempt.
    expect((await callsOf(extractionId)).map((c) => c.attempt).sort()).toEqual([1, 2]);
  });

  it("fences every write on the attempt", async () => {
    const { extractionId } = await queuedDocument(prisma, invoicePdf);
    const stale = (await claim(prisma, extractionId, "a", 30))!;
    await expireLease(extractionId);
    const current = (await claim(prisma, extractionId, "b", 30))!;
    expect(current.attempt).toBe(stale.attempt + 1);

    const job = await loadJob(prisma, extractionId);
    expect(await commitValues(prisma, stale, job, "", new Map(), [])).toBe(false);
    expect(await markFailed(prisma, stale, "llm_error", "x")).toBe(false);
    expect(await extraction(extractionId)).toMatchObject({ status: "extracting", attempt: 2 });
  });

  it("drops the result when a new version supersedes it mid-extraction", async () => {
    const { documentId, extractionId } = await queuedDocument(prisma, invoicePdf);

    // What POST /documents/:id/versions does to the in-flight extraction.
    const supersede = hookedProvider(INVOICE_REPLY, async () => {
      await prisma.$executeRaw`
        UPDATE extractions SET status = 'superseded', finished_at = now() WHERE id = ${extractionId}::uuid`;
    });

    expect(await processExtraction(deps(() => supersede), extractionId)).toBe("lost");
    expect(await extraction(extractionId)).toMatchObject({ status: "superseded" });
    expect(await prisma.extractedValue.count({ where: { version: { documentId } } })).toBe(0);
  });

  it("fails with llm_error and keeps the call; a retry then extracts", async () => {
    const { versionId, extractionId } = await queuedDocument(prisma, invoicePdf);

    const broken = () => fakeProvider({ text: "this is not JSON" });
    expect(await processExtraction(deps(broken), extractionId)).toBe("failed");
    expect(await extraction(extractionId)).toMatchObject({ status: "failed", errorCode: "llm_error" });
    const [failedCall] = await callsOf(extractionId);
    expect(failedCall!.error).toMatch(/did not match the field schema/);
    expect(failedCall!.rawResponse).not.toBeNull();

    // What POST /documents/:id/retry inserts.
    const retry = await prisma.extraction.create({ data: { documentVersionId: versionId } });
    expect(await processExtraction(deps(invoiceProvider), retry.id)).toBe("extracted");
    expect(await valuesOf(retry.id)).toHaveLength(5);
    expect(await extraction(extractionId)).toMatchObject({ status: "failed" }); // history stays
  });

  it("fails with llm_not_configured when there is no API key, without a call", async () => {
    const { extractionId } = await queuedDocument(prisma, invoicePdf);
    const noKey = () => {
      throw new ExtractionError("llm_not_configured", "ANTHROPIC_API_KEY is not set");
    };

    expect(await processExtraction(deps(noKey), extractionId)).toBe("failed");
    expect(await extraction(extractionId)).toMatchObject({ status: "failed", errorCode: "llm_not_configured" });
    expect(await callsOf(extractionId)).toHaveLength(0);
  });

  it("fails with parse_error for a file that is not a readable PDF", async () => {
    const { extractionId } = await queuedDocument(prisma, Buffer.from("%PDF-1.4 truncated"));

    expect(await processExtraction(deps(invoiceProvider), extractionId)).toBe("failed");
    expect(await extraction(extractionId)).toMatchObject({ status: "failed", errorCode: "parse_error" });
  });

  it("fails with parse_error, not a crash, when the PDF file is missing from the store", async () => {
    const { extractionId, versionId } = await queuedDocument(prisma, invoicePdf);
    await prisma.documentVersion.update({ where: { id: versionId }, data: { sha256: "0".repeat(64) } });

    expect(await processExtraction(deps(invoiceProvider), extractionId)).toBe("failed");
    expect(await extraction(extractionId)).toMatchObject({ status: "failed", errorCode: "parse_error" });
  });
});

// ── Reconciler ────────────────────────────────────────────────────────────────

describe("reconcile", () => {
  it("re-enqueues an old queued extraction with no job, once", async () => {
    const { extractionId } = await queuedDocument(prisma, invoicePdf, { createdSecondsAgo: 60 });

    expect((await reconcile({ prisma, queue })).enqueued).toContain(extractionId);
    expect(await queue.getJob(extractionId)).toBeTruthy();
    // The job exists now, so the next pass leaves it alone.
    expect((await reconcile({ prisma, queue })).enqueued).not.toContain(extractionId);
  });

  it("leaves a fresh queued extraction to its upload's enqueue", async () => {
    const { extractionId } = await queuedDocument(prisma, invoicePdf);
    expect((await reconcile({ prisma, queue })).enqueued).not.toContain(extractionId);
  });

  it("requeues an expired lease, and gives up after 3 attempts", async () => {
    const { extractionId } = await queuedDocument(prisma, invoicePdf, { createdSecondsAgo: 60 });

    for (const attempt of [1, 2]) {
      expect(await claim(prisma, extractionId, "dead-worker", 30)).toEqual({ extractionId, attempt });
      await expireLease(extractionId);
      const result = await reconcile({ prisma, queue });
      expect(result.requeued).toContain(extractionId);
      expect(result.enqueued).toContain(extractionId);
      expect(await extraction(extractionId)).toMatchObject({ status: "queued", leaseOwner: null });
      await redis.flushall(); // the dead worker's job is gone too
    }

    await claim(prisma, extractionId, "dead-worker", 30);
    await expireLease(extractionId);
    expect((await reconcile({ prisma, queue })).workerLost).toContain(extractionId);
    expect(await extraction(extractionId)).toMatchObject({ status: "failed", errorCode: "worker_lost", attempt: 3 });
  });

  it("does not touch a live lease", async () => {
    const { extractionId } = await queuedDocument(prisma, invoicePdf, { createdSecondsAgo: 60 });
    await claim(prisma, extractionId, "live-worker", 30);

    const result = await reconcile({ prisma, queue });
    expect([...result.requeued, ...result.workerLost, ...result.enqueued]).not.toContain(extractionId);
    expect(await extraction(extractionId)).toMatchObject({ status: "extracting" });
  });
});

// ── The running worker (BullMQ consumer + reconciler) ─────────────────────────

describe("startWorker", () => {
  const start = () =>
    startWorker({
      prisma,
      pdfs: testPdfs(),
      redisUrl: inject("redisUrl"),
      // The seeded queued docs get picked up too; their fake answers don't fit, so they fail. Harmless here.
      provider: invoiceProvider,
      log: silentLogger,
      reconcileEveryMs: 200,
      queuedGraceSeconds: 0,
    });

  it("extracts a job delivered through BullMQ", async () => {
    const worker = start();
    try {
      const { extractionId } = await queuedDocument(prisma, invoicePdf);
      await enqueueExtraction(queue, extractionId);
      await vi.waitFor(async () => expect((await extraction(extractionId)).status).toBe("extracted"), {
        timeout: 10_000,
      });
    } finally {
      await worker.stop();
    }
  });

  it("recovers after FLUSHALL: the reconciler re-delivers from Postgres", async () => {
    const { extractionId } = await queuedDocument(prisma, invoicePdf);
    await enqueueExtraction(queue, extractionId);
    await redis.flushall(); // every job is gone before any worker saw it

    const worker = start();
    try {
      await vi.waitFor(async () => expect((await extraction(extractionId)).status).toBe("extracted"), {
        timeout: 10_000,
      });
      expect(await valuesOf(extractionId)).toHaveLength(5);
    } finally {
      await worker.stop();
    }
  });
});

// ── Redis is disposable ───────────────────────────────────────────────────────

describe("FLUSHALL", () => {
  it("removes no extraction: Postgres keeps every row, and the worker finishes the work", async () => {
    // One extraction in every state, with real BullMQ jobs for the queued ones.
    const queuedA = (await queuedDocument(prisma, invoicePdf)).extractionId;
    const queuedB = (await queuedDocument(prisma, invoicePdf)).extractionId;
    await enqueueExtraction(queue, queuedA);
    await enqueueExtraction(queue, queuedB);
    const deadWorker = (await queuedDocument(prisma, invoicePdf)).extractionId;
    await claim(prisma, deadWorker, "dead-worker", 30);
    await expireLease(deadWorker);
    const done = (await queuedDocument(prisma, invoicePdf)).extractionId;
    await processExtraction(deps(invoiceProvider), done);
    const failed = (await queuedDocument(prisma, invoicePdf)).extractionId;
    await processExtraction(deps(() => fakeProvider({ text: "not JSON" })), failed);
    const ids = [queuedA, queuedB, deadWorker, done, failed];

    const snapshot = async () => ({
      extractions: await prisma.extraction.findMany({
        where: { id: { in: ids } },
        select: { id: true, status: true, attempt: true, errorCode: true },
        orderBy: { id: "asc" },
      }),
      values: await prisma.extractedValue.findMany({
        where: { extractionId: { in: ids } },
        select: { id: true, value: true },
        orderBy: { id: "asc" },
      }),
      llmCalls: await prisma.llmCall.count({ where: { extractionId: { in: ids } } }),
    });
    const before = await snapshot();
    expect(await queue.getJob(queuedA)).toBeTruthy();

    await redis.flushall();

    // Redis is empty, but nothing in Postgres moved.
    expect(await redis.dbsize()).toBe(0);
    expect(await queue.getJob(queuedA)).toBeUndefined();
    expect(await snapshot()).toEqual(before);
    expect(before.extractions.map((e) => e.status).sort()).toEqual(
      ["extracted", "extracting", "failed", "queued", "queued"],
    );

    // A worker starting now rebuilds the queue from Postgres and finishes everything open.
    const worker = startWorker({
      prisma,
      pdfs: testPdfs(),
      redisUrl: inject("redisUrl"),
      provider: invoiceProvider,
      log: silentLogger,
      reconcileEveryMs: 200,
      queuedGraceSeconds: 0,
    });
    try {
      await vi.waitFor(
        async () => {
          for (const id of [queuedA, queuedB, deadWorker]) {
            expect((await extraction(id)).status).toBe("extracted");
          }
        },
        { timeout: 15_000 },
      );
    } finally {
      await worker.stop();
    }
    expect(await extraction(deadWorker)).toMatchObject({ attempt: 2 }); // its lost attempt is counted
    for (const id of [queuedA, queuedB, deadWorker]) expect(await valuesOf(id)).toHaveLength(5);

    // Finished work is untouched: same value rows, and the failure waits for a user retry.
    const after = await snapshot();
    const finishedRows = (s: typeof before) => s.extractions.filter((e) => e.id === done || e.id === failed);
    expect(finishedRows(after)).toEqual(finishedRows(before));
    expect(after.values.filter((v) => before.values.some((b) => b.id === v.id))).toEqual(before.values);
  });
});
